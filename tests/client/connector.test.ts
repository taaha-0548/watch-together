import { describe, expect, it } from "vitest";
import { CLOSE, HEARTBEAT_INTERVAL_MS, PROTOCOL_VERSION, type ServerMsg } from "../../shared/protocol";
import type { ConnState } from "../../src/room/connection";
import { Connector } from "../../src/room/connector";
import { FakeSocket, FakeTimers } from "./helpers";

const playback = {
  videoId: null, kind: "vod", status: "paused", posAtRef: 0, refServerTime: 0, rate: 1, seq: 0,
  setBy: null, cause: "pause", duration: null, lastSeek: null,
} as const;
const welcomeMsg: ServerMsg = {
  type: "welcome", v: PROTOCOL_VERSION, userId: "u1", roomName: "R", members: [], queue: [], settings: { control: "everyone", queueAdd: "everyone", autoAdvance: true, queueMode: "manual", waitForEveryone: true }, isOwner: false, unplayable: null, videoInfo: null, room: { locked: false, passcode: false }, owner: { userId: null, claimUserId: null }, waiting: [], playback, serverNow: 0,
  chat: [],
  hasMoreChat: false,
};

function setup(online = true, probe?: () => Promise<boolean>) {
  const t = new FakeTimers();
  const sockets: FakeSocket[] = [];
  const states: ConnState[] = [];
  let isOnline = online;
  const c = new Connector({
    openSocket: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    hello: () => ({ type: "hello", v: PROTOCOL_VERSION, name: "Sam", clientId: "client-1234" }),
    isOnline: () => isOnline,
    now: () => t.now,
    random: () => 0.5,
    setTimeout: t.setTimeout,
    clearTimeout: t.clear,
    setInterval: t.setInterval,
    clearInterval: t.clear,
    onState: (s) => states.push(s),
    onMessage: () => undefined,
    ...(probe ? { probeQuota: probe } : {}),
  });
  const connect = () => {
    c.start();
    const s = sockets.at(-1)!;
    s.open();
    s.say(welcomeMsg);
    return s;
  };
  return { t, c, sockets, states, connect, setOnline: (v: boolean) => (isOnline = v) };
}

describe("platform limit", () => {
  const flush = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  it("[ROOM-09] after repeated failures a probe that finds the daily limit stops the loop, and a later clear probe reconnects", async () => {
    let limited = true;
    const { t, c, sockets, connect } = setup(true, async () => limited);
    connect().drop(1006); // attempt 1
    t.advance(1100);
    sockets.at(-1)!.drop(1006); // attempt 2: now it asks why
    await flush();
    expect(c.state.s).toBe("quota");
    const opened = sockets.length;
    t.advance(30_000);
    expect(sockets).toHaveLength(opened); // no reconnect loop while the limit stands
    limited = false;
    t.advance(60_000);
    await flush();
    expect(sockets.length).toBeGreaterThan(opened);
    expect(c.state.s).not.toBe("quota");
  });
});

describe("connector", () => {
  it("[CONN-04] opens exactly one socket per start and sends hello on open", () => {
    const { c, sockets } = setup();
    c.start();
    c.start();
    expect(sockets).toHaveLength(1);
    sockets[0]!.open();
    expect(sockets[0]!.types).toEqual(["hello"]);
  });

  it("[CONN-05] commands are dropped before welcome; the handshake times out after 10 s", () => {
    const { t, c, sockets } = setup();
    c.start();
    sockets[0]!.open();
    expect(c.send({ type: "cmd", cmd: { name: "play" } })).toBe(false);
    expect(sockets[0]!.types).toEqual(["hello"]);
    t.advance(10_001);
    expect(c.state.s).toBe("reconnecting");
  });

  it("[CONN-07] after an unexpected close it reconnects after a backoff and re-sends hello", () => {
    const { t, c, sockets, connect } = setup();
    const first = connect();
    expect(c.state.s).toBe("connected");
    first.drop(1006);
    expect(c.state.s).toBe("reconnecting");
    expect(sockets).toHaveLength(1);
    t.advance(600); // attempt 1 => 750 ms with random()=0.5
    expect(sockets).toHaveLength(1);
    t.advance(300);
    expect(sockets).toHaveLength(2);
    sockets[1]!.open();
    expect(sockets[1]!.types).toEqual(["hello"]);
  });

  it("[CONN-07] playback commands sent while disconnected are dropped, never replayed on the new socket", () => {
    const { t, c, sockets, connect } = setup();
    connect().drop(1006);
    expect(c.send({ type: "cmd", cmd: { name: "seek", pos: 99 } })).toBe(false);
    t.advance(2000);
    sockets[1]!.open();
    sockets[1]!.say(welcomeMsg);
    expect(sockets[1]!.types).toEqual(["hello"]); // no replayed cmd
    expect(c.state.s).toBe("connected");
  });

  it("[CONN-08] offline: no reconnect attempts until `online`", () => {
    const { t, c, sockets, connect, setOnline } = setup();
    const s = connect();
    setOnline(false);
    c.handleOffline();
    expect(c.state.s).toBe("offline");
    expect(s.closedWith).toBe(1000);
    t.advance(120_000);
    expect(sockets).toHaveLength(1);
    setOnline(true);
    c.handleOnline();
    expect(sockets).toHaveLength(2);
    expect(c.state.s).toBe("connecting");
  });

  it("[CONN-08] a drop while the browser reports offline schedules nothing", () => {
    const { t, c, sockets, connect, setOnline } = setup();
    const s = connect();
    setOnline(false);
    s.drop(1006);
    expect(c.state.s).toBe("offline");
    t.advance(60_000);
    expect(sockets).toHaveLength(1);
  });

  it("[CONN-13] a server close with 4006 never auto-reconnects; start() (Use here) does", () => {
    const { t, c, sockets, connect } = setup();
    connect().drop(CLOSE.replaced);
    expect(c.state.s).toBe("replaced");
    t.advance(120_000);
    expect(sockets).toHaveLength(1);
    c.start();
    expect(sockets).toHaveLength(2);
  });

  it("[CONN-14] heartbeats go out, and silence for 2× the interval force-closes the socket", () => {
    const { t, c, sockets, connect } = setup();
    const s = connect();
    t.advance(HEARTBEAT_INTERVAL_MS);
    expect(s.sent).toContain("hb");
    s.say("hb-ack"); // server is alive: lastSeen refreshed
    t.advance(HEARTBEAT_INTERVAL_MS);
    expect(c.state.s).toBe("connected");
    // now the server goes silent (half-open socket): no acks
    t.advance(HEARTBEAT_INTERVAL_MS * 2 + 1);
    expect(c.state.s).toBe("reconnecting");
    expect(s.closedWith).toBe(4000);
    t.advance(2000);
    expect(sockets).toHaveLength(2);
  });
});
