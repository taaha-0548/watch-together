import type { CmdBody, Playback } from "../../shared/protocol";
import { liveEdgeSeconds } from "../../shared/live";
import { classifyDrift, expectedPosition, nudgeRate } from "../../shared/sync-math";
import { YT_STATE, type PlayerLike } from "./types";

export const ECHO_WINDOW_MS = 800;
export const DRIFT_CHECK_MS = 2000;
export const SCRUB_JUMP_S = 1.5;
export const SCRUB_QUIET_MS = 400;
export const BUFFER_REPORT_MS = 1500;
/** catch-up: behind by more than this when a seek's rebuffer ends => jump to the room position (plus a small lead). */
export const CATCHUP_MIN_S = 0.5;
export const CATCHUP_LEAD_S = 0.3;
export const SEEK_BUFFER_WINDOW_MS = 10_000;
export const RATE_CONFIRM_MS = 1000;
export const USER_INTERACTION_MS = 5000;
export const HOLD_AFTER_CMD_MS = 3000;
/** A player that was just told to play may report a transient `paused` while it warms up. */
export const PLAY_WARMUP_MS = 3000;
/** The player says PLAYING but the position has not moved for this long: probably an ad (section 4.7). */
export const AD_SUSPECT_MS = 4000;
/** From this long into a frozen position we stop correcting drift (SYNC-09). */
export const AD_HOLD_DRIFT_MS = 1500;

export type PlayerReport = {
  state: "ready" | "loading" | "buffering" | "playing" | "ended" | "ad-suspected";
  videoId?: string;
  duration?: number;
};

export interface EngineDeps {
  player: PlayerLike;
  /** monotonic ms */
  now(): number;
  serverNow(): number;
  calibrated(): boolean;
  isHidden(): boolean;
  /** The pointer is over the player, or (touch) it has focus: clicks inside the cross-origin iframe are invisible to us otherwise. */
  isPlayerEngaged?(): boolean;
  /** Send a user-caused command to the server (never replayed). */
  sendCmd(cmd: CmdBody): void;
  report(r: PlayerReport): void;
  smoothCorrection(): boolean;
}

export type SyncStatus = "in-sync" | "syncing";

/**
 * Applies the room's authoritative playback to a local YouTube player and turns
 * *unexpected* local player changes into commands. Drive it with:
 *   applyPlayback(pb)      on welcome / playback messages
 *   onPlayerState(state)   from the IFrame onStateChange
 *   onRateChange(rate)     from onPlaybackRateChange
 *   poll()                 every ~250 ms (also runs the 2 s drift check)
 *   noteInteraction()      when the user touches our controls / a shortcut / the iframe
 */
export class SyncEngine {
  private pb: Playback | null = null;
  private lastSeq = -1;
  private loadedVideoId: string | null = null;
  private loading = false;

  /** Pending expectation of the player events our own calls will cause (SYNC-06). */
  private echo: { until: number; status: "playing" | "paused" | null; rate: number | null } | null = null;
  private lastInteraction = -Infinity;

  private seekBufferUntil = 0;
  private prevPoll: { at: number; pos: number } | null = null;
  private scrub: { final: number; lastAt: number } | null = null;

  private nudge: { target: number; restoreAt: number; confirmBy: number | null } | null = null;
  private rateUnsupported = false;

  private bufferingSince: number | null = null;
  private bufferReported = false;
  private nextDriftAt = 0;
  /** After we send a user command, wait for the server's answer before correcting (a drift seek would undo the user's own seek). */
  private holdUntil = 0;
  status: SyncStatus = "syncing";

  constructor(private d: EngineDeps) {}

