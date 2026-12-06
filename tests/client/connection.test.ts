import { describe, expect, it } from "vitest";
import { CLOSE } from "../../shared/protocol";
import {
  BACKOFF_CAP_MS,
  backoffMs,
  canSendCommands,
  connReducer,
  initialConn,
  type ConnEvent,
  type ConnState,
} from "../../src/room/connection";

const welcome: ConnEvent = { t: "welcome", userId: "u1", roomName: "Movie night", members: [{ userId: "u1", name: "Sam" }] };
const run = (s: ConnState, ...evs: ConnEvent[]) => evs.reduce(connReducer, s);
const connected = run(initialConn, { t: "join" }, { t: "open" }, welcome);

describe("connection state machine", () => {
  it("[CONN-04] Join click moves the gate to connecting; other states ignore it (one socket per tab)", () => {
    expect(connReducer(initialConn, { t: "join" })).toEqual({ s: "connecting", attempt: 0 });
    expect(connReducer(connected, { t: "join" })).toBe(connected);
    const connecting = connReducer(initialConn, { t: "join" });
    expect(connReducer(connecting, { t: "join" })).toBe(connecting);
  });

  it("[CONN-04] a reconnect attempt is a normal connecting state that keeps the attempt count", () => {
    expect(connReducer({ s: "reconnecting", attempt: 3 }, { t: "retry" })).toEqual({ s: "connecting", attempt: 3 });
    expect(connReducer(connected, { t: "retry" })).toBe(connected);
  });

  it("[CONN-05] socket open => handshaking, and commands stay blocked until welcome", () => {
    const connecting: ConnState = { s: "connecting", attempt: 0 };
    const handshaking = connReducer(connecting, { t: "open" });
    expect(handshaking).toEqual({ s: "handshaking", attempt: 0 });
    for (const s of [initialConn, connecting, handshaking]) expect(canSendCommands(s)).toBe(false);
  });

  it("[CONN-05] a handshake that takes >10 s (timeout event) goes to reconnecting, late timers are harmless", () => {
    expect(connReducer({ s: "handshaking", attempt: 0 }, { t: "handshake-timeout" })).toEqual({ s: "reconnecting", attempt: 1 });
    expect(connReducer(connected, { t: "handshake-timeout" })).toBe(connected);
  });

  it("[CONN-06] welcome applies the snapshot exactly and enables commands", () => {
    expect(connected).toEqual({ s: "connected", userId: "u1", roomName: "Movie night", members: [{ userId: "u1", name: "Sam" }] });
    expect(canSendCommands(connected)).toBe(true);
    expect(connReducer({ s: "connecting", attempt: 0 }, welcome)).toEqual({ s: "connecting", attempt: 0 });
  });

  it("[CONN-07] an unexpected close from any live state starts reconnecting with a growing attempt count", () => {
    expect(connReducer(connected, { t: "close", code: 1006 })).toEqual({ s: "reconnecting", attempt: 1 });
    expect(connReducer({ s: "handshaking", attempt: 2 }, { t: "close", code: 1006 })).toEqual({ s: "reconnecting", attempt: 3 });
    expect(connReducer({ s: "connecting", attempt: 4 }, { t: "close", code: 1001 })).toEqual({ s: "reconnecting", attempt: 5 });
  });

  it("[CONN-07] backoff has jitter, grows, and is capped at 30 s", () => {
    expect(backoffMs(1, () => 0)).toBe(500);
    expect(backoffMs(1, () => 1)).toBe(1000);
    expect(backoffMs(3, () => 0)).toBe(2000);
    expect(backoffMs(3, () => 1)).toBe(4000);
    for (const attempt of [6, 10, 50]) {
      expect(backoffMs(attempt, () => 1)).toBe(BACKOFF_CAP_MS);
      expect(backoffMs(attempt, () => 0)).toBe(BACKOFF_CAP_MS / 2);
    }
  });

  it("[CONN-08] offline pauses everything; only `online` leaves that state", () => {
    const off = connReducer(connected, { t: "offline" });
    expect(off).toEqual({ s: "offline" });
    expect(connReducer(off, { t: "close", code: 1006 })).toBe(off);
    expect(connReducer(off, { t: "retry" })).toBe(off);
    expect(connReducer(off, { t: "online" })).toEqual({ s: "connecting", attempt: 0 });
    expect(connReducer(initialConn, { t: "offline" })).toBe(initialConn); // gate has no socket
  });

  it("[CONN-11] close 4004 => room gone, and later events never leave that state", () => {
    const gone = connReducer({ s: "handshaking", attempt: 0 }, { t: "close", code: CLOSE.roomGone });
    expect(gone).toEqual({ s: "gone" });
    expect(connReducer(gone, { t: "close", code: 1006 })).toBe(gone);
    expect(connReducer(gone, { t: "join" })).toBe(gone);
    expect(connReducer(gone, { t: "offline" })).toBe(gone);
  });

  it("[CONN-15] close 4009 => room closed by the owner, never reconnects, and is a different state from 'gone'", () => {
    const closed = connReducer(connected, { t: "close", code: CLOSE.closed });
    expect(closed).toEqual({ s: "closed" });
    expect(canSendCommands(closed)).toBe(false);
    expect(connReducer(closed, { t: "close", code: 1006 })).toBe(closed);
    expect(connReducer(closed, { t: "offline" })).toBe(closed);
  });

  it("[CONN-12] close 4005 => version mismatch, no partial operation", () => {
    const m = connReducer({ s: "handshaking", attempt: 0 }, { t: "close", code: CLOSE.versionMismatch });
    expect(m).toEqual({ s: "mismatch" });
    expect(canSendCommands(m)).toBe(false);
    expect(connReducer(m, { t: "close", code: 1006 })).toBe(m);
  });

  it("[CONN-13] close 4006 => replaced (no auto-reconnect); only an explicit join (Use here) resumes", () => {
    const r = connReducer(connected, { t: "close", code: CLOSE.replaced });
    expect(r).toEqual({ s: "replaced" });
    expect(connReducer(r, { t: "close", code: 1006 })).toBe(r);
    expect(connReducer(r, { t: "online" })).toBe(r);
    expect(connReducer(r, { t: "join" })).toEqual({ s: "connecting", attempt: 0 });
  });
});

