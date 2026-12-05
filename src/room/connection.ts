import type { Member } from "../../shared/protocol";
import { CLOSE } from "../../shared/protocol";

/** Handshake must finish within this many ms (CONN-05). */
export const HANDSHAKE_TIMEOUT_MS = 10_000;

export type ConnState =
  | { s: "gate" } // CONN-03: waiting for the Join click
  | { s: "connecting" } // CONN-04
  | { s: "handshaking" } // CONN-05
  | { s: "connected"; userId: string; roomName: string; members: Member[] } // CONN-06
  | { s: "gone" } // CONN-11
  | { s: "mismatch" } // CONN-12
  /** Phase-1 stopgap: Phase 2 replaces this with CONN-07 (reconnect w/ backoff). */
  | { s: "disconnected" };

export type ConnEvent =
  | { t: "join" }
  | { t: "open" }
  | { t: "welcome"; userId: string; roomName: string; members: Member[] }
  | { t: "members"; members: Member[] }
  | { t: "close"; code: number }
  | { t: "handshake-timeout" };

export const initialConn: ConnState = { s: "gate" };

export function connReducer(state: ConnState, ev: ConnEvent): ConnState {
  switch (ev.t) {
    case "join":
      // @state CONN-04 — only the gate (or a dead socket) may start a connection.
      return state.s === "gate" || state.s === "disconnected" ? { s: "connecting" } : state;
    case "open":
      // @state CONN-05
      return state.s === "connecting" ? { s: "handshaking" } : state;
    case "welcome":
      // @state CONN-06 — local state becomes exactly the snapshot.
      return state.s === "handshaking"
        ? { s: "connected", userId: ev.userId, roomName: ev.roomName, members: ev.members }
        : state;
    case "members":
      return state.s === "connected" ? { ...state, members: ev.members } : state;
    case "handshake-timeout":
      // @state CONN-05 — 10 s without `welcome`.
      return state.s === "handshaking" ? { s: "disconnected" } : state;
    case "close":
      // @state CONN-11 — never auto-reconnect to a vanished room.
      if (ev.code === CLOSE.roomGone) return { s: "gone" };
      // @state CONN-12 — no partial operation on a version mismatch.
      if (ev.code === CLOSE.versionMismatch) return { s: "mismatch" };
      return state.s === "gone" || state.s === "mismatch" ? state : { s: "disconnected" };
  }
}

/** @state CONN-05 — no commands may be sent before `welcome` has been applied. */
export const canSendCommands = (state: ConnState): boolean => state.s === "connected";
