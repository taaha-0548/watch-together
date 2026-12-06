import { PROTOCOL_VERSION, type ChatMessage, type ClientMsg, type CmdBody, type Playback, type ServerMsg, type Settings, type Unplayable } from "../../shared/protocol";
import { expectedPosition } from "../../shared/sync-math";
import { eraseRoomLocal, getClientId, readLocal, writeLocal } from "../app/storage";
import * as chat from "../chat/chat-state";
import { initialChat } from "../chat/chat-state";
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
      hello: () => {
        const ownerToken = readLocal(`wt.owner.${this.roomId}`);
        const passcode = readLocal(`wt.pass.${this.roomId}`);
        return { type: "hello", v: PROTOCOL_VERSION, name: this.name, clientId: getClientId(), ...(ownerToken ? { ownerToken } : {}), ...(passcode ? { passcode } : {}) };
      },
      probeQuota: async () => (await fetch(`/api/rooms/${this.roomId}/preview`)).status === 503,
      isOnline: () => navigator.onLine,
      now: () => performance.now(),
      random: () => Math.random(),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      setInterval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
      onState: (conn) => {
        useRoom.getState().set({ conn });
        if (conn.s === "closed" || conn.s === "gone") this.eraseEverything();
      },
      onMessage: (m) => this.onMessage(m),
    });
    window.addEventListener("online", this.onOnline);
    window.addEventListener("offline", this.onOffline);
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("blur", this.onWindowBlur);
  }

  // ---- lifecycle ------------------------------------------------------------
  join(name: string, passcode?: string) {
    this.name = name;
    if (passcode) writeLocal(`wt.pass.${this.roomId}`, passcode);
    useRoom.getState().set({ isOwner: !!readLocal(`wt.owner.${this.roomId}`) });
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
    // MEM-05: a hidden tab never blocks Wait for everyone — say we are not loading or buffering.
    if (document.visibilityState === "hidden") {
      this.connector.send({ type: "player", state: "ready" });
      return;
    }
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
    this.unwatchPointer?.();
    this.unwatchPointer = null;
    this.engine = null;
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = null;
  }

  private pointerOverPlayer = false;
  private unwatchPointer: (() => void) | null = null;
  /** Hover is the one signal we get about a click that lands inside the cross-origin YouTube iframe. */
  private watchPointer(el: HTMLElement) {
    this.unwatchPointer?.();
    const host = el.parentElement ?? el;
    const enter = () => (this.pointerOverPlayer = true);
    const leave = () => {
      this.pointerOverPlayer = false;
      this.engine?.noteInteraction(); // the click may have been the last thing the pointer did
    };
    host.addEventListener("mouseenter", enter);
    host.addEventListener("mouseleave", leave);
    this.unwatchPointer = () => {
      host.removeEventListener("mouseenter", enter);
      host.removeEventListener("mouseleave", leave);
      this.pointerOverPlayer = false;
    };
  }

  async attachPlayer(el: HTMLElement) {
    const gen = ++this.attachGen;
    this.watchPointer(el);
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
      onError: (code) => this.reportPlayerError(code),
      onAutoplayBlocked: () => useRoom.getState().set({ autoplayBlocked: true }),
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
      isPlayerEngaged: () => this.pointerOverPlayer || (matchMedia("(pointer: coarse)").matches && document.activeElement instanceof HTMLIFrameElement),
      sendCmd: (cmd) => this.connector.send({ type: "cmd", cmd }),
      report: (r) => {
        if (r.state === "ad-suspected") useRoom.getState().set({ adSuspected: true });
        else if (r.state === "playing") useRoom.getState().set({ adSuspected: false });
        this.connector.send({ type: "player", ...r });
      },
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
        store.set({ roomName: m.roomName, members: m.members, playback: m.playback, queue: m.queue, settings: m.settings, unplayable: this.toLocalUnplayable(m.unplayable), waiting: m.waiting, videoInfo: m.videoInfo, room: m.room, owner: m.owner, isOwner: m.isOwner, userId: m.userId });
        store.updateChat((c) => chat.onWelcome(c, m.chat, m.hasMoreChat));
        // CHAT-04: bubbles that were pending while disconnected are resent once, with the same ids.
        for (const id of chat.pendingIds(useRoom.getState().chat)) this.resendChat(id);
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
      case "queue":
        store.set({ queue: m.queue });
        break;
      case "settings":
        store.set({ settings: m.settings });
        break;
      case "owner": {
        const mine = store.userId !== null && m.owner.userId === store.userId;
        store.set({ owner: m.owner, isOwner: m.owner.userId === null ? store.isOwner : mine });
        // someone else owns the room now: our old token no longer works, so forget it
        if (m.owner.userId !== null && !mine) writeLocal(`wt.owner.${this.roomId}`, "");
        break;
      }
      case "ownerToken":
        // PERM-04: we were made the owner (or claimed it): keep the new token so a refresh stays the owner
        writeLocal(`wt.owner.${this.roomId}`, m.token);
        store.set({ isOwner: true });
        break;
      case "roomFlags":
        store.set({ room: m.room });
        break;
      case "videoInfo":
        store.set({ videoInfo: m.info });
        break;
      case "waiting":
        store.set({ waiting: m.names });
        break;
      case "unplayable":
        store.set({ unplayable: this.toLocalUnplayable(m.unplayable) });
        break;
      case "notice":
        store.set({ toast: m.text });
        break;
      case "system":
        store.addLine({ text: m.text });
        break;
      case "chat.msg":
        store.updateChat((c) => chat.clearTyping(chat.onMsg(c, m.message), m.message.userId));
        break;
      case "chat.reactions":
        store.updateChat((c) => chat.onReactions(c, m.messageId, m.reactions));
        break;
      case "chat.deleted":
        store.updateChat((c) => chat.onDeleted(c, m.messageId));
        break;
      case "chat.older":
        store.updateChat((c) => chat.onOlder(c, m.messages, m.hasMore));
        break;
      case "chat.rejected":
        store.updateChat((c) => chat.onRejected(c, m.id, m.message, m.retryable));
        break;
      case "typing":
        store.updateChat((c) => chat.onTyping(c, m.userId, m.name, Date.now()));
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
  /** PLY-09: tell the server once per video; it decides what happens to the room. */
  private erroredVideo: string | null = null;
  private reportPlayerError(code: number) {
    const videoId = useRoom.getState().playback?.videoId;
    if (!videoId || this.erroredVideo === videoId) return;
    this.erroredVideo = videoId;
    this.connector.send({ type: "player", state: "error", videoId, code });
  }
  private toLocalUnplayable(u: Unplayable | null) {
    return u ? { videoId: u.videoId, code: u.code, reason: u.reason, skipAt: u.skipInMs === null ? null : Date.now() + u.skipInMs } : null;
  }
  /** LIVE: seek this player to the live edge. */
  jumpToLive() {
    this.engine?.jumpToLive(useRoom.getState().videoInfo?.startedAt ?? null);
  }
  /** The room's clock, for the undo window. */
  serverNow() {
    return this.clock.serverNow();
  }
  /** PLY-10: the person tapped the banner. */
  startAfterBlock() {
    useRoom.getState().set({ autoplayBlocked: false });
    this.engine?.startAfterBlock();
  }
  /** Stay on the broken video's card instead of skipping (QUEUE-09). */
  stay() {
    this.connector.send({ type: "stay" });
  }
  updateSettings(settings: Partial<Settings>) {
    this.connector.send({ type: "settings.update", settings });
  }
  /** Queue (QUEUE-*): every action names items by id, never by position. */
  queueAdd(videoId: string, startAt?: number) {
    this.connector.send({ type: "queue.add", id: crypto.randomUUID(), videoId, ...(startAt !== undefined ? { startAt } : {}) });
  }
  queueRemove(itemId: string) {
    this.connector.send({ type: "queue.remove", itemId });
  }
  queueMove(itemId: string, beforeId: string | null) {
    this.connector.send({ type: "queue.move", itemId, beforeId });
  }
  queuePlayNow(itemId: string) {
    this.connector.send({ type: "queue.playNow", itemId });
  }
  /** MEM-03: change your display name (server validates and announces). */
  rename(name: string) {
    const trimmed = name.trim();
    if (!trimmed || trimmed === this.name) return;
    this.name = trimmed;
    this.connector.send({ type: "rename", name: trimmed });
  }

  // ---- chat -----------------------------------------------------------------
  private lastTypingSent = 0;

  /** CHAT-03: optimistic bubble first, then the wire. While disconnected it simply stays pending (CHAT-04). */
  sendChat(text: string, replyTo: string | null) {
    const st = useRoom.getState();
    const trimmed = text.trim();
    if (!trimmed) return;
    const reply = replyTo ? st.chat.items.find((i) => i.msg.id === replyTo)?.msg : undefined;
    const msg: ChatMessage = {
      id: crypto.randomUUID(),
      seq: Number.MAX_SAFE_INTEGER,
      userId: st.userId ?? "",
      name: this.name,
      text: trimmed,
      t: Date.now(),
      replyTo: reply ? { id: reply.id, name: reply.name, snippet: [...reply.text].slice(0, 80).join("") } : null,
      deleted: false,
      reactions: {},
    };
    st.updateChat((c) => chat.addPending(c, msg));
    st.set({ replyTo: null });
    this.resendChat(msg.id);
  }
  private resendChat(id: string) {
    const item = useRoom.getState().chat.items.find((i) => i.msg.id === id);
    if (!item) return;
    this.connector.send({ type: "chat.send", id, text: item.msg.text, ...(item.msg.replyTo ? { replyTo: item.msg.replyTo.id } : {}) });
  }
  retryChat(id: string) {
    useRoom.getState().updateChat((c) => chat.retry(c, id));
    this.resendChat(id);
  }
  discardChat(id: string) {
    useRoom.getState().updateChat((c) => chat.discard(c, id));
  }
  react(messageId: string, emoji: string, on: boolean) {
    this.connector.send({ type: "chat.react", messageId, emoji, on });
  }
  deleteChat(messageId: string) {
    this.connector.send({ type: "chat.delete", messageId });
  }
  loadOlder() {
    const before = chat.oldestSeq(useRoom.getState().chat);
    if (before !== null) this.connector.send({ type: "chat.history", beforeSeq: before });
  }
  /** Throttled client-side too (the server also enforces 1 / 3 s: CHAT-11). */
  typing() {
    const now = Date.now();
    if (now - this.lastTypingSent < 3000) return;
    this.lastTypingSent = now;
    this.connector.send({ type: "typing" });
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
  /** CONN-09: try again with a passcode (the name is already known). */
  retryWithPasscode(passcode: string) {
    writeLocal(`wt.pass.${this.roomId}`, passcode);
    this.connector.start();
  }
  transferOwnership(userId: string) {
    this.connector.send({ type: "owner.transfer", userId });
  }
  claimOwnership() {
    this.connector.send({ type: "owner.claim" });
  }
  queueVote(itemId: string, on: boolean) {
    this.connector.send({ type: "queue.vote", itemId, on });
  }
  setPasscode(passcode: string | null) {
    this.connector.send({ type: "room.setPasscode", passcode });
  }
  lockRoom(locked: boolean) {
    this.connector.send({ type: "room.lock", locked });
  }
  /** @state ROOM-10 — owner only (the server checks): erases the room for everyone. */
  closeRoom() {
    this.connector.send({ type: "room.close" });
  }
  /** The room is gone for good: forget what this browser kept about it and drop everything held in memory (chat, queue, people, video). */
  private eraseEverything() {
    eraseRoomLocal(this.roomId);
    this.detachPlayer();
    useRoom.getState().set({
      roomName: "",
      members: [],
      playback: null,
      queue: [],
      lines: [],
      chat: initialChat(),
      userId: null,
      isOwner: false,
      replyTo: null,
      waiting: [],
      videoInfo: null,
      unplayable: null,
      room: { locked: false, passcode: false },
      owner: { userId: null, claimUserId: null },
    });
  }
  kick(userId: string) {
    this.connector.send({ type: "kick", userId });
  }
  /** "Use here" after another tab replaced us (CONN-13). */
  useHere() {
    this.connector.start();
  }
}
