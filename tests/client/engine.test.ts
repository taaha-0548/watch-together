import { beforeEach, describe, expect, it } from "vitest";
import type { CmdBody, Playback } from "../../shared/protocol";
import { SyncEngine, type PlayerReport } from "../../src/sync/engine";
import { YT_STATE } from "../../src/sync/types";
import { FakePlayer } from "./helpers";

const SERVER_OFFSET = 50_000;

function mkPb(p: Partial<Playback> = {}): Playback {
  return {
    videoId: "dQw4w9WgXcQ", kind: "vod", status: "playing", posAtRef: 100, refServerTime: SERVER_OFFSET,
    rate: 1, seq: 1, setBy: null, cause: "play", duration: 600, lastSeek: null, ...p,
  };
}

class Harness {
  now = 0;
  hidden = false;
  engaged = false;
  calibrated = true;
  smooth = true;
  player = new FakePlayer();
  cmds: CmdBody[] = [];
  reports: PlayerReport[] = [];
  engine: SyncEngine;
  constructor() {
    this.engine = new SyncEngine({
      player: this.player,
      now: () => this.now,
      serverNow: () => this.now + SERVER_OFFSET,
      calibrated: () => this.calibrated,
      isHidden: () => this.hidden,
      isPlayerEngaged: () => this.engaged,
      sendCmd: (c) => this.cmds.push(c),
      report: (r) => this.reports.push(r),
      smoothCorrection: () => this.smooth,
    });
    this.player.onState = (s) => this.engine.onPlayerState(s);
    this.player.onRate = (r) => this.engine.onRateChange(r);
  }
  /** advance time in 250 ms steps, polling like the real session does */
  run(ms: number) {
    for (let t = 0; t < ms; t += 250) {
      this.now += 250;
      this.player.tick(250);
      this.player.flush();
      this.engine.poll();
    }
  }
  /** load + settle a playing video at its expected position */
  loaded(pb = mkPb()) {
    this.engine.applyPlayback(pb);
    this.player.flush();
    this.player.calls.length = 0;
    this.cmds.length = 0;
    this.reports.length = 0;
    return pb;
  }
}

let h: Harness;
beforeEach(() => {
  h = new Harness();
});

