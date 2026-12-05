import { describe, expect, it } from "vitest";
import { CLOSE } from "../../shared/protocol";
import { canSendCommands, connReducer, initialConn, type ConnEvent, type ConnState } from "../../src/room/connection";

const welcome: ConnEvent = { t: "welcome", userId: "u1", roomName: "Movie night", members: [{ userId: "u1", name: "Sam" }] };

describe("connection state machine", () => {
  it("[CONN-04] Join click moves the gate to connecting; other states ignore it (one socket per tab)", () => {
    expect(connReducer(initialConn, { t: "join" })).toEqual({ s: "connecting" });
    const connected = connReducer(connReducer(connReducer(initialConn, { t: "join" }), { t: "open" }), welcome);
    expect(connReducer(connected, { t: "join" })).toBe(connected);
    expect(connReducer({ s: "connecting" }, { t: "join" })).toEqual({ s: "connecting" });
  });

  it("[CONN-05] socket open => handshaking, and commands stay blocked until welcome", () => {
    const connecting: ConnState = { s: "connecting" };
    const handshaking = connReducer(connecting, { t: "open" });
    expect(handshaking).toEqual({ s: "handshaking" });
    expect(canSendCommands(initialConn)).toBe(false);
    expect(canSendCommands(connecting)).toBe(false);
    expect(canSendCommands(handshaking)).toBe(false);
  });

  it("[CONN-05] a handshake that takes >10 s (timeout event) leaves handshaking", () => {
    expect(connReducer({ s: "handshaking" }, { t: "handshake-timeout" })).toEqual({ s: "disconnected" });
    // A late timer after we are already connected must not tear the connection down.
    const connected = connReducer({ s: "handshaking" }, welcome);
    expect(connReducer(connected, { t: "handshake-timeout" })).toBe(connected);
  });

  it("[CONN-06] welcome applies the snapshot exactly and enables commands", () => {
    const s = connReducer({ s: "handshaking" }, welcome);
    expect(s).toEqual({ s: "connected", userId: "u1", roomName: "Movie night", members: [{ userId: "u1", name: "Sam" }] });
    expect(canSendCommands(s)).toBe(true);
  });

  it("[CONN-06] welcome outside the handshake is ignored", () => {
    expect(connReducer({ s: "connecting" }, welcome)).toEqual({ s: "connecting" });
  });

  it("[CONN-11] close 4004 => room gone, and later closes never leave that state", () => {
    const gone = connReducer({ s: "handshaking" }, { t: "close", code: CLOSE.roomGone });
    expect(gone).toEqual({ s: "gone" });
    expect(connReducer(gone, { t: "close", code: 1006 })).toBe(gone);
    expect(connReducer(gone, { t: "join" })).toBe(gone);
  });

  it("[CONN-12] close 4005 => version mismatch, no partial operation", () => {
    const m = connReducer({ s: "handshaking" }, { t: "close", code: CLOSE.versionMismatch });
    expect(m).toEqual({ s: "mismatch" });
    expect(canSendCommands(m)).toBe(false);
    expect(connReducer(m, { t: "close", code: 1006 })).toBe(m);
  });
});
