import {
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_PING,
  HEARTBEAT_PONG,
  ServerMsg,
  type ClientMsg,
} from "../../shared/protocol";
import {
  HANDSHAKE_TIMEOUT_MS,
  backoffMs,
  canSendCommands,
  connReducer,
  initialConn,
  type ConnEvent,
  type ConnState,
} from "./connection";

/** The subset of WebSocket the connector needs (so tests can fake it). */
export interface SocketLike {
  send(data: string): void;
  close(code?: number): void;
  onopen: (() => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: ((e: { code: number; reason?: string }) => void) | null;
}

export interface ConnectorDeps {
  openSocket(): SocketLike;
  /** Message sent right after the socket opens (the hello). */
  hello(): ClientMsg;
  isOnline(): boolean;
  now(): number;
  random(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(h: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(h: unknown): void;
  onState(state: ConnState, prev: ConnState): void;
  onMessage(msg: ServerMsg): void;
  /** ROOM-09: true when the platform says its daily limit is hit (an HTTP probe, since a failed upgrade shows no reason). */
  probeQuota?(): Promise<boolean>;
}

/**
 * Owns the single socket of a tab. Hand-written (instead of partysocket) so playback
 * commands are NEVER buffered or replayed across a reconnect (CONN-07, assumption 10).
 */
export class Connector {
  state: ConnState = initialConn;
  private sock: SocketLike | null = null;
  private retryTimer: unknown = null;
  private handshakeTimer: unknown = null;
  private heartbeat: unknown = null;
  private lastSeen = 0;

  constructor(private d: ConnectorDeps) {}

  private dispatch(ev: ConnEvent) {
    const prev = this.state;
    this.state = connReducer(prev, ev);
    if (this.state !== prev) this.d.onState(this.state, prev);
  }

  /** Join click (or "Use here"). */
  start() {
    this.dispatch({ t: "join" });
    if (this.state.s === "connecting") this.open();
  }

  stop() {
    this.teardown(true);
  }

  /** Commands are only sent when connected and are dropped (not queued) otherwise. */
  send(msg: ClientMsg): boolean {
    if (!this.sock || !canSendCommands(this.state)) return false;
    this.sock.send(JSON.stringify(msg));
    return true;
  }

  /** Raw send used for the clock-sync pings (allowed during the handshake too). */
  sendRaw(msg: ClientMsg): boolean {
    if (!this.sock) return false;
    this.sock.send(JSON.stringify(msg));
    return true;
  }

  handleOffline() {
    this.teardown(true);
    this.dispatch({ t: "offline" });
  }

  handleOnline() {
    this.dispatch({ t: "online" });
    if (this.state.s === "connecting") this.open();
  }

  private open() {
    if (this.sock) return; // @state CONN-04 — at most one live socket per tab
    const sock = this.d.openSocket();
    this.sock = sock;
    sock.onopen = () => {
      this.dispatch({ t: "open" });
      this.lastSeen = this.d.now();
      sock.send(JSON.stringify(this.d.hello()));
      this.handshakeTimer = this.d.setTimeout(() => {
        this.dispatch({ t: "handshake-timeout" });
        this.dropSocketAndMaybeRetry();
      }, HANDSHAKE_TIMEOUT_MS);
    };
    sock.onmessage = (e) => {
      this.lastSeen = this.d.now();
      if (e.data === HEARTBEAT_PONG || typeof e.data !== "string") return;
      let parsed;
      try {
        parsed = ServerMsg.safeParse(JSON.parse(e.data));
      } catch {
        return;
      }
      if (!parsed.success) return;
      const msg = parsed.data;
      if (msg.type === "welcome") {
        this.clearHandshake();
        this.dispatch({ t: "welcome", userId: msg.userId, roomName: msg.roomName, members: msg.members });
        this.startHeartbeat();
      } else if (msg.type === "members") {
        this.dispatch({ t: "members", members: msg.members });
      }
      this.d.onMessage(msg);
    };
    sock.onclose = (e) => {
      if (this.sock !== sock) return; // a socket we already discarded
      this.sock = null;
      this.clearHandshake();
      this.stopHeartbeat();
      this.dispatch({ t: "close", code: e.code, reason: e.reason });
      this.scheduleRetryIfNeeded();
    };
  }

  /** @state CONN-14 — no server frame for 2× the heartbeat interval => the socket is dead. */
  private startHeartbeat() {
    this.stopHeartbeat();
    this.heartbeat = this.d.setInterval(() => {
      if (this.d.now() - this.lastSeen > 2 * HEARTBEAT_INTERVAL_MS) {
        this.forceClose();
        return;
      }
      this.sock?.send(HEARTBEAT_PING);
    }, HEARTBEAT_INTERVAL_MS);
  }

  /** Close without waiting for the (never-arriving) close frame of a half-open socket. */
  private forceClose() {
    const sock = this.sock;
    if (!sock) return;
    sock.onclose = null;
    this.sock = null;
    this.stopHeartbeat();
    this.clearHandshake();
    try {
      sock.close(4000);
    } catch {
      /* already dead */
    }
    this.dispatch({ t: "close", code: 1006 });
    this.scheduleRetryIfNeeded();
  }

  private dropSocketAndMaybeRetry() {
    const sock = this.sock;
    if (sock) {
      sock.onclose = null;
      this.sock = null;
      try {
        sock.close(4000);
      } catch {
        /* ignore */
      }
    }
    this.scheduleRetryIfNeeded();
  }

  /** @state CONN-07 — backoff + jitter; @state CONN-08 — nothing is scheduled while offline. */
  private scheduleRetryIfNeeded() {
    if (this.state.s !== "reconnecting") return;
    if (!this.d.isOnline()) {
      this.dispatch({ t: "offline" });
      return;
    }
    if (this.state.attempt >= 2) void this.checkQuota();
    const delay = backoffMs(this.state.attempt, () => this.d.random());
    this.retryTimer = this.d.setTimeout(() => {
      this.retryTimer = null;
      this.dispatch({ t: "retry" });
      if (this.state.s === "connecting") this.open();
    }, delay);
  }

  private quotaTimer: unknown = null;
  /** @state ROOM-09 — after repeated failures ask the server why; if it is the daily limit, stop looping and check once a minute. */
  private async checkQuota() {
    if (!this.d.probeQuota) return;
    let limited: boolean;
    try {
      limited = await this.d.probeQuota();
    } catch {
      return;
    }
    if (limited && (this.state.s === "reconnecting" || this.state.s === "quota")) {
      if (this.retryTimer !== null) this.d.clearTimeout(this.retryTimer);
      this.retryTimer = null;
      this.dispatch({ t: "quota" });
      this.quotaTimer = this.d.setTimeout(() => {
        this.quotaTimer = null;
        void this.d.probeQuota?.().then((still) => {
          if (!still && this.state.s === "quota") {
            this.dispatch({ t: "quota-over" });
            this.open();
          } else if (this.state.s === "quota") this.quotaTimer = this.d.setTimeout(() => void this.checkQuota(), 60_000);
        });
      }, 60_000);
    }
  }

  private clearHandshake() {
    if (this.handshakeTimer !== null) this.d.clearTimeout(this.handshakeTimer);
    this.handshakeTimer = null;
  }
  private stopHeartbeat() {
    if (this.heartbeat !== null) this.d.clearInterval(this.heartbeat);
    this.heartbeat = null;
  }
  private teardown(closeSocket: boolean) {
    if (this.retryTimer !== null) this.d.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (this.quotaTimer !== null) this.d.clearTimeout(this.quotaTimer);
    this.quotaTimer = null;
    this.clearHandshake();
    this.stopHeartbeat();
    const sock = this.sock;
    this.sock = null;
    if (sock && closeSocket) {
      sock.onclose = null;
      try {
        sock.close(1000);
      } catch {
        /* ignore */
      }
    }
  }
}