describe("sync engine", () => {
  it("[PLY-04] a load disables drift correction, reports `loading`, then `ready` with the duration", () => {
    h.engine.applyPlayback(mkPb());
    expect(h.player.calls[0]).toBe("load:dQw4w9WgXcQ@100.0:play");
    expect(h.reports).toEqual([{ state: "loading", videoId: "dQw4w9WgXcQ" }]);
    h.player.time = 500; // wildly off while loading: must NOT be corrected
    for (let i = 0; i < 20; i++) {
      h.now += 250; // time passes but the player has not settled yet (no events delivered)
      h.engine.poll();
    }
    expect(h.player.calls.filter((c) => c.startsWith("seek"))).toEqual([]);
    expect(h.reports).toEqual([{ state: "loading", videoId: "dQw4w9WgXcQ" }]);
    h.player.flush(); // the player settles
    expect(h.reports.at(-1)).toMatchObject({ state: "ready", videoId: "dQw4w9WgXcQ", duration: 600 });
  });

  it("[SYNC-06] events caused by applying a remote change are swallowed, never re-broadcast", () => {
    h.loaded(mkPb({ status: "paused", seq: 1, posAtRef: 100 }));
    h.engine.applyPlayback(mkPb({ status: "playing", seq: 2, posAtRef: 100, refServerTime: h.now + SERVER_OFFSET }));
    expect(h.player.calls).toContain("play");
    h.player.flush(); // the PLAYING event our play() caused
    expect(h.cmds).toEqual([]);
    h.engine.applyPlayback(mkPb({ status: "paused", seq: 3, posAtRef: 100 }));
    h.player.flush();
    expect(h.cmds).toEqual([]); // no ping-pong
  });

  it("[SYNC-07][PLY-07] a pause right after the user touched our UI is a user action => cmd pause", () => {
    h.loaded();
    h.run(2000);
    h.engine.noteInteraction();
    h.player.external(YT_STATE.PAUSED);
    expect(h.cmds).toEqual([{ name: "pause" }]);
  });

  it("[SYNC-07][PLY-07] pressing Play never pauses the room: a transient paused while the player warms up is ignored", () => {
    h.loaded(mkPb({ status: "paused", seq: 1 }));
    h.run(1000);
    h.engine.noteInteraction(); // the user's own click on Play
    h.engine.applyPlayback(mkPb({ status: "playing", seq: 2 })); // the room starts
    expect(h.player.calls).toContain("play");
    h.player.external(YT_STATE.BUFFERING);
    h.player.external(YT_STATE.PAUSED); // YouTube blips paused before it plays
    h.player.external(YT_STATE.PLAYING);
    expect(h.cmds).toEqual([]);
  });

  it("[SYNC-07][PLY-07] a real pause after the video has been playing still pauses the room", () => {
    h.loaded();
    h.run(5000);
    h.engine.noteInteraction();
    h.player.external(YT_STATE.PLAYING);
    h.player.external(YT_STATE.PAUSED);
    expect(h.cmds).toEqual([{ name: "pause" }]);
  });

  it("[SYNC-12] a pause with no recent interaction only resyncs this member, never pauses the room", () => {
    h.loaded();
    h.run(8000); // long after any interaction
    h.player.external(YT_STATE.PAUSED); // e.g. headphones unplugged / OS audio focus
    expect(h.cmds).toEqual([]);
    expect(h.player.calls).toContain("play"); // put back where the room is
  });

  it("[SYNC-07] a click inside YouTube's own controls (pointer on the player, no other interaction for a long time) is a user action, not something to revert", () => {
    h.loaded();
    h.run(30_000); // the last page-level interaction is long ago: clicks inside the iframe never reach our page
    h.engaged = true;
    h.player.external(YT_STATE.PAUSED);
    expect(h.cmds).toEqual([{ name: "pause" }]);
    expect(h.player.calls).not.toContain("play");
  });

  it("[SYNC-07] the same click while the tab is hidden still is not", () => {
    h.loaded();
    h.run(30_000);
    h.engaged = true;
    h.hidden = true;
    h.player.external(YT_STATE.PAUSED);
    expect(h.cmds).toEqual([]);
  });

  it("[SYNC-12] a pause while the tab is hidden is never a user action, even right after an interaction", () => {
    h.loaded();
    h.engine.noteInteraction();
    h.hidden = true;
    h.player.external(YT_STATE.PAUSED);
    expect(h.cmds).toEqual([]);
    expect(h.player.calls).toContain("play");
  });

  it("[SYNC-07] a local play while the room is paused follows the same user-action rule", () => {
    h.loaded(mkPb({ status: "paused", seq: 5 }));
    h.run(8000);
    h.player.external(YT_STATE.PLAYING);
    expect(h.cmds).toEqual([]);
    expect(h.player.calls).toContain("pause");
    h.player.calls.length = 0;
    h.run(1000);
    h.engine.noteInteraction();
    h.player.external(YT_STATE.PLAYING);
    expect(h.cmds).toEqual([{ name: "play" }]);
  });

  it("[SYNC-11] stale or duplicate playback updates are ignored", () => {
    h.loaded(mkPb({ seq: 5 }));
    h.engine.applyPlayback(mkPb({ seq: 4, status: "paused" }));
    h.engine.applyPlayback(mkPb({ seq: 5, status: "paused" }));
    h.player.flush();
    expect(h.player.calls).toEqual([]);
  });

  it("[SYNC-02] drift under 0.35 s: no corrective action and status is in-sync", () => {
    h.loaded();
    h.player.time += 0.2;
    h.run(2500);
    expect(h.player.calls).toEqual([]);
    expect(h.engine.status).toBe("in-sync");
  });

  it("[SYNC-04] 0.35–2 s drift while playing: temporary rate nudge, restored to the room rate", () => {
    h.loaded();
    h.player.time -= 1; // 1 s behind
    h.run(2250);
    expect(h.player.calls).toContain("rate:1.25"); // closest offered step above 1.05
    expect(h.player.calls.some((c) => c.startsWith("seek"))).toBe(false);
    h.run(5000);
    expect(h.player.rate).toBe(1); // restored
  });

  it("[SYNC-04] smooth correction off => small drift is fixed by seeking instead", () => {
    h.smooth = false;
    h.loaded();
    h.player.time -= 1;
    h.run(2250);
    expect(h.player.calls.some((c) => c.startsWith("seek"))).toBe(true);
    expect(h.player.calls.some((c) => c.startsWith("rate"))).toBe(false);
  });

  it("[PLY-12] a nudge that never fires onPlaybackRateChange falls back to seeking, and stops nudging", () => {
    h.player.applyRateChanges = false;
    h.loaded();
    h.player.time -= 1;
    h.run(2250);
    expect(h.player.calls.some((c) => c.startsWith("rate:"))).toBe(true);
    h.run(1500); // > 1 s confirmation window
    h.player.time -= 1;
    h.run(2250);
    const seeks = h.player.calls.filter((c) => c.startsWith("seek"));
    expect(seeks.length).toBeGreaterThan(0);
    const nudgesBefore = h.player.calls.filter((c) => c.startsWith("rate:")).length;
    h.player.time -= 1;
    h.run(4000);
    expect(h.player.calls.filter((c) => c.startsWith("rate:")).length).toBe(nudgesBefore); // no more nudges
  });

  it("[SYNC-05] drift over 2 s: seekTo the expected position", () => {
    h.loaded();
    h.player.time += 10;
    h.run(2250);
    const seek = h.player.calls.find((c) => c.startsWith("seek"));
    expect(seek).toBeDefined();
    expect(h.player.time).toBeCloseTo(100 + h.now / 1000, 0);
  });

  it("[SYNC-05] a paused room corrects any drift above 0.35 s by seeking", () => {
    h.loaded(mkPb({ status: "paused", posAtRef: 100, seq: 2 }));
    h.player.time = 100.6;
    h.run(2250);
    expect(h.player.calls.some((c) => c.startsWith("seek:100.0"))).toBe(true);
  });

  it("[PLY-06] while playing the 2 s drift loop is active", () => {
    h.loaded();
    h.player.time += 30;
    h.run(2000);
    expect(h.player.calls.some((c) => c.startsWith("seek"))).toBe(true);
  });

  it("[SYNC-08] scrubbing sends ONE seek with the final position after 400 ms of quiet", () => {
    h.loaded();
    h.run(500);
    for (const pos of [150, 200, 260, 320]) {
      h.player.time = pos; // the user drags the native scrub bar
      h.now += 250;
      h.player.flush();
      h.engine.poll();
    }
    expect(h.cmds).toEqual([]); // nothing yet: still scrubbing
    h.run(1000);
    const seeks = h.cmds.filter((c) => c.name === "seek");
    expect(seeks).toHaveLength(1);
    expect((seeks[0] as { pos: number }).pos).toBeGreaterThan(319);
    expect(h.player.calls.some((c) => c.startsWith("seek"))).toBe(false); // no correction during the scrub, nor before the server answers
  });

  it("[SYNC-09] corrections are suspended while hidden, uncalibrated, buffering or loading", () => {
    h.loaded();
    h.player.time += 30;
    h.hidden = true;
    h.run(4000);
    expect(h.player.calls).toEqual([]);
    h.hidden = false;
    h.calibrated = false;
    h.run(4000);
    expect(h.player.calls).toEqual([]);
    h.calibrated = true;
    h.player.external(YT_STATE.BUFFERING);
    h.run(4000);
    expect(h.player.calls).toEqual([]);
  });

  it("[SYNC-09] correction resumes immediately once the suspension ends", () => {
    h.loaded();
    h.player.time += 30;
    h.hidden = true;
    h.run(4000);
    h.hidden = false;
    h.run(2250);
    expect(h.player.calls.some((c) => c.startsWith("seek"))).toBe(true);
  });

  it("[PLY-05] buffering is reported after 1.5 s and never corrected; `playing` is reported when it ends", () => {
    h.loaded();
    h.player.external(YT_STATE.BUFFERING);
    h.run(1000);
    expect(h.reports).toEqual([]);
    h.run(1000);
    expect(h.reports).toEqual([{ state: "buffering" }]);
    h.run(3000);
    expect(h.reports).toHaveLength(1); // once
    h.player.external(YT_STATE.PLAYING);
    expect(h.reports.at(-1)).toEqual({ state: "playing" });
    expect(h.player.calls.some((c) => c.startsWith("seek"))).toBe(false);
  });

  it("after a seek we made rebuffers, the player jumps to the room position instead of nudging for ages", () => {
    const pb = h.loaded();
    h.run(2000);
    // someone seeks far ahead: we seek locally, then the player buffers for 2 s while the room keeps playing
    h.engine.applyPlayback({ ...pb, seq: pb.seq + 1, posAtRef: 300, refServerTime: h.now + SERVER_OFFSET });
    expect(h.player.calls.some((c) => c.startsWith("seek:300"))).toBe(true);
    h.player.calls.length = 0;
    h.player.external(YT_STATE.BUFFERING);
    h.now += 2000; // the player's clock stands still while buffering, the room's does not
    h.player.external(YT_STATE.PLAYING);
    expect(h.player.calls.some((c) => c.startsWith("seek:302"))).toBe(true);
  });

  it("no catch-up jump after plain buffering that no seek of ours caused", () => {
    h.loaded();
    h.run(15_000);
    h.player.calls.length = 0;
    h.player.external(YT_STATE.BUFFERING);
    h.now += 3000;
    h.player.external(YT_STATE.PLAYING);
    expect(h.player.calls.some((c) => c.startsWith("seek"))).toBe(false);
  });

  it("[SYNC-07] changing speed in YouTube's own menu is a user action => cmd rate (room-wide)", () => {
    h.loaded();
    h.player.rate = 1.5;
    h.engine.onRateChange(1.5);
    expect(h.cmds).toEqual([{ name: "rate", r: 1.5 }]);
  });

  it("Resync me re-applies the room state with the tight tolerance", () => {
    h.loaded();
    h.player.time += 1; // 1 s ahead: small enough that the drift loop would only nudge
    h.engine.resync();
    expect(h.player.calls.some((c) => c.startsWith("seek"))).toBe(true);
  });
});