  // ---- input from the room --------------------------------------------------
  /** Apply a room snapshot/update. `force` (Resync me / reconnect) ignores seq and tolerance. */
  applyPlayback(pb: Playback, opts: { force?: boolean } = {}) {
    // @state SYNC-11 — stale or duplicate updates are ignored.
    if (!opts.force && pb.seq <= this.lastSeq) return;
    this.lastSeq = Math.max(this.lastSeq, pb.seq);
    this.pb = pb;
    this.holdUntil = 0;
    if (!pb.videoId) return;
    if (pb.videoId !== this.loadedVideoId) {
      this.loadVideo(pb);
      return;
    }
    if (this.loading) return; // applied when the load finishes
    this.reconcile(!!opts.force);
  }

  /** Forget the room state (new welcome after a reconnect resets seq tracking). */
  resetSeq() {
    this.lastSeq = -1;
  }

  /** @state SYNC-12 helper — real user touch of our UI / a shortcut / the iframe. */
  noteInteraction() {
    this.lastInteraction = this.d.now();
  }

  /**
   * @state PLY-10 — the browser blocked autoplay and the person tapped our banner: start the player inside that gesture,
   * then hard-resync to the room's position.
   */
  startAfterBlock() {
    this.playAskedAt = this.d.now();
    this.lastInteraction = this.d.now();
    this.d.player.play();
    this.resync();
  }

  /** "Jump to live": seek to the live edge (LIVE-07 supplies the edge when getDuration() reports 0). */
  jumpToLive(startedAtMs: number | null) {
    const edge = liveEdgeSeconds(this.d.player.getDuration(), startedAtMs, this.d.serverNow());
    this.d.player.seekTo(edge ?? Number.MAX_SAFE_INTEGER);
  }

  /** "Resync me": re-apply the room state, correcting anything beyond the small tolerance. */
  resync() {
    if (this.pb) this.applyPlayback(this.pb, { force: true });
  }

  // ---- loading --------------------------------------------------------------
  private loadVideo(pb: Playback) {
    // @state PLY-04 — drift correction is off and the member reports `loading` until the player settles.
    this.loading = true;
    this.loadedVideoId = pb.videoId;
    this.nudge = null;
    this.scrub = null;
    this.prevPoll = null;
    this.rateUnsupported = false;
    const start = this.expected(pb);
    this.armEcho(pb.status, null);
    this.d.player.load(pb.videoId!, start, pb.status === "playing" || pb.kind === "live");
    this.d.report({ state: "loading", videoId: pb.videoId! });
  }

  // ---- player -> engine -----------------------------------------------------
  private endedSeq = -1;
  private prevState: number = -1;
  private playAskedAt = -Infinity;

  onPlayerState(state: number) {
    const now = this.d.now();
    const prev = this.prevState;
    this.prevState = state;

    if (this.loading) {
      if (state === YT_STATE.PLAYING || state === YT_STATE.PAUSED || state === YT_STATE.CUED) {
        this.loading = false;
        this.d.report({
          state: "ready",
          videoId: this.loadedVideoId ?? undefined,
          duration: this.d.player.getDuration() || undefined,
        });
        this.reconcile(true);
      }
      return;
    }

    if (state === YT_STATE.BUFFERING) {
      // @state PLY-05 — buffering never triggers corrections; reported after a 1.5 s debounce in poll().
      this.bufferingSince ??= now;
      return;
    }
    if (this.bufferingSince !== null) {
      this.bufferingSince = null;
      if (this.bufferReported) this.d.report({ state: "playing" });
      this.bufferReported = false;
      if (state === YT_STATE.PLAYING) this.catchUpAfterSeek(now);
    }
    if (!this.pb || !this.pb.videoId) return;

    if (state === YT_STATE.ENDED) {
      // @state PLY-08 — report `ended` once per seq; the server decides what happens next.
      if (this.pb.status === "playing" && this.endedSeq !== this.pb.seq) {
        this.endedSeq = this.pb.seq;
        this.d.report({ state: "ended", videoId: this.pb.videoId });
      }
      return;
    }
    if (state === YT_STATE.PLAYING) {
      // @state PLY-06 — drift loop is active while playing (see checkDrift).
      if (this.consumeEcho("playing")) return;
      if (this.pb.status === "paused") this.unexpected("play");
    } else if (state === YT_STATE.PAUSED) {
      // @state PLY-07 — a pause while the room is playing is either a user action or SYNC-12.
      if (this.consumeEcho("paused")) return;
      // A `paused` that did not follow real playback, right after we asked the player to play (cued, ended
      // or buffering -> paused -> playing), is the player warming up, not the user pausing the room.
      if (prev !== YT_STATE.PLAYING && now - this.playAskedAt < PLAY_WARMUP_MS) return;
      if (this.pb.status === "playing" && !this.scrub) this.unexpected("pause");
    }
  }

