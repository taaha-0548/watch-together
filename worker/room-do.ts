import { DurableObject } from "cloudflare:workers";
import {
  CLOSE,
  ClientMsg,
  HEARTBEAT_PING,
  HEARTBEAT_PONG,
  MAX_FRAME_CHARS,
  PROTOCOL_VERSION,
  DEFAULT_SETTINGS,
  PlaybackSchema,
  QueueItemSchema,
  type Unplayable,
  type VideoInfo,
  SettingsSchema,
  type ChatRejectCode,
  type ClientMsg as ClientMsgType,
  type Member,
  type OwnerState,
  type RoomFlags,
  type UnauthorizedReason,
  type Playback,
  type Settings,
  type QueueItem,
  type Preview,
  type ServerMsg,
} from "../shared/protocol";
import { detector, metadata, type VideoDetails } from "./metadata";
import { AUTO_SKIP_MS, describePlayerError } from "../shared/player-errors";
import { check, type Action } from "../shared/permissions";
import { expectedPosition, formatTime } from "../shared/sync-math";
import { addItem, moveItem, removeItem, setVote, takeItem, takeNext } from "../shared/queue";
import { endPlayback, freezePlayback, initialPlayback, reducePlayback } from "../shared/playback";
import { CHAT_PAGE, ChatStore, TYPING_THROTTLE_MS, checkRate, ensureChatSchema } from "./chat-store";
import { sha256Hex, timingSafeEqualHex } from "./hash";

/** Per-socket data kept via serializeAttachment (limit 16,384 bytes; we use ~150). */
interface Attachment {
  userId: string;
  name: string;
  clientId: string;
  /** Set right before we close a socket because the same client connected again (CONN-13). */
  replaced?: boolean;
  /** Proved knowledge of the owner token at hello (hash compare). */
  isOwner?: boolean;
  /** Last player state this member reported (Wait for everyone, section 4.6). Absent = never reported (no player). */
  /** Removed by the owner: the close is deliberate, so no "left" line (CONN-10). */
  kicked?: boolean;
  /** The room was closed and wiped: the socket's close must not touch storage again (ROOM-10). */
  roomClosed?: boolean;
  /** When this browser joined ("longest-present" decides who may claim an absent owner's room). */
  since?: number;
  ps?: "loading" | "buffering" | "ready" | "playing" | "ad";
  /** Recent chat send times for the 5 msgs / 3 s limit (kept here so it survives hibernation). */
  sent?: number[];
  lastTypingAt?: number;
}

const EXPIRY_MS = 24 * 3600 * 1000; // idle rooms are deleted after 1 day
/** A refresh or a flaky reconnect is invisible if the same person is back within this window (MEM-02, ROOM-04). */
const GRACE_MS = 8000;
/** The owner has been away this long: the longest-present member may claim ownership (PERM-05). */
const OWNER_ABSENT_MS = 10 * 60 * 1000;
const send = (ws: WebSocket, msg: ServerMsg) => ws.send(JSON.stringify(msg));