describe("autoplay blocked", () => {
  it("[PLY-10] tapping the banner starts the player inside the tap and resyncs to the room", () => {
    const h = new Harness();
    h.loaded();
    h.player.calls.length = 0;
    h.engine.startAfterBlock();
    expect(h.player.calls).toContain("play");
  });
});

describe("ad heuristic", () => {
  it("[PLY-11] PLAYING with a frozen position for 4 s is reported as ad-suspected, and playing again once it moves", () => {
    const h = new Harness();
    h.loaded();
    h.reports.length = 0;
    for (let t = 0; t < 5000; t += 250) {
      h.now += 250; // the player says PLAYING but its clock does not move (no player.tick)
      h.engine.poll();
    }
    expect(h.reports.map((r) => r.state)).toContain("ad-suspected");
    h.reports.length = 0;
    h.player.time += 30; // the ad is over: the real video position shows up
    h.now += 250;
    h.engine.poll();
    expect(h.reports.map((r) => r.state)).toContain("playing");
  });

  it("[PLY-11] normal playback is never reported as an ad", () => {
    const h = new Harness();
    h.loaded();
    h.reports.length = 0;
    h.run(20_000);
    expect(h.reports.map((r) => r.state)).not.toContain("ad-suspected");
  });
});

describe("live streams", () => {
  const livePb = () => mkPb({ kind: "live", status: "playing", posAtRef: 0 });

  it("[LIVE-03] on a live stream the person's own pause is local: nothing is sent to the room", () => {
    const h = new Harness();
    h.loaded(livePb());
    h.engine.noteInteraction();
    h.player.external(YT_STATE.PAUSED);
    h.run(1000);
    expect(h.cmds).toEqual([]);
  });

  it("[LIVE-03] a live stream is never drift-corrected, however far apart viewers are", () => {
    const h = new Harness();
    h.loaded(livePb());
    h.player.calls.length = 0;
    h.player.time += 60; // far from where an ordinary video would be expected
    h.run(6000);
    expect(h.player.calls.filter((c) => c.startsWith("seek"))).toEqual([]);
  });

  it("[LIVE-07] Jump to live seeks to getDuration(), or to the time since the stream started when that is 0", () => {
    const h = new Harness();
    h.loaded(livePb());
    h.player.duration = 5400;
    h.player.calls.length = 0;
    h.engine.jumpToLive(null);
    expect(h.player.calls).toContain("seek:5400.0");
    h.player.duration = 0;
    h.player.calls.length = 0;
    h.engine.jumpToLive(SERVER_OFFSET - 7_200_000 + 0); // started two hours before "now" on the server clock
    expect(h.player.calls).toContain("seek:7200.0");
  });
});