  /** onPlaybackRateChange from the player. */
  onRateChange(rate: number) {
    if (!this.pb || this.loading) return;
    if (this.nudge && this.nudge.confirmBy !== null && Math.abs(rate - this.nudge.target) < 1e-6) {
      this.nudge.confirmBy = null; // PLY-12: the nudge took effect
      return;
    }
    if (this.echo && this.echo.rate !== null && Math.abs(rate - this.echo.rate) < 1e-6) {
      this.echo.rate = null;
      return;
    }
    if (this.nudge) return; // our own nudge/restore in flight
    if (Math.abs(rate - this.pb.rate) > 1e-6) {
      // @state SYNC-07 — native speed menu: a user action, rate is room-wide (PB-05).
      this.emit({ name: "rate", r: rate });
    }
  }

  /**
   * @state SYNC-07 / SYNC-12 — an event we did not cause and that contradicts the room.
   * A user action becomes a command; anything else only re-syncs this member (OPEN-04).
   */
  private unexpected(kind: "play" | "pause") {
    // @state SYNC-12 — a click inside YouTube's iframe never reaches our page, so being over / on the player counts as the person acting
    const userDid = !this.d.isHidden() && (this.d.now() - this.lastInteraction < USER_INTERACTION_MS || this.d.isPlayerEngaged?.() === true);
    if (userDid) {
      this.emit({ name: kind });
      return;
    }
    // SYNC-12: put this member back where the room is; never pause/unpause the room.
    this.reconcile(true);
  }

  private emit(cmd: CmdBody) {
    // @state LIVE-03 — on a live stream play/pause/seek are this person's own: nothing is sent to the room.
    if (this.pb?.kind === "live") return;
    this.holdUntil = this.d.now() + HOLD_AFTER_CMD_MS;
    this.d.sendCmd(cmd);
  }

  // ---- echo suppression -------------------------------------------------------
  private armEcho(status: "playing" | "paused" | null, rate: number | null) {
    this.echo = { until: this.d.now() + ECHO_WINDOW_MS, status, rate };
  }

  /** @state SYNC-06 — events matching what we just asked the player to do are swallowed. */
  private consumeEcho(status: "playing" | "paused"): boolean {
    const e = this.echo;
    if (!e) return false;
    if (this.d.now() > e.until) {
      this.echo = null;
      return false;
    }
    return e.status === status;
  }

  private inEchoWindow(): boolean {
    return !!this.echo && this.d.now() <= this.echo.until;
  }

  // ---- reconcile (apply room state to the player) -----------------------------
  private expected(pb: Playback): number {
    return expectedPosition(pb, this.d.serverNow());
  }

