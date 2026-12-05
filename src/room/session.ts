import { PROTOCOL_VERSION, type ClientMsg, type CmdBody, type Playback, type ServerMsg } from "../../shared/protocol";
import { expectedPosition } from "../../shared/sync-math";
import { getClientId } from "../app/storage";
import { createYouTubePlayer, loadYouTubeApi } from "../player/youtube";
import { ClockSync, RECALIBRATE_MS } from "../sync/clock";
import { SyncEngine } from "../sync/engine";
import { Connector } from "./connector";
import { openRoomSocket } from "./socket";
import { useRoom } from "./store";

/**
 * Per-room, non-React orchestration: connection, clock sync, YouTube player and the sync engine.
 * The React tree only reads the zustand store and calls the user* methods.
 */
export class RoomSession {
  private clock = new ClockSync({ perf: () => performance.now(), wall: () => Date.now() });
  private connector: Connector;
  private engine: SyncEngine | null = null;
  private pendingPlayback: Playback | null = null; // @state PLY-01 — intents queued until the player is ready
  private name = "";
  private pingT0 = 0;
  private timers: unknown[] = [];
  private destroyPlayer: (() => void) | null = null;
  private disposed = false;

  constructor(private roomId: string) {
    this.connector = new Connector({
      openSocket: () => openRoomSocket(this.roomId),
      hello: () => ({ type: "hello", v: PROTOCOL_VERSION, name: this.name, clientId: getClientId() }),
      isOnline: () => navigator.onLine,
      now: () => performance.now(),
      random: () => Math.random(),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      setInterval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
      onState: (conn) => useRoom.getState().set({ conn }),
      onMessage: (m) => this.onMessage(m),
    });
    window.addEventListener("online", this.onOnline);
    window.addEventListener("offline", this.onOffline);
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("blur", this.onWindowBlur);
  }

  // ---- lifecycle ------------------------------------------------------------
  join(name: string) {
    this.name = name;
    this.connector.start();
  }

  dispose() {
    this.disposed = true;
    this.connector.stop();
    this.detachPlayer();
    this.timers.forEach((t) => clearInterval(t as ReturnType<typeof setInterval>));
    window.removeEventListener("online", this.onOnline);
    window.removeEventListener("offline", this.onOffline);
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("blur", this.onWindowBlur);
  }

  private onOnline = () => this.connector.handleOnline();
  private onOffline = () => this.connector.handleOffline();

  /** MEM-05 (client part): recalibrate and hard-resync when the tab becomes visible again. */
  private onVisibility = () => {
    if (document.visibilityState !== "visible") return;
    this.clock.invalidate();
    this.startClockRound();
    this.engine?.resync();
  };

  /** Clicking into the YouTube iframe moves focus there: that is a real user interaction. */
  private onWindowBlur = () => {
    setTimeout(() => {
      if (document.activeElement instanceof HTMLIFrameElement) this.engine?.noteInteraction();
    }, 0);
  };

  // ---- player ---------------------------------------------------------------
  private attachGen = 0;
  private tickTimer: ReturnType<typeof setInterval> | null = null;

  /** Tear the player down (React StrictMode mounts effects twice in dev; layout changes never call this: UI-01). */
  detachPlayer() {
    this.attachGen++;
    this.destroyPlayer?.();
    this.destroyPlayer = null;
    this.engine = null;
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = null;
  }

  async attachPlayer(el: HTMLElement) {
    const gen = ++this.attachGen;
    const set = useRoom.getState().set;
    set({ playerStatus: "loading-api" });
    try {
      await loadYouTubeApi();
    } catch {
      set({ playerStatus: "blocked" });
      return;
    }
    if (this.disposed || gen !== this.attachGen) return;
    const player = await createYouTubePlayer(el, {
      onState: (s) => this.engine?.onPlayerState(s),
      onRate: (r) => this.engine?.onRateChange(r),
    });
    if (this.disposed || gen !== this.attachGen) {
      player.destroy();
      return;
    }
    this.destroyPlayer = () => player.destroy();
    this.engine = new SyncEngine({
      player,
      now: () => performance.now(),
      serverNow: () => this.clock.serverNow(),
      calibrated: () => this.clock.calibrated,
      isHidden: () => document.visibilityState === "hidden",
      sendCmd: (cmd) => this.connector.send({ type: "cmd", cmd }),
      report: (r) => this.connector.send({ type: "player", ...r }),
      smoothCorrection: () => true,
    });
    set({ playerStatus: "ready" });
    if (this.pendingPlayback) this.engine.applyPlayback(this.pendingPlayback, { force: true });
    this.tickTimer = setInterval(() => this.tick(), 250);
  }

  retryPlayer(el: HTMLElement) {
    void this.attachPlayer(el);
  }

  private tick() {
    if (this.clock.checkJump()) this.startClockRound(); // @state SYNC-03
    this.engine?.poll();
    const st = useRoom.getState();
    const syncing = this.engine?.status !== "in-sync";
    if (st.engineSyncing !== syncing || st.calibrated !== this.clock.calibrated) {
      st.set({ engineSyncing: syncing, calibrated: this.clock.calibrated });
    }
  }

  // ---- clock sync -----------------------------------------------------------
  private startClockRound() {
    this.pingT0 = this.clock.beginRound();
    this.connector.sendRaw({ type: "ping", t0: this.pingT0 });
  }

  // ---- messages -------------------------------------------------------------
  private onMessage(m: ServerMsg) {
    const store = useRoom.getState();
    switch (m.type) {
      case "welcome":
        store.set({ roomName: m.roomName, members: m.members, playback: m.playback });
        this.startClockRound();
        if (!this.recalTimer) {
          this.recalTimer = setInterval(() => this.connector.state.s === "connected" && this.startClockRound(), RECALIBRATE_MS);
          this.timers.push(this.recalTimer);
        }
        // Reconnect / first join: take the fresh snapshot and resync immediately (spec 4.9).
        this.engine?.resetSeq();
        this.pendingPlayback = m.playback;
        this.engine?.applyPlayback(m.playback, { force: true });
        break;
      case "pong": {
        const done = this.clock.onPong(m.t0, m.serverTime);
        if (!done) this.connector.sendRaw({ type: "ping", t0: this.clock.nextPing() });
        else {
          store.set({ calibrated: true });
          this.engine?.resync();
        }
        break;
      }
      case "playback":
        store.set({ playback: m.playback });
        this.pendingPlayback = m.playback;
        this.engine?.applyPlayback(m.playback);
        break;
      case "members":
        store.set({ members: m.members });
        break;
      case "system":
        store.addLine({ kind: "system", text: m.text });
        break;
      case "echo":
        store.addLine({ kind: "chat", who: m.from.name, text: m.text });
        break;
      case "error":
        store.set({ toast: m.message });
        break;
    }
  }
  private recalTimer: unknown = null;

  // ---- user actions (every one counts as an interaction for SYNC-12) -----------
  command(cmd: CmdBody) {
    this.engine?.noteInteraction();
    this.connector.send({ type: "cmd", cmd });
  }
  send(msg: ClientMsg) {
    this.connector.send(msg);
  }
  /** Where the room playhead should be right now (for ±10 s buttons). */
  expectedNow(): number {
    const pb = useRoom.getState().playback;
    return pb ? expectedPosition(pb, this.clock.serverNow()) : 0;
  }
  resync() {
    this.engine?.noteInteraction();
    this.engine?.resync();
  }
  noteInteraction() {
    this.engine?.noteInteraction();
  }
  /** "Use here" after another tab replaced us (CONN-13). */
  useHere() {
    this.connector.start();
  }
}