describe("access outcomes", () => {
  it("[CONN-09] a refusal at the door is a terminal screen with its reason (no reconnect loop), and a new passcode can retry", () => {
    const s = run(initialConn, { t: "join" }, { t: "open" }, { t: "close", code: CLOSE.unauthorized, reason: "wrong-passcode" });
    expect(s).toEqual({ s: "unauthorized", reason: "wrong-passcode" });
    expect(connReducer(s, { t: "offline" })).toBe(s);
    expect(connReducer(s, { t: "join" })).toEqual({ s: "connecting", attempt: 0 });
    expect(run(initialConn, { t: "join" }, { t: "close", code: CLOSE.unauthorized, reason: "locked" })).toEqual({ s: "unauthorized", reason: "locked" });
    expect(run(initialConn, { t: "join" }, { t: "close", code: CLOSE.unauthorized })).toEqual({ s: "unauthorized", reason: "passcode-required" });
  });

  it("[CONN-10] being removed never auto-reconnects", () => {
    const s = run(connected, { t: "close", code: CLOSE.kicked, reason: "kicked" });
    expect(s).toEqual({ s: "kicked" });
    expect(connReducer(s, { t: "retry" })).toBe(s);
    expect(connReducer(s, { t: "offline" })).toBe(s);
  });
});

describe("platform limit state", () => {
  it("[ROOM-09] a quota finding ends the reconnect cycle until it is over", () => {
    const s = run(initialConn, { t: "join" }, { t: "close", code: 1006 });
    expect(s.s).toBe("reconnecting");
    const q = connReducer(s, { t: "quota" });
    expect(q).toEqual({ s: "quota" });
    expect(connReducer(q, { t: "retry" })).toBe(q);
    expect(connReducer(q, { t: "quota-over" })).toEqual({ s: "connecting", attempt: 0 });
    expect(connReducer(connected, { t: "quota" })).toBe(connected); // a healthy connection is not affected
  });
});