  private reconcile(force: boolean) {
    const pb = this.pb;
    const p = this.d.player;
    if (!pb || !pb.videoId || this.loading) return;
    if (pb.kind === "live") return; // LIVE-03: no position or status sync
    const st = p.getPlayerState();

    if (pb.status === "playing" && st !== YT_STATE.PLAYING && st !== YT_STATE.BUFFERING) {
      this.armEcho("playing", null);
      this.playAskedAt = this.d.now();
      p.play();
    } else if (pb.status === "paused" && (st === YT_STATE.PLAYING || st === YT_STATE.BUFFERING)) {
      this.armEcho("paused", null);
      p.pause();
    }

    if (!this.nudge && Math.abs(p.getPlaybackRate() - pb.rate) > 1e-6) {
      this.armEcho(this.echo?.status ?? null, pb.rate);
      p.setPlaybackRate(pb.rate);
    }

    const drift = p.getCurrentTime() - this.expected(pb);
    // Paused rooms and forced resyncs use the tight 0.35 s tolerance (classify as "not playing");
    // a playing room leaves drift under 2 s to the drift loop.
    const tight = force || pb.status === "paused";
    if (classifyDrift(drift, !tight) === "seek") this.seekLocal(this.expected(pb));
  }

  /**
   * Catch-up (not a spec state): a seek we made (room seek or Resync) rebuffers for 1-3 s while the room keeps playing, so the player
   * resumes behind. Close that gap with one immediate jump instead of a 5% rate nudge that takes 20x the lag to recover.
   */
  private catchUpAfterSeek(now: number) {
    const pb = this.pb;
    if (!pb || pb.status !== "playing" || pb.kind === "live" || this.scrub || now > this.seekBufferUntil) return;
    this.seekBufferUntil = 0;
    const drift = this.d.player.getCurrentTime() - this.expected(pb);
    if (drift < -CATCHUP_MIN_S) this.seekLocal(this.expected(pb) + CATCHUP_LEAD_S);
  }

  private seekLocal(pos: number) {
    this.seekBufferUntil = this.d.now() + SEEK_BUFFER_WINDOW_MS;
    const live = this.inEchoWindow() ? this.echo : null;
    this.armEcho(live?.status ?? null, live?.rate ?? null);
    this.d.player.seekTo(pos);
    this.prevPoll = { at: this.d.now(), pos };
  }

  // ---- periodic work ----------------------------------------------------------
  poll() {
    const now = this.d.now();
    const pb = this.pb;
    if (!pb || !pb.videoId || this.loading) return;

    // @state PLY-05 — report buffering once it lasted 1.5 s.
    if (this.bufferingSince !== null && !this.bufferReported && now - this.bufferingSince >= BUFFER_REPORT_MS) {
      this.bufferReported = true;
      this.d.report({ state: "buffering" });
    }

    this.watchForScrub(now);
    this.watchForAd(now);

    // @state PLY-12 — the rate nudge was not applied within 1 s: fall back to seeking from now on.
    if (this.nudge?.confirmBy != null && now >= this.nudge.confirmBy) {
      this.rateUnsupported = true;
      this.restoreRate();
    } else if (this.nudge && now >= this.nudge.restoreAt) {
      this.restoreRate();
    }

    if (now >= this.nextDriftAt) {
      this.nextDriftAt = now + DRIFT_CHECK_MS;
      this.checkDrift();
    }
  }

  private restoreRate() {
    const pb = this.pb;
    this.nudge = null;
    if (pb && Math.abs(this.d.player.getPlaybackRate() - pb.rate) > 1e-6) {
      this.armEcho(this.echo?.status ?? null, pb.rate);
      this.d.player.setPlaybackRate(pb.rate);
    }
  }

  /**
   * @state SYNC-08 — a local position jump we did not cause is a scrub: wait until it is
   * quiet for 400 ms, then send ONE seek with the final position.
   */
  private watchForScrub(now: number) {
    const p = this.d.player;
    const cur = p.getCurrentTime();
    const prev = this.prevPoll;
    this.prevPoll = { at: now, pos: cur };
    if (!prev || this.inEchoWindow()) return;
    const advance = p.getPlayerState() === YT_STATE.PLAYING ? ((now - prev.at) / 1000) * (p.getPlaybackRate() || 1) : 0;
    const jump = cur - (prev.pos + advance);
    if (Math.abs(jump) > SCRUB_JUMP_S) {
      this.scrub = { final: cur, lastAt: now };
    } else if (this.scrub && now - this.scrub.lastAt >= SCRUB_QUIET_MS) {
      this.scrub = null;
      // @state SYNC-07 — an unexpected seek is a user action; only the final position is sent.
      this.emit({ name: "seek", pos: cur });
    }
  }

