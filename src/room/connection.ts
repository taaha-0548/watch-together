import type { Member } from "../../shared/protocol";
import { CLOSE, UnauthorizedReason } from "../../shared/protocol";

/** Handshake must finish within this many ms (CONN-05). */
export const HANDSHAKE_TIMEOUT_MS = 10_000;
export const BACKOFF_CAP_MS = 30_000;

export type ConnState =
  | { s: "gate" } // CONN-03: waiting for the Join click
  | { s: "connecting"; attempt: number } // CONN-04
  | { s: "handshaking"; attempt: number } // CONN-05
  | { s: "connected"; userId: string; roomName: string; members: Member[] } // CONN-06
  | { s: "reconnecting"; attempt: number } // CONN-07
  | { s: "offline" } // CONN-08
  | { s: "quota" } // ROOM-09: the platform's daily limit is hit; the screen says so and when it resets
  | { s: "replaced" } // CONN-13: this tab was superseded by a newer one
  | { s: "unauthorized"; reason: UnauthorizedReason } // CONN-09: passcode needed/wrong, or the room is locked
  | { s: "kicked" } // CONN-10
  | { s: "gone" } // CONN-11
  | { s: "closed" } // CONN-15
  | { s: "mismatch" }; // CONN-12

export type ConnEvent =
  | { t: "join" }
  | { t: "open" }
  | { t: "welcome"; userId: string; roomName: string; members: Member[] }
  | { t: "members"; members: Member[] }
  | { t: "close"; code: number; reason?: string }
  | { t: "handshake-timeout" }
  | { t: "retry" }
  | { t: "offline" }
  | { t: "online" }
  | { t: "quota" } // a probe found the platform limit
  | { t: "quota-over" };

export const initialConn: ConnState = { s: "gate" };

const isTerminal = (s: ConnState) => s.s === "gone" || s.s === "closed" || s.s === "mismatch" || s.s === "replaced" || s.s === "unauthorized" || s.s === "kicked";
const attemptOf = (s: ConnState): number =>
  s.s === "connecting" || s.s === "handshaking" || s.s === "reconnecting" ? s.attempt : 0;

export function connReducer(state: ConnState, ev: ConnEvent): ConnState {
  switch (ev.t) {
    case "join":
      // @state CONN-04 — only the gate (or a superseded tab choosing "Use here") may start a connection.
      return state.s === "gate" || state.s === "replaced" || state.s === "unauthorized" ? { s: "connecting", attempt: 0 } : state;
    case "retry":
      // @state CONN-04 — a reconnect attempt is a normal connecting state (still one socket per tab).
      return state.s === "reconnecting" ? { s: "connecting", attempt: state.attempt } : state;
    case "online":
      // @state CONN-08 — only the `online` event ends the offline pause.
      return state.s === "offline" ? { s: "connecting", attempt: 0 } : state;
    case "offline":
      // @state CONN-08 — no reconnect attempts while offline.
      return state.s === "gate" || isTerminal(state) ? state : { s: "offline" };
    case "open":
      // @state CONN-05
      return state.s === "connecting" ? { s: "handshaking", attempt: state.attempt } : state;
    case "welcome":
      // @state CONN-06 — local state becomes exactly the snapshot.
      return state.s === "handshaking"
        ? { s: "connected", userId: ev.userId, roomName: ev.roomName, members: ev.members }
        : state;
    case "members":
      return state.s === "connected" ? { ...state, members: ev.members } : state;
    case "quota":
      // @state ROOM-09 — stop the reconnect loop and say why.
      return state.s === "reconnecting" || state.s === "connecting" || state.s === "handshaking" ? { s: "quota" } : state;
    case "quota-over":
      return state.s === "quota" ? { s: "connecting", attempt: 0 } : state;
    case "handshake-timeout":
      // @state CONN-05 — 10 s without `welcome` => CONN-07.
      return state.s === "handshaking" ? { s: "reconnecting", attempt: state.attempt + 1 } : state;
    case "close":
      // @state CONN-09 — refused at the door: no reconnect loop; the screen offers a retry with a passcode where one could help.
      if (ev.code === CLOSE.unauthorized) return { s: "unauthorized", reason: UnauthorizedReason.safeParse(ev.reason).data ?? "passcode-required" };
      // @state CONN-10 — removed by the owner: never auto-reconnect.
      if (ev.code === CLOSE.kicked) return { s: "kicked" };
      // @state CONN-15 — the owner closed the room: never auto-reconnect, and say who did it (not "expired").
      if (ev.code === CLOSE.closed) return { s: "closed" };
      // @state CONN-11 — never auto-reconnect to a vanished room.
      if (ev.code === CLOSE.roomGone) return { s: "gone" };
      // @state CONN-12 — no partial operation on a version mismatch.
      if (ev.code === CLOSE.versionMismatch) return { s: "mismatch" };
      // @state CONN-13 — superseded by a newer tab: no auto-reconnect, user may choose "Use here".
      if (ev.code === CLOSE.replaced) return { s: "replaced" };
      // @state CONN-07 — any other unexpected close starts the reconnect cycle.
      if (state.s === "connecting" || state.s === "handshaking" || state.s === "connected") {
        return { s: "reconnecting", attempt: attemptOf(state) + 1 };
      }
      return state;
  }
}

/** @state CONN-05 — no commands may be sent before `welcome` has been applied. */
export const canSendCommands = (state: ConnState): boolean => state.s === "connected";

/**
 * @state CONN-07 — exponential backoff with jitter, capped at 30 s.
 * attempt 1 => ~0.5–1 s, 2 => 1–2 s, ... `rand` is injectable for tests.
 */
export function backoffMs(attempt: number, rand: () => number = Math.random): number {
  const ceiling = Math.min(BACKOFF_CAP_MS, 1000 * 2 ** Math.max(0, attempt - 1));
  return Math.round(ceiling / 2 + rand() * (ceiling / 2));
}