export class RoomDO extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Minimal constructor work: it re-runs after every hibernation wake-up.
    // All state lives in SQLite + socket attachments, never only in memory.
    ctx.blockConcurrencyWhile(async () => this.ensureSchema());
    // Heartbeat answered by the runtime without waking the object (CONN-14 client side).
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(HEARTBEAT_PING, HEARTBEAT_PONG));
  }

  // ---- storage helpers ----------------------------------------------------
  private ensureSchema() {
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    // Every timed behaviour is a row here; one alarm is scheduled for the earliest (assumption 3).
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS deadlines (kind TEXT PRIMARY KEY, at INTEGER NOT NULL)");
    ensureChatSchema(this.ctx.storage.sql);
  }

  private get chat() {
    return new ChatStore(this.ctx.storage.sql);
  }

  private getMeta(key: string): string | null {
    const rows = this.ctx.storage.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = ?", key).toArray();
    return rows[0]?.value ?? null;
  }
  private putMeta(key: string, value: string) {
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", key, value);
  }

  // @state ROOM-01
  private isCreated(): boolean {
    return this.getMeta("owner_hash") !== null;
  }

  private getPlayback(): Playback {
    const raw = this.getMeta("playback");
    const parsed = raw ? PlaybackSchema.safeParse(JSON.parse(raw)) : null;
    return parsed?.success ? parsed.data : initialPlayback(Date.now());
  }

  private getSettings(): Settings {
    const raw = this.getMeta("settings");
    const parsed = raw ? SettingsSchema.safeParse(JSON.parse(raw)) : null;
    return parsed?.success ? parsed.data : DEFAULT_SETTINGS;
  }

  /**
   * Checked at processing time, so a settings change always applies to the very next command (PERM-03).
   * @state PB-12 — a denied command leaves state unchanged; only the sender is told, and gets the current state to resync to.
   * @state PERM-03 — the setting is read fresh on every message, never cached on the socket.
   */
  private allowed(ws: WebSocket, att: Attachment, action: Action): boolean {
    const res = check(this.getSettings(), action, !!att.isOwner);
    if (res.ok) return true;
    send(ws, { type: "error", code: "forbidden", message: res.reason });
    send(ws, { type: "playback", playback: this.getPlayback(), serverNow: Date.now() });
    send(ws, { type: "queue", queue: this.getQueue() });
    return false;
  }

  /**
   * Fill in the title in the background.
   * @state QUEUE-04 — the item is queued and playable at once, titled by its videoId while this runs.
   * @state QUEUE-05 — on success the title is stored and the new list broadcast.
   * @state QUEUE-06 — on failure nothing changes: the item stays, titled by its videoId.
   */
  private async fillTitle(itemId: string, videoId: string) {
    const meta = await metadata.fetchMeta(videoId);
    if (!meta) return;
    const q = this.getQueue();
    if (!q.some((i) => i.id === itemId)) return; // removed or already played meanwhile
    const next = q.map((i) => (i.id === itemId ? { ...i, title: meta.title } : i));
    try {
      this.putQueue(next);
    } catch {
      return;
    }
    this.broadcast({ type: "queue", queue: next });
  }

  /** The current video cannot play (PLY-09). Stored as {videoId, code, skipAt}; the card the clients show is derived from it. */
  private getUnplayable(): { videoId: string; code: number; skipAt: number | null } | null {
    const raw = this.getMeta("unplayable");
    return raw ? (JSON.parse(raw) as { videoId: string; code: number; skipAt: number | null }) : null;
  }
  private unplayableView(now: number): Unplayable | null {
    const u = this.getUnplayable();
    if (!u || u.videoId !== this.getPlayback().videoId) return null;
    return { videoId: u.videoId, code: u.code, reason: describePlayerError(u.code), skipInMs: u.skipAt === null ? null : Math.max(0, u.skipAt - now) };
  }
  /** A new load replaces whatever was wrong with the old video. */
  private async clearUnplayable() {
    if (!this.getUnplayable()) return;
    this.ctx.storage.sql.exec("DELETE FROM meta WHERE key = 'unplayable'");
    await this.clearDeadline("skip");
    this.broadcast({ type: "unplayable", unplayable: null });
  }

  /**
   * Members whose player is loading or buffering right now.
   * @state MEM-05 — a hidden tab reports `ready` (see the client), so it is never in this list: hidden members do not block the room.
   */
  private blockingMembers(exclude?: WebSocket): Member[] {
    const out: Member[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      const a = this.attachment(ws);
      if (a && !a.replaced && !a.kicked && (a.ps === "loading" || a.ps === "buffering" || a.ps === "ad")) out.push({ userId: a.userId, name: a.name });
    }
    return out;
  }

  private setPs(ws: WebSocket, ps: NonNullable<Attachment["ps"]>) {
    const a = this.attachment(ws);
    if (a && a.ps !== ps) ws.serializeAttachment({ ...a, ps } satisfies Attachment);
  }

  /**
   * Wait for everyone (section 4.6). Re-evaluated on every player report, setting change and departure.
   * @state PB-07 — playing + someone loading/buffering + setting on: pause with cause 'auto-wait' and say who we wait for.
   * @state PB-08 — an auto-wait pause (and only that: a manual pause is never touched) resumes from the same position once nobody is blocking.
   * @state MEM-02 — a departing member stops blocking: onSocketGone calls this with the closing socket excluded.
   */
  private syncWait(now: number, exclude?: WebSocket) {
    const pb = this.getPlayback();
    // a live stream has no shared position, so there is nothing to wait for (LIVE-03)
    const blockers = this.getSettings().waitForEveryone && pb.kind === "vod" ? this.blockingMembers(exclude) : [];
    let cur = pb;
    let line: string | null = null;
    if (pb.videoId && pb.status === "playing" && blockers.length > 0) {
      cur = { ...pb, status: "paused", posAtRef: expectedPosition(pb, now), refServerTime: now, cause: "auto-wait", setBy: null, seq: pb.seq + 1 };
      line = `Waiting for ${blockers.map((b) => b.name).join(", ")}…`;
    } else if (pb.status === "paused" && pb.cause === "auto-wait" && blockers.length === 0) {
      cur = { ...pb, status: "playing", refServerTime: now, cause: "play", setBy: null, seq: pb.seq + 1 };
    }
    if (cur !== pb) {
      try {
        this.persistPlayback(cur);
      } catch {
        return; // the next report re-evaluates
      }
      this.broadcast({ type: "playback", playback: cur, serverNow: now });
      if (line) this.broadcast({ type: "system", text: line, t: now });
    }
    const names = cur.status === "paused" && cur.cause === "auto-wait" ? blockers.map((b) => b.name) : [];
    if (JSON.stringify(names) !== (this.getMeta("waiting") ?? "[]")) {
      this.putMeta("waiting", JSON.stringify(names));
      this.broadcast({ type: "waiting", names });
    }
  }

  /**
   * @state PB-04 — a load of a different video, with Wait for everyone on and at least one member whose player has
   * reported before, starts paused (auto-wait) and plays from the start position once all of them are ready.
   * Members who never had a player (blocked script) don't block. Re-loading the same video needs no wait: nothing reloads.
   */
  private afterLoad(prev: Playback, loaded: Playback, now: number): Playback {
    if (!this.getSettings().waitForEveryone || prev.videoId === loaded.videoId) return loaded;
    let any = false;
    for (const ws of this.ctx.getWebSockets()) {
      const a = this.attachment(ws);
      if (a && !a.replaced && a.ps !== undefined) {
        this.setPs(ws, "loading");
        any = true;
      }
    }
    return any ? { ...loaded, status: "paused", cause: "auto-wait", refServerTime: now } : loaded;
  }

  private getVideoInfo(): VideoInfo | null {
    const raw = this.getMeta("videoinfo");
    const info = raw ? (JSON.parse(raw) as VideoInfo) : null;
    return info && info.videoId === this.getPlayback().videoId ? info : null;
  }

  /** A new video was loaded: forget what we knew about the old one, then find out whether this one is live. */
  private onLoaded(videoId: string) {
    this.ctx.storage.sql.exec("DELETE FROM meta WHERE key = 'videoinfo'");
    void this.clearDeadline("live-recheck");
    this.broadcast({ type: "videoInfo", info: null });
    this.ctx.waitUntil(this.detectLive(videoId));
  }

  private async detectLive(videoId: string) {
    const details = await detector.fetchDetails(videoId, this.env.YOUTUBE_API_KEY);
    await this.applyDetails(videoId, details);
  }

  /**
   * @state LIVE-01 — until this runs the video is treated as a normal one (kind "vod"), so queueing and sync just work.
   * @state LIVE-02 — no key / quota / network: stay a normal video and flag "couldn't check" (a live stream we already know is live stays live).
   * @state LIVE-03 — live: kind "live" means no position sync; the room only shares the video itself.
   * @state LIVE-05 — upcoming: no sync, scheduled start shown, re-checked every minute until it starts.
   * @state LIVE-06 — a live stream that ended is looked up again; if it is now a recording the room switches to normal sync from 0:00.
   */
  private async applyDetails(videoId: string, d: VideoDetails | null) {
    const pb = this.getPlayback();
    if (pb.videoId !== videoId) return; // the room moved on while we were asking
    const now = Date.now();
    const info: VideoInfo = d
      ? { videoId, check: "ok", kind: d.live === "none" ? "vod" : d.live, startedAt: d.startedAt, scheduledAt: d.scheduledAt }
      : { videoId, check: this.env.YOUTUBE_API_KEY ? "failed" : "no-key", kind: pb.kind === "live" ? "live" : "vod", startedAt: this.getVideoInfo()?.startedAt ?? null, scheduledAt: null };
    let next = pb;
    let line: string | null = null;
    if (d && info.kind !== "vod" && pb.kind !== "live") {
      next = { ...pb, kind: "live", status: "playing", refServerTime: now, cause: "load", setBy: null, seq: pb.seq + 1 };
    } else if (d && info.kind === "vod" && pb.kind === "live") {
      next = { ...pb, kind: "vod", status: "paused", posAtRef: 0, refServerTime: now, cause: "ended", setBy: null, duration: null, seq: pb.seq + 1 };
      line = "The live stream ended. It now plays as a normal video from the start.";
    }
    try {
      this.putMeta("videoinfo", JSON.stringify(info));
      if (next !== pb) this.persistPlayback(next);
    } catch {
      return;
    }
    if (info.kind === "upcoming") await this.setDeadline("live-recheck", now + 60_000);
    else await this.clearDeadline("live-recheck");
    if (next !== pb) this.broadcast({ type: "playback", playback: next, serverNow: now });
    this.broadcast({ type: "videoInfo", info });
    if (line) this.broadcast({ type: "system", text: line, t: now });
  }

  /**
   * Who owns the room right now, and who (if anyone) may claim it.
   * @state PERM-04 — exactly one owner: ownership is a single stored token hash, so only one person's token works.
   * @state PERM-05 — an absent owner stays the owner; only after 10 minutes the longest-present member may claim (no silent transfer).
   */
  private ownerState(now: number, exclude?: WebSocket): OwnerState {
    let longest: { userId: string; since: number } | null = null;
    for (const ws of this.ctx.getWebSockets()) {
      const a = this.attachment(ws);
      if (ws === exclude || !a || a.replaced || a.kicked) continue;
      if (a.isOwner) return { userId: a.userId, claimUserId: null };
      const since = a.since ?? now;
      if (!longest || since < longest.since || (since === longest.since && a.userId < longest.userId)) longest = { userId: a.userId, since };
    }
    const awaySince = Number(this.getMeta("owner_absent_since") ?? now);
    return { userId: null, claimUserId: now - awaySince >= OWNER_ABSENT_MS ? (longest?.userId ?? null) : null };
  }
  private broadcastOwner(exclude?: WebSocket) {
    this.broadcast({ type: "owner", owner: this.ownerState(Date.now(), exclude) }, exclude);
  }
  /** The owner is here (again): the away clock stops and nothing else changes. */
  private async ownerPresent() {
    this.ctx.storage.sql.exec("DELETE FROM meta WHERE key = 'owner_absent_since'");
    await this.clearDeadline("owner-absent");
    this.broadcastOwner();
  }
  /**
   * Hand the room to `toUserId`: a fresh token replaces the stored hash (the old token stops working), every socket's
   * owner flag is recomputed, and only the new owner is sent the token. Returns false if they are not here.
   */
  private async transferOwnership(toUserId: string): Promise<boolean> {
    const targets = this.ctx.getWebSockets().filter((w) => {
      const a = this.attachment(w);
      return !!a && !a.replaced && !a.kicked && a.userId === toUserId;
    });
    if (targets.length === 0) return false;
    const token = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
    try {
      this.putMeta("owner_hash", await sha256Hex(token));
      this.ctx.storage.sql.exec("DELETE FROM meta WHERE key = 'owner_absent_since'");
    } catch {
      return false;
    }
    for (const w of this.ctx.getWebSockets()) {
      const a = this.attachment(w);
      if (a) w.serializeAttachment({ ...a, isOwner: a.userId === toUserId } satisfies Attachment);
    }
    await this.clearDeadline("owner-absent");
    for (const w of targets) send(w, { type: "ownerToken", token });
    this.broadcastOwner();
    return true;
  }

  private getQueue(): QueueItem[] {
    const raw = this.getMeta("queue");
    if (!raw) return [];
    const parsed = QueueItemSchema.array().safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  }
  private putQueue(q: QueueItem[]) {
    this.putMeta("queue", JSON.stringify(q));
  }

  /** @state ROOM-08 — a throwing write means the caller must not broadcast. */
  private persistPlayback(pb: Playback) {
    this.putMeta("playback", JSON.stringify(pb));
  }

  private async setDeadline(kind: string, at: number) {
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO deadlines (kind, at) VALUES (?, ?)", kind, at);
    await this.scheduleAlarm();
  }
  private async clearDeadline(kind: string) {
    this.ctx.storage.sql.exec("DELETE FROM deadlines WHERE kind = ?", kind);
    await this.scheduleAlarm();
  }
  /** True (and removes it) when a deadline row existed. */
  private takeDeadline(kind: string): boolean {
    const had = this.ctx.storage.sql.exec("SELECT 1 FROM deadlines WHERE kind = ?", kind).toArray().length > 0;
    if (had) this.ctx.storage.sql.exec("DELETE FROM deadlines WHERE kind = ?", kind);
    return had;
  }
  private async scheduleAlarm() {
    const row = this.ctx.storage.sql.exec<{ at: number }>("SELECT MIN(at) AS at FROM deadlines").toArray()[0];
    if (row?.at) await this.ctx.storage.setAlarm(row.at);
    else await this.ctx.storage.deleteAlarm();
  }

  /**
   * RPC, called only by POST /api/rooms.
   * @state ROOM-02 — everything is persisted before the caller can return 201.
   */
  async init(roomName: string, ownerHash: string, passcode?: string): Promise<boolean> {
    if (this.isCreated()) return false; // never overwrite an existing room
    const pw = passcode ? await this.hashNewPasscode(passcode) : null;
    this.ctx.storage.transactionSync(() => {
      this.putMeta("room_name", roomName);
      this.putMeta("owner_hash", ownerHash);
      this.putMeta("created_at", String(Date.now()));
      if (pw) {
        this.putMeta("pass_salt", pw.salt);
        this.putMeta("pass_hash", pw.hash);
      }
      this.persistPlayback(initialPlayback(Date.now()));
    });
    await this.setDeadline("expire", Date.now() + EXPIRY_MS); // empty rooms expire too
    // the owner is "away" until they first connect: a room whose creator never shows up can still be claimed
    this.putMeta("owner_absent_since", String(Date.now()));
    await this.setDeadline("owner-absent", Date.now() + OWNER_ABSENT_MS);
    return true;
  }

  /** sha256 of salt:passcode as the spec says (section 7); the throttle in authorize() is what limits guessing. */
  private async hashNewPasscode(passcode: string): Promise<{ salt: string; hash: string }> {
    const salt = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
    return { salt, hash: await sha256Hex(`${salt}:${passcode}`) };
  }

  private roomFlags(): RoomFlags {
    return { locked: this.getMeta("locked") === "1", passcode: this.getMeta("pass_hash") !== null };
  }
  private getAllow(): string[] {
    const raw = this.getMeta("allow");
    return raw ? (JSON.parse(raw) as string[]) : [];
  }
  private currentClientIds(): string[] {
    const out: string[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      const a = this.attachment(ws);
      if (a && !a.replaced && !a.kicked) out.push(a.clientId);
    }
    return out;
  }

  /**
   * Who may join (null = welcome). Owners always may. A browser that was grandfathered when the room was locked or the
   * passcode changed may come back without the passcode. Being connected is not enough: a refused join must never
   * be able to replace a real member's connection.
   * @state ROOM-06 — locked: new joins are refused with reason "locked"; existing members are unaffected.
   * @state CONN-09 — wrong/missing passcode: refused with a typed reason and nothing else; 10 wrong tries a minute throttle the room.
   * @state PERM-07 — members present at the change keep their right to rejoin; everyone else needs the new passcode.
   */
  private async authorize(clientId: string, passcode: string | undefined, isOwner: boolean, now: number): Promise<UnauthorizedReason | null> {
    if (isOwner) return null;
    if (this.getAllow().includes(clientId)) return null;
    if (this.getMeta("locked") === "1") return "locked";
    const hash = this.getMeta("pass_hash");
    if (!hash) return null;
    const f = JSON.parse(this.getMeta("pass_fail") ?? '{"count":0,"since":0}') as { count: number; since: number };
    if (f.count >= 10 && now - f.since < 60_000) return "throttled";
    if (!passcode) return "passcode-required";
    const given = await sha256Hex(`${this.getMeta("pass_salt")}:${passcode}`);
    if (timingSafeEqualHex(given, hash)) {
      if (f.count) this.putMeta("pass_fail", JSON.stringify({ count: 0, since: now }));
      return null;
    }
    const fresh = now - f.since >= 60_000;
    this.putMeta("pass_fail", JSON.stringify({ count: (fresh ? 0 : f.count) + 1, since: fresh ? now : f.since }));
    return "wrong-passcode";
  }

  /** RPC for the join gate. Returns null when the room does not exist. */
  async preview(): Promise<Preview | null> {
    if (!this.isCreated()) return null;
    return {
      roomName: this.getMeta("room_name") ?? "",
      passcodeRequired: this.getMeta("pass_hash") !== null,
      locked: this.getMeta("locked") === "1",
      // nothing about who is here leaks to someone who has not got in (CONN-09)
      members: this.getMeta("pass_hash") !== null || this.getMeta("locked") === "1" ? [] : this.members().map((m) => m.name),
    };
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected WebSocket", { status: 426 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];

    if (!this.isCreated()) {
      // @state ROOM-01 — an unknown id must never create a room. Accept only to
      // deliver a typed close reason; this socket is not hibernatable and is
      // closed immediately.
      server.accept();
      server.close(CLOSE.roomGone, "room-gone");
      return new Response(null, { status: 101, webSocket: client });
    }

    // Hibernation API: NOT server.accept() + addEventListener.
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  private attachment(ws: WebSocket): Attachment | null {
    return (ws.deserializeAttachment() as Attachment | null) ?? null;
  }

  /** @state ROOM-05 — rebuilt from live sockets + attachments, never from fields. */
  private members(exclude?: WebSocket): Member[] {
    const out: Member[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      const a = this.attachment(ws);
      if (a && !a.replaced && !a.kicked) out.push({ userId: a.userId, name: a.name });
    }
    return out;
  }

  private broadcast(msg: ServerMsg, exclude?: WebSocket) {
    const data = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      const a = this.attachment(ws);
      if (ws === exclude || !a || a.replaced || a.kicked) continue;
      try {
        ws.send(data);
      } catch {
        /* a socket that is closing must not stop everyone else hearing the message */
      }
    }
  }

  /** QUEUE-01..03, 07, 08, 11. Everyone may edit the queue until Phase 4 adds the permission setting (PERM). */
  private handleQueue(ws: WebSocket, att: Attachment, msg: Extract<ClientMsgType, { type: `queue.${string}` }>) {
    const q = this.getQueue();
    const by = { userId: att.userId, name: att.name };
    if (msg.type === "queue.vote") {
      // voting is for everyone in the room, whoever may control playback
      if (this.getSettings().queueMode !== "vote") return;
      const voted = setVote(q, msg.itemId, att.userId, msg.on);
      if (voted === q) return;
      try {
        this.putQueue(voted);
      } catch {
        send(ws, { type: "error", code: "storage-failed", message: "Couldn’t save that. Try again.", retryable: true });
        return;
      }
      this.broadcast({ type: "queue", queue: voted });
      return;
    }
    if (!this.allowed(ws, att, msg.type === "queue.add" ? "queue.add" : "queue.edit")) return;
    let next: QueueItem[];
    if (msg.type === "queue.add") {
      const res = addItem(q, { id: msg.id, videoId: msg.videoId, title: msg.videoId, addedBy: by, startAt: msg.startAt, votes: [] });
      if (!res.ok) {
        send(ws, { type: "error", code: "rejected", message: res.reason });
        return;
      }
      next = res.queue;
      if (res.duplicate) send(ws, { type: "notice", text: "Already in the queue — added again" });
      this.ctx.waitUntil(this.fillTitle(msg.id, msg.videoId));
    } else if (msg.type === "queue.remove") {
      // @state QUEUE-08 — removing never touches what is playing now; only the upcoming list changes.
      next = removeItem(q, msg.itemId);
    } else if (msg.type === "queue.move") {
      next = moveItem(q, msg.itemId, msg.beforeId);
    } else {
      const taken = takeItem(q, msg.itemId);
      if (!taken) return; // already played or removed by someone else
      const now = Date.now();
      const before = this.getPlayback();
      const res = reducePlayback(before, { name: "load", videoId: taken.item.videoId, startAt: taken.item.startAt }, { now, by });
      if (!res.ok) return;
      res.playback = this.afterLoad(before, res.playback, now);
      try {
        this.putQueue(taken.rest);
        this.persistPlayback(res.playback);
      } catch {
        send(ws, { type: "error", code: "storage-failed", message: "Couldn’t do that. Try again.", retryable: true });
        return;
      }
      void this.clearUnplayable();
      this.onLoaded(taken.item.videoId);
      this.broadcast({ type: "queue", queue: taken.rest });
      this.broadcast({ type: "playback", playback: res.playback, serverNow: Date.now() });
      this.broadcast({ type: "system", text: `${att.name} played ${taken.item.title}`, t: Date.now() });
      this.syncWait(Date.now());
      return;
    }
    if (next === q) return;
    try {
      this.putQueue(next);
    } catch {
      send(ws, { type: "error", code: "storage-failed", message: "Couldn’t save that. Try again.", retryable: true });
      return;
    }
    this.broadcast({ type: "queue", queue: next });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    if (typeof raw !== "string" || raw.length > MAX_FRAME_CHARS) {
      send(ws, { type: "error", code: "too-big", message: "Message too large" });
      ws.close(CLOSE.tooBig, "too-big");
      return;
    }
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      send(ws, { type: "error", code: "bad-message", message: "Invalid JSON" });
      return;
    }
    const parsed = ClientMsg.safeParse(json);
    if (!parsed.success) {
      send(ws, { type: "error", code: "bad-message", message: "Invalid message" });
      return;
    }
    const msg = parsed.data;

    if (msg.type === "ping") {
      // Clock sync (spec 4.3): answered even before hello.
      send(ws, { type: "pong", t0: msg.t0, serverTime: Date.now() });
      return;
    }

    const att = this.attachment(ws);
    if (att?.roomClosed) return; // closed a moment ago: ignore whatever was still on the wire

    if (msg.type === "hello") {
      // @state CONN-12 — protocol version gate; no partial operation.
      if (msg.v !== PROTOCOL_VERSION) {
        send(ws, { type: "error", code: "version-mismatch", message: "Update available — reload" });
        ws.close(CLOSE.versionMismatch, "version-mismatch");
        return;
      }
      // Stable identity per browser profile: a refresh or reconnect is the same member (their old messages stay 'mine').
      // Hashed so other members never learn the clientId (it would let them replace this person's connection).
      const userId = (await sha256Hex(`uid:${msg.clientId}`)).slice(0, 24);
      const ownerHash0 = this.getMeta("owner_hash");
      const isOwner0 = !!msg.ownerToken && !!ownerHash0 && (await sha256Hex(msg.ownerToken)) === ownerHash0;
      const denied = await this.authorize(msg.clientId, msg.passcode, isOwner0, Date.now());
      if (denied) {
        // CONN-09: the only thing that leaves the room is the reason; the member this might have replaced is untouched
        send(ws, { type: "error", code: "rejected", message: denied });
        ws.close(CLOSE.unauthorized, denied);
        return;
      }
      let replacedSomeone = false;
      let prevSince: number | undefined;
      // @state CONN-13 — one presence per clientId: the newest socket replaces older ones.
      for (const other of this.ctx.getWebSockets()) {
        if (other === ws) continue;
        const oa = this.attachment(other);
        if (oa && !oa.replaced && oa.clientId === msg.clientId) {
          replacedSomeone = true;
          prevSince = oa.since;
          other.serializeAttachment({ ...oa, replaced: true } satisfies Attachment);
          other.close(CLOSE.replaced, "replaced");
        }
      }
      const isOwner = isOwner0;
      ws.serializeAttachment({ userId, name: msg.name, clientId: msg.clientId, isOwner, since: prevSince ?? Date.now() } satisfies Attachment);
      // @state ROOM-03 — someone is here: cancel the idle-expiry deadline.
      await this.clearDeadline("expire");
      await this.clearDeadline("idle-freeze");
      const returning = this.takeDeadline(`left:${userId}`);
      const history = this.chat.latest();
      send(ws, {
        type: "welcome",
        v: PROTOCOL_VERSION,
        userId,
        roomName: this.getMeta("room_name") ?? "",
        members: this.members(),
        playback: this.getPlayback(),
        queue: this.getQueue(),
        settings: this.getSettings(),
        unplayable: this.unplayableView(Date.now()),
        videoInfo: this.getVideoInfo(),
        room: this.roomFlags(),
        owner: this.ownerState(Date.now()),
        waiting: JSON.parse(this.getMeta("waiting") ?? "[]") as string[],
        isOwner: !!isOwner,
        serverNow: Date.now(),
        chat: history.messages,
        hasMoreChat: history.hasMore,
      });
      this.broadcast({ type: "members", members: this.members() }, ws);
      if (isOwner) await this.ownerPresent();
      if (!replacedSomeone && !returning) {
        // @state MEM-01 — appears once in the list; system line broadcast.
        this.broadcast({ type: "system", text: `${msg.name} joined`, t: Date.now() }, ws);
      }
      return;
    }

    if (!att || att.replaced) {
      send(ws, { type: "error", code: "no-hello", message: "Send hello first" });
      return;
    }

    if (msg.type === "rename") {
      // @state MEM-03 — validated by NameSchema (1–32 chars, trimmed); old chat rows keep the name they were sent with.
      if (msg.name === att.name) return;
      ws.serializeAttachment({ ...att, name: msg.name } satisfies Attachment);
      this.broadcast({ type: "members", members: this.members() });
      this.broadcast({ type: "system", text: `${att.name} is now ${msg.name}`, t: Date.now() });
      return;
    }

    if (msg.type === "player") {
      {
        const cur = this.getPlayback();
        if (msg.videoId === undefined || msg.videoId === cur.videoId) {
          const ps = msg.state === "loading" || msg.state === "buffering" || msg.state === "playing" ? msg.state : msg.state === "ad-suspected" ? "ad" : msg.state === "ready" || msg.state === "error" ? "ready" : null;
          if (ps) {
            this.setPs(ws, ps);
            this.syncWait(Date.now());
          }
        }
      }
      const pb = this.getPlayback();
      // Duration is only trusted for the video that is currently loaded (PB-03 clamp).
      if (msg.state === "ready" && msg.duration && msg.videoId === pb.videoId && pb.duration !== msg.duration) {
        try {
          this.persistPlayback({ ...pb, duration: msg.duration });
        } catch {
          /* non-fatal: the clamp simply stays disabled */
        }
      }
      if (msg.state === "error" && msg.videoId === pb.videoId && msg.code !== undefined) {
        // @state QUEUE-09 — the current video cannot play: the room pauses, everyone sees the card, and with something queued
        // the room moves on after 5 s unless someone presses Stay. Later reports for the same video change nothing (report once).
        if (this.getUnplayable()?.videoId === pb.videoId) return;
        const now = Date.now();
        const skipAt = this.getSettings().autoAdvance && this.getQueue().length > 0 ? now + AUTO_SKIP_MS : null;
        const frozen = freezePlayback(pb, now);
        try {
          this.persistPlayback(frozen);
          this.putMeta("unplayable", JSON.stringify({ videoId: pb.videoId, code: msg.code, skipAt }));
        } catch {
          return;
        }
        if (skipAt !== null) void this.setDeadline("skip", skipAt);
        if (frozen !== pb) this.broadcast({ type: "playback", playback: frozen, serverNow: now });
        this.broadcast({ type: "unplayable", unplayable: this.unplayableView(now) });
        this.broadcast({ type: "system", text: `Can’t play this video: ${describePlayerError(msg.code)}`, t: now });
        return;
      }
      if (msg.state === "ended" && msg.videoId === pb.videoId && pb.kind === "live") {
        // LIVE-06: a live stream ending is not the end of a video; find out what it became
        this.ctx.waitUntil(this.detectLive(pb.videoId));
        return;
      }
      if (msg.state === "ended" && msg.videoId === pb.videoId) {
        const now = Date.now();
        const next = endPlayback(pb, now);
        if (next) {
          // @state PB-06 — auto-advance: the next queued video loads and starts; with an empty queue the room stays on the end.
          const upcoming = this.getSettings().autoAdvance ? takeNext(this.getQueue(), this.getSettings().queueMode) : null;
          const loaded = upcoming
            ? reducePlayback(next, { name: "load", videoId: upcoming.item.videoId, startAt: upcoming.item.startAt }, { now, by: { userId: "queue", name: "Queue" } })
            : null;
          if (loaded?.ok) loaded.playback = this.afterLoad(next, loaded.playback, now);
          try {
            if (upcoming && loaded?.ok) {
              this.putQueue(upcoming.rest);
              this.persistPlayback(loaded.playback);
            } else {
              this.persistPlayback(next);
            }
          } catch {
            return; // another member's report (or the next one) will retry
          }
          if (upcoming && loaded?.ok) {
            this.broadcast({ type: "queue", queue: upcoming.rest });
            this.broadcast({ type: "playback", playback: loaded.playback, serverNow: Date.now() });
            this.onLoaded(upcoming.item.videoId);
            this.broadcast({ type: "system", text: `Up next: ${upcoming.item.title}`, t: Date.now() });
            this.syncWait(Date.now());
          } else {
            this.broadcast({ type: "playback", playback: next, serverNow: Date.now() });
            this.broadcast({ type: "system", text: "The video ended", t: Date.now() });
          }
        }
      }
      return;
    }

    if (msg.type === "stay") {
      const u = this.getUnplayable();
      if (!u || u.skipAt === null) return;
      try {
        this.putMeta("unplayable", JSON.stringify({ ...u, skipAt: null }));
      } catch {
        return;
      }
      void this.clearDeadline("skip");
      this.broadcast({ type: "unplayable", unplayable: this.unplayableView(Date.now()) });
      this.broadcast({ type: "system", text: `${att.name} chose to stay on this video`, t: Date.now() });
      return;
    }

    if (msg.type === "room.setPasscode") {
      if (!this.allowed(ws, att, "settings")) return;
      try {
        if (msg.passcode === null) {
          this.ctx.storage.sql.exec("DELETE FROM meta WHERE key IN ('pass_salt', 'pass_hash', 'pass_fail')");
        } else {
          const pw = await this.hashNewPasscode(msg.passcode);
          this.putMeta("pass_salt", pw.salt);
          this.putMeta("pass_hash", pw.hash);
          this.ctx.storage.sql.exec("DELETE FROM meta WHERE key = 'pass_fail'");
        }
        // PERM-07: whoever is here right now may still rejoin after a drop; everyone else needs the new passcode
        this.putMeta("allow", JSON.stringify(this.currentClientIds()));
      } catch {
        send(ws, { type: "error", code: "storage-failed", message: "Couldn’t save that. Try again.", retryable: true });
        return;
      }
      this.broadcast({ type: "roomFlags", room: this.roomFlags() });
      this.broadcast({ type: "system", text: msg.passcode === null ? `${att.name} removed the room passcode` : `${att.name} changed the room passcode`, t: Date.now() });
      return;
    }

    if (msg.type === "room.lock") {
      if (!this.allowed(ws, att, "settings")) return;
      try {
        if (msg.locked) {
          this.putMeta("locked", "1");
          this.putMeta("allow", JSON.stringify([...new Set([...this.getAllow(), ...this.currentClientIds()])]));
        } else {
          this.ctx.storage.sql.exec("DELETE FROM meta WHERE key = 'locked'");
        }
      } catch {
        send(ws, { type: "error", code: "storage-failed", message: "Couldn’t save that. Try again.", retryable: true });
        return;
      }
      this.broadcast({ type: "roomFlags", room: this.roomFlags() });
      this.broadcast({ type: "system", text: msg.locked ? `${att.name} locked the room` : `${att.name} unlocked the room`, t: Date.now() });
      return;
    }

    if (msg.type === "owner.transfer") {
      // @state PERM-04 — only the owner hands the room over, and afterwards there is still exactly one owner.
      if (!this.allowed(ws, att, "moderate")) return;
      if (msg.userId === att.userId) return;
      const target = this.members().find((m) => m.userId === msg.userId);
      if (!target || !(await this.transferOwnership(msg.userId))) {
        send(ws, { type: "error", code: "rejected", message: "That person isn’t in the room." });
        return;
      }
      this.broadcast({ type: "system", text: `${att.name} made ${target.name} the owner`, t: Date.now() });
      return;
    }

    if (msg.type === "owner.claim") {
      // @state PERM-06 — without the token, ownership comes back only through this claim (owner away 10 minutes, longest-present member).
      if (this.ownerState(Date.now()).claimUserId !== att.userId || !(await this.transferOwnership(att.userId))) {
        send(ws, { type: "error", code: "rejected", message: "You can’t claim ownership right now." });
        return;
      }
      this.broadcast({ type: "system", text: `${att.name} claimed ownership`, t: Date.now() });
      return;
    }

    if (msg.type === "room.close") {
      // @state ROOM-10 — the owner closes the room: every socket gets the closed code, and all stored data (chat, queue, playback, deadlines, alarm) is erased.
      if (!this.allowed(ws, att, "close")) return;
      await this.closeRoom();
      return;
    }

    if (msg.type === "kick") {
      // @state CONN-10 — the owner removes a member: their socket is closed with reason "kicked" and their client must not reconnect.
      if (!this.allowed(ws, att, "moderate")) return;
      if (msg.userId === att.userId) return;
      let kickedName: string | null = null;
      for (const other of this.ctx.getWebSockets()) {
        const oa = this.attachment(other);
        if (!oa || oa.replaced || oa.kicked || oa.userId !== msg.userId) continue;
        kickedName = oa.name;
        other.serializeAttachment({ ...oa, kicked: true } satisfies Attachment);
        try {
          this.putMeta("allow", JSON.stringify(this.getAllow().filter((id) => id !== oa.clientId)));
        } catch {
          /* the close below still removes them */
        }
        other.close(CLOSE.kicked, "kicked");
      }
      if (kickedName === null) return;
      this.broadcast({ type: "members", members: this.members() });
      this.broadcast({ type: "system", text: `${kickedName} was removed by ${att.name}`, t: Date.now() });
      this.syncWait(Date.now());
      return;
    }

    if (msg.type === "settings.update") {
      // Only the owner changes settings (action "settings"); the change is persisted, then broadcast to everyone.
      if (!this.allowed(ws, att, "settings")) return;
      const next = SettingsSchema.parse({ ...this.getSettings(), ...msg.settings });
      try {
        this.putMeta("settings", JSON.stringify(next));
      } catch {
        send(ws, { type: "error", code: "storage-failed", message: "Couldn’t save that. Try again.", retryable: true });
        return;
      }
      this.broadcast({ type: "settings", settings: next });
      this.syncWait(Date.now());
      return;
    }

    if (msg.type === "queue.add" || msg.type === "queue.vote" || msg.type === "queue.remove" || msg.type === "queue.move" || msg.type === "queue.playNow") {
      this.handleQueue(ws, att, msg);
      return;
    }

    if (msg.type === "cmd") {
      // @state PB-10 — commands are applied one at a time in arrival order and there is deliberately no
      // baseSeq staleness rejection (decided OPEN-01): the later arrival wins and each applied change gets its own seq.
      if (!this.allowed(ws, att, "playback")) return;
      const pb = this.getPlayback();
      const waiting = pb.status === "paused" && pb.cause === "auto-wait";
      if (waiting && msg.cmd.name === "pause") {
        // a manual pause while waiting becomes a real pause: nothing will resume it by itself (PB-08)
        const manual: Playback = { ...pb, cause: "pause", setBy: { userId: att.userId, name: att.name }, seq: pb.seq + 1 };
        try {
          this.persistPlayback(manual);
        } catch {
          send(ws, { type: "error", code: "storage-failed", message: "Couldn’t save that. Try again.", retryable: true });
          return;
        }
        this.broadcast({ type: "playback", playback: manual, serverNow: Date.now() });
        this.broadcast({ type: "system", text: `${att.name} paused at ${formatTime(manual.posAtRef)}`, t: Date.now() });
        this.syncWait(Date.now());
        return;
      }
      const res = reducePlayback(pb, msg.cmd, { now: Date.now(), by: { userId: att.userId, name: att.name } });
      if (res.ok && res.changed && msg.cmd.name === "load") res.playback = this.afterLoad(pb, res.playback, Date.now());
      if (res.ok && res.changed && waiting && msg.cmd.name === "play") {
        // @state SYNC-10 — "Play anyway": playing during an auto-wait skips the wait for everyone who was blocking (decided OPEN-03).
        // @state PB-11 — a play during the load wait ends it like force-play; pause/seek just move the target the room starts from.
        for (const ws2 of this.ctx.getWebSockets()) if (this.blockingMembers().some((b) => b.userId === this.attachment(ws2)?.userId)) this.setPs(ws2, "ready");
        res.system = `${att.name} skipped the wait`;
      }
      if (!res.ok) {
        send(ws, { type: "error", code: "rejected", message: res.reason });
        return;
      }
      if (!res.changed) return; // duplicate command: nothing to broadcast (prevents ping-pong)
      try {
        this.persistPlayback(res.playback); // write first ...
      } catch {
        // @state ROOM-08 — mutation not broadcast, state unchanged, sender can retry.
        send(ws, { type: "error", code: "storage-failed", message: "Couldn’t save that. Try again.", retryable: true });
        return;
      }
      if (msg.cmd.name === "load") {
        void this.clearUnplayable();
        if (res.playback.videoId !== pb.videoId) this.onLoaded(res.playback.videoId!);
      }
      // ... then broadcast (ROOM-03).
      this.broadcast({ type: "playback", playback: res.playback, serverNow: Date.now() });
      if (res.system) this.broadcast({ type: "system", text: res.system, t: Date.now() });
      this.syncWait(Date.now());
      return;
    }

    try {
      this.handleChat(ws, att, msg);
    } catch {
      // @state CHAT-06 — a storage exception never breaks the socket; the sender can retry.
      if (msg.type === "chat.send") {
        send(ws, { type: "chat.rejected", id: msg.id, code: "storage-failed", message: "Couldn’t save that message. Retry.", retryable: true });
      } else {
        send(ws, { type: "error", code: "storage-failed", message: "Couldn’t do that. Try again.", retryable: true });
      }
    }
  }

  private handleChat(
    ws: WebSocket,
    att: Attachment,
    msg: Extract<ClientMsgType, { type: `chat.${string}` | "typing" }>,
  ) {
    const by = { userId: att.userId, name: att.name };
    const reject = (id: string, code: ChatRejectCode, message: string, retryable: boolean) =>
      send(ws, { type: "chat.rejected", id, code, message, retryable });

    switch (msg.type) {
      case "chat.send": {
        const now = Date.now();
        const existing = this.chat.get(msg.id);
        if (existing) {
          // CHAT-04/05: a resend after reconnect gets the stored copy back; nothing is stored or broadcast twice.
          send(ws, { type: "chat.msg", message: existing });
          return;
        }
        // @state CHAT-06 — rate limit (per connection), length and storage failures all name the message id.
        const sent = checkRate(att.sent ?? [], now);
        if (!sent) {
          reject(msg.id, "rate-limited", "You’re sending messages too fast. Wait a moment and retry.", true);
          return;
        }
        const res = this.chat.add(by, msg.id, msg.text, msg.replyTo, now);
        if (!res.ok) {
          reject(msg.id, res.code, res.message, res.retryable);
          return;
        }
        ws.serializeAttachment({ ...att, sent } satisfies Attachment);
        this.broadcast({ type: "chat.msg", message: res.message });
        return;
      }
      case "chat.react": {
        const reactions = this.chat.react(msg.messageId, msg.emoji, att.userId, msg.on);
        if (!reactions) return reject(msg.messageId, "not-found", "That message no longer exists.", false);
        this.broadcast({ type: "chat.reactions", messageId: msg.messageId, reactions });
        return;
      }
      case "chat.delete": {
        const r = this.chat.remove(msg.messageId, att.userId, !!att.isOwner);
        if (r === "forbidden") return reject(msg.messageId, "forbidden", "You can only delete your own messages.", false);
        if (r === "not-found") return reject(msg.messageId, "not-found", "That message no longer exists.", false);
        this.broadcast({ type: "chat.deleted", messageId: msg.messageId });
        return;
      }
      case "chat.history": {
        const page = this.chat.page(msg.beforeSeq, CHAT_PAGE);
        send(ws, { type: "chat.older", messages: page.messages, hasMore: page.hasMore });
        return;
      }
      case "typing": {
        // @state CHAT-11 — throttled to 1 per 3 s per connection; relayed only, never persisted.
        const now = Date.now();
        if (att.lastTypingAt && now - att.lastTypingAt < TYPING_THROTTLE_MS) return;
        ws.serializeAttachment({ ...att, lastTypingAt: now } satisfies Attachment);
        this.broadcast({ type: "typing", userId: att.userId, name: att.name }, ws);
        return;
      }
    }
  }

  /** @state ROOM-10 — erase everything, then tell every connected socket. Nothing is written after the wipe. */
  private async closeRoom() {
    const sockets = this.ctx.getWebSockets();
    for (const s of sockets) {
      const a = this.attachment(s);
      if (a) s.serializeAttachment({ ...a, roomClosed: true } satisfies Attachment);
    }
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.ensureSchema(); // this instance outlives the wipe: empty tables, so the next request sees ROOM-01
    for (const s of sockets) {
      try {
        s.close(CLOSE.closed, "closed");
      } catch {
        /* already gone */
      }
    }
  }

  private async onSocketGone(ws: WebSocket) {
    const att = this.attachment(ws);
    if (att?.roomClosed) return; // the room no longer exists: no broadcast, no deadline
    if (att?.replaced) return; // a newer socket for the same client already took over
    if (att?.kicked) {
      // removed on purpose: no "left" line, just the shorter list
      this.broadcast({ type: "members", members: this.members(ws) }, ws);
      this.syncWait(Date.now(), ws);
      return;
    }
    this.broadcast({ type: "members", members: this.members(ws) }, ws);
    this.syncWait(Date.now(), ws);
    if (att?.isOwner && !this.ownerState(Date.now(), ws).userId) {
      // PERM-05: the owner is away: start the 10-minute clock (it keeps running across reconnects of other people)
      if (this.getMeta("owner_absent_since") === null) this.putMeta("owner_absent_since", String(Date.now()));
      await this.setDeadline("owner-absent", Number(this.getMeta("owner_absent_since")) + OWNER_ABSENT_MS);
    }
    this.broadcastOwner(ws);
    if (att) {
      // @state MEM-02 — the "left" line waits out the grace window, so a refresh says nothing.
      this.putMeta(`leftname:${att.userId}`, att.name);
      await this.setDeadline(`left:${att.userId}`, Date.now() + GRACE_MS);
    }
    if (this.members(ws).length === 0) {
      // @state ROOM-04 — idle: after the grace window freeze at the computed position (so a later joiner
      // doesn't "resume" into the far future) and run the 1-day expiry clock.
      await this.setDeadline("idle-freeze", Date.now() + GRACE_MS);
      await this.setDeadline("expire", Date.now() + EXPIRY_MS);
    }
  }

  async webSocketClose(ws: WebSocket, code: number) {
    // Reply to complete the closing handshake (doc: skip reserved codes).
    if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) {
      ws.close(code);
    } else {
      ws.close();
    }
    await this.onSocketGone(ws);
  }

  async webSocketError(ws: WebSocket) {
    ws.close();
    await this.onSocketGone(ws);
  }

  async alarm() {
    const now = Date.now();
    const due = this.ctx.storage.sql
      .exec<{ kind: string }>("SELECT kind FROM deadlines WHERE at <= ?", now)
      .toArray()
      .map((r) => r.kind);
    for (const kind of due) {
      if (kind.startsWith("left:")) {
        const userId = kind.slice(5);
        const name = this.getMeta(`leftname:${userId}`) ?? "Someone";
        this.ctx.storage.sql.exec("DELETE FROM deadlines WHERE kind = ?", kind);
        this.ctx.storage.sql.exec("DELETE FROM meta WHERE key = ?", `leftname:${userId}`);
        const stillHere = this.members().some((m) => m.userId === userId);
        if (!stillHere) this.broadcast({ type: "system", text: `${name} left`, t: now });
      }
      if (kind === "owner-absent") {
        this.ctx.storage.sql.exec("DELETE FROM deadlines WHERE kind = 'owner-absent'");
        this.broadcastOwner(); // now someone may be able to claim
      }
      if (kind === "live-recheck") {
        this.ctx.storage.sql.exec("DELETE FROM deadlines WHERE kind = 'live-recheck'");
        const vid = this.getPlayback().videoId;
        if (vid) await this.detectLive(vid);
      }
      if (kind === "skip") {
        // @state QUEUE-09 — nobody pressed Stay: move to the next queued video.
        this.ctx.storage.sql.exec("DELETE FROM deadlines WHERE kind = 'skip'");
        const u = this.getUnplayable();
        const pb = this.getPlayback();
        const upcoming = takeNext(this.getQueue(), this.getSettings().queueMode);
        if (u && u.videoId === pb.videoId && u.skipAt !== null && upcoming) {
          const res = reducePlayback(pb, { name: "load", videoId: upcoming.item.videoId, startAt: upcoming.item.startAt }, { now, by: { userId: "queue", name: "Queue" } });
          if (res.ok) {
            res.playback = this.afterLoad(pb, res.playback, now);
            try {
              this.putQueue(upcoming.rest);
              this.persistPlayback(res.playback);
              this.ctx.storage.sql.exec("DELETE FROM meta WHERE key = 'unplayable'");
            } catch {
              continue;
            }
            this.broadcast({ type: "unplayable", unplayable: null });
            this.broadcast({ type: "queue", queue: upcoming.rest });
            this.broadcast({ type: "playback", playback: res.playback, serverNow: now });
            this.onLoaded(upcoming.item.videoId);
            this.broadcast({ type: "system", text: `Skipped to: ${upcoming.item.title}`, t: now });
            this.syncWait(now);
          }
        }
      }
      if (kind === "idle-freeze") {
        this.ctx.storage.sql.exec("DELETE FROM deadlines WHERE kind = 'idle-freeze'");
        if (this.members().length === 0) {
          try {
            this.persistPlayback(freezePlayback(this.getPlayback(), now));
          } catch {
            /* storage hiccup: the next join still gets a valid (if stale) snapshot */
          }
        }
      }
    }
    if (due.includes("expire")) {
      if (this.members().length === 0) {
        // @state ROOM-07 — idle > 1 day: delete everything, including alarms.
        await this.ctx.storage.deleteAlarm();
        await this.ctx.storage.deleteAll();
        // This instance can outlive the wipe: give it empty tables so the next request sees ROOM-01, not a crash.
        this.ensureSchema();
        return;
      }
      this.ctx.storage.sql.exec("DELETE FROM deadlines WHERE kind = 'expire'");
    }
    await this.scheduleAlarm();
  }
}