  private adWatch: { at: number; pos: number } | null = null;
  private adReported = false;
  /**
   * @state PLY-11 — the IFrame API exposes no ad state, so: PLAYING while the room is playing but the position has not
   * moved for 4 s means an ad (or a stall we can't see). Report it so the room waits (never blocked, skipped or hidden);
   * report playing again as soon as the position moves.
   */
  private watchForAd(now: number) {
    const p = this.d.player;
    const watching = this.pb?.status === "playing" && this.pb.kind !== "live" && p.getPlayerState() === YT_STATE.PLAYING && !this.d.isHidden() && this.bufferingSince === null && !this.scrub;
    if (!watching) {
      this.adWatch = null;
      if (this.adReported) {
        this.adReported = false;
        this.d.report({ state: "playing" });
      }
      return;
    }
    const pos = p.getCurrentTime();
    if (!this.adWatch || Math.abs(pos - this.adWatch.pos) > 0.5) {
      this.adWatch = { at: now, pos };
      if (this.adReported) {
        this.adReported = false;
        this.d.report({ state: "playing" });
      }
    } else if (!this.adReported && now - this.adWatch.at >= AD_SUSPECT_MS) {
      this.adReported = true;
      this.d.report({ state: "ad-suspected" });
    }
  }

  private checkDrift() {
    const pb = this.pb;
    const p = this.d.player;
    if (!pb || !pb.videoId || pb.kind === "live") return;
    // @state SYNC-09 — corrections are suspended while buffering, loading, scrubbing, hidden, or an ad is suspected
    // (a frozen position for 1.5 s while PLAYING: seeking an ad would move the position and hide the stall from PLY-11)
    // (and, until the clock is calibrated, because expected position would be meaningless: SYNC-01).
    if (
      this.loading ||
      this.scrub ||
      this.d.isHidden() ||
      !this.d.calibrated() ||
      this.bufferingSince !== null ||
      this.adReported ||
      (this.adWatch !== null && this.d.now() - this.adWatch.at >= AD_HOLD_DRIFT_MS) ||
      this.d.now() < this.holdUntil ||
      p.getPlayerState() === YT_STATE.BUFFERING
    ) {
      this.status = "syncing";
      return;
    }
    const playing = pb.status === "playing" && p.getPlayerState() === YT_STATE.PLAYING;
    const drift = p.getCurrentTime() - this.expected(pb);
    const action = classifyDrift(drift, playing);

    if (action === "none") {
      // @state SYNC-02 — in sync: no corrective action.
      this.status = "in-sync";
      return;
    }
    this.status = "syncing";
    if (action === "nudge") {
      // @state SYNC-04 — small drift: temporary rate nudge, restored to the room rate afterwards.
      if (this.nudge) return; // already nudging; wait for it to finish
      const target = this.d.smoothCorrection() && !this.rateUnsupported
        ? nudgeRate(pb.rate, drift, p.getAvailablePlaybackRates())
        : null;
      if (target === null) {
        this.seekLocal(this.expected(pb));
        return;
      }
      const now = this.d.now();
      const closeMs = (Math.abs(drift) / Math.abs(target - pb.rate)) * 1000;
      this.nudge = { target, restoreAt: now + Math.min(10_000, Math.max(1000, closeMs)), confirmBy: now + RATE_CONFIRM_MS };
      p.setPlaybackRate(target);
      return;
    }
    // @state SYNC-05 — large drift (or any drift while paused): seek.
    if (this.nudge) this.restoreRate();
    this.seekLocal(this.expected(pb));
  }
}
