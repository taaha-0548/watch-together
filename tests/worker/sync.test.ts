import { exports } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { CLOSE, PlaybackSchema, type Playback } from "../../shared/protocol";
import { ORIGIN, cmd, connect, createRoom, hello, join, sleep, stubFor } from "./helpers";

const VIDEO = "dQw4w9WgXcQ";

const readPlayback = (roomId: string) =>
  runInDurableObject(stubFor(roomId), (_i, state) => {
    const row = state.storage.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key='playback'").toArray()[0];
    return PlaybackSchema.parse(JSON.parse(row!.value));
  });

const deadlines = (roomId: string) =>
  runInDurableObject(stubFor(roomId), (_i, state) =>
    state.storage.sql.exec<{ kind: string; at: number }>("SELECT kind, at FROM deadlines").toArray(),
  );

async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 3000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (ok(v) || Date.now() > end) return v;
    await sleep(40);
  }
}

describe("playback over the real Durable Object", () => {
  it("clock sync: ping is answered with the server time, even before hello", async () => {
    const { body } = await createRoom();
    const c = await connect(body.roomId);
    const before = Date.now();
    c.ws!.send(JSON.stringify({ type: "ping", t0: 42 }));
    const pong = await c.nextOf("pong");
    expect(pong.t0).toBe(42);
    expect(pong.serverTime).toBeGreaterThanOrEqual(before - 5);
  });

  it("[MEM-01] a joiner appears once in the member list and a system line is broadcast to the others", async () => {
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ali");
    const b = await join(body.roomId, "Bo");
    expect(b.welcome.members.map((m) => m.name).sort()).toEqual(["Ali", "Bo"]);
    const sys = await a.nextOf("system");
    expect(sys.text).toBe("Bo joined");
    // a repeated hello on the same socket must not duplicate the member
    b.ws!.send(hello("Bo"));
    const w = await b.nextOf("welcome");
    expect(w.members.filter((m) => m.name === "Bo")).toHaveLength(1);
  });

  it("[CONN-03] the join-gate preview lists current members' names over HTTP (no socket needed)", async () => {
    const { body } = await createRoom("Gate test");
    await join(body.roomId, "Ali");
    const res = await exports.default.fetch(`${ORIGIN}/api/rooms/${body.roomId}/preview`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ roomName: "Gate test", passcodeRequired: false, locked: false, members: ["Ali"] });
  });

  it("[CONN-13] the same clientId connecting again replaces the old socket (4006) and keeps one presence", async () => {
    const { body } = await createRoom();
    const first = await join(body.roomId, "Ali", "client-shared-1");
    const second = await join(body.roomId, "Ali", "client-shared-1");
    expect(await first.closed).toBe(CLOSE.replaced);
    expect(second.welcome.userId).toBe(first.welcome.userId); // stable identity
    expect(second.welcome.members).toHaveLength(1);
    // a different device (different clientId) is a different member
    const other = await join(body.roomId, "Ali", "client-other-2");
    expect(other.welcome.members).toHaveLength(2);
  });

  it("[PB-01][PB-02][PB-03][PB-05] load, play/pause, seek and rate flow through the room and are persisted", async () => {
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ali");
    const b = await join(body.roomId, "Bo");

    // every command is broadcast to ALL members, including its sender, so consume both copies
    const both = async () => (await Promise.all([a.nextOf("playback"), b.nextOf("playback")]))[0].playback;
    a.ws!.send(cmd({ name: "load", videoId: VIDEO, startAt: 10 }));
    const loaded = await both();
    expect(loaded).toMatchObject({ videoId: VIDEO, status: "playing", posAtRef: 10, cause: "load", setBy: { name: "Ali" } });

    b.ws!.send(cmd({ name: "pause" }));
    const paused = await both();
    expect(paused).toMatchObject({ status: "paused", cause: "pause", seq: loaded.seq + 1, setBy: { name: "Bo" } });
    expect(paused.posAtRef).toBeGreaterThanOrEqual(10);

    a.ws!.send(cmd({ name: "seek", pos: 300 }));
    const sought = await both();
    expect(sought).toMatchObject({ status: "paused", posAtRef: 300, cause: "seek" });
    expect(sought.lastSeek?.fromPos).toBeCloseTo(paused.posAtRef, 3);

    a.ws!.send(cmd({ name: "rate", r: 1.5 }));
    expect(await both()).toMatchObject({ rate: 1.5, cause: "rate" });

    const sys = (await b.nextOf("system")).text;
    expect(sys).toContain("Ali");
    expect((await readPlayback(body.roomId)).rate).toBe(1.5); // ROOM-03: persisted
  });

  it("[ROOM-03] the persisted state equals what was broadcast (state is written before the broadcast)", async () => {
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ali");
    a.ws!.send(cmd({ name: "load", videoId: VIDEO }));
    const bc = (await a.nextOf("playback")).playback;
    expect(await readPlayback(body.roomId)).toEqual(bc);
  });

  it("[PB-10] two conflicting commands: last arrival wins, each gets its own seq, everyone converges on the highest seq", async () => {
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ali");
    const b = await join(body.roomId, "Bo");
    a.ws!.send(cmd({ name: "load", videoId: VIDEO }));
    await a.nextOf("playback");
    await b.nextOf("playback");
    a.ws!.send(cmd({ name: "seek", pos: 100 }));
    b.ws!.send(cmd({ name: "seek", pos: 200 }));
    const seen = async (c: typeof a) => {
      const pbs: Playback[] = [];
      for (let i = 0; i < 2; i++) pbs.push((await c.nextOf("playback")).playback);
      return pbs;
    };
    const [fromA, fromB] = [await seen(a), await seen(b)];
    for (const pbs of [fromA, fromB]) {
      expect(pbs[1]!.seq).toBe(pbs[0]!.seq + 1);
      expect(pbs[1]!.seq).toBeGreaterThan(pbs[0]!.seq);
    }
    expect(fromA.map((p) => p.seq)).toEqual(fromB.map((p) => p.seq)); // same order for everyone
    const final = await readPlayback(body.roomId);
    expect(final.posAtRef).toBe(fromA[1]!.posAtRef); // final state = the later command
    expect([100, 200]).toContain(final.posAtRef);
  });

  it("a command that cannot apply is rejected to the sender only (no broadcast, no state change)", async () => {
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ali");
    const b = await join(body.roomId, "Bo");
    a.ws!.send(cmd({ name: "play" })); // nothing loaded
    expect(await a.nextOf("error")).toMatchObject({ code: "rejected" });
    await sleep(150);
    expect(b.drain().filter((m) => m.type === "playback")).toHaveLength(0);
    expect((await readPlayback(body.roomId)).seq).toBe(0);
  });

  it("[ROOM-08] a failing SQLite write is not broadcast; the sender gets a retryable error and state is unchanged", async () => {
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ali");
    const b = await join(body.roomId, "Bo");
    a.ws!.send(cmd({ name: "load", videoId: VIDEO }));
    await a.nextOf("playback");
    await b.nextOf("playback");
    const before = await readPlayback(body.roomId);

    await runInDurableObject(stubFor(body.roomId), (inst) => {
      (inst as unknown as { persistPlayback: () => void }).persistPlayback = () => {
        throw new Error("disk full");
      };
    });
    b.drain();
    a.ws!.send(cmd({ name: "pause" }));
    const err = await a.nextOf("error");
    expect(err).toMatchObject({ code: "storage-failed", retryable: true });
    await sleep(150);
    expect(b.drain().filter((m) => m.type === "playback" || m.type === "system")).toEqual([]);
    expect(await readPlayback(body.roomId)).toEqual(before);
  });

  it("[ROOM-04] when the last member leaves, after the grace window a playing room is frozen at its computed position and an expiry runs", async () => {
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ali");
    a.ws!.send(cmd({ name: "load", videoId: VIDEO, startAt: 20 }));
    await a.nextOf("playback");
    await sleep(300);
    a.ws!.close(1000);
    const dl = await until(() => deadlines(body.roomId), (d) => d.some((r) => r.kind === "idle-freeze"));
    expect(dl.some((r) => r.kind === "idle-freeze")).toBe(true);
    // not frozen yet: a refresh inside the grace window must not pause the room
    expect((await readPlayback(body.roomId)).status).toBe("playing");
    const stub = stubFor(body.roomId);
    await runInDurableObject(stub, async (_i, state) => {
      state.storage.sql.exec("UPDATE deadlines SET at = ? WHERE kind = 'idle-freeze'", Date.now() - 1);
      await state.storage.setAlarm(Date.now() + 1000);
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const pb = await readPlayback(body.roomId);
    expect(pb.status).toBe("paused");
    expect(pb.posAtRef).toBeGreaterThan(20); // frozen at the *computed* position, not the stale one
    expect(pb.posAtRef).toBeLessThan(40);
    const expire = (await deadlines(body.roomId)).find((r) => r.kind === "expire")!;
    expect(expire.at).toBeGreaterThan(Date.now() + 29 * 24 * 3600 * 1000);
  });

  it("[MEM-02] a refresh (same clientId back within the grace window) keeps the same userId, says nothing, and keeps playing", async () => {
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ali", "client-refresh-1");
    const watcher = await join(body.roomId, "Bo");
    a.ws!.send(cmd({ name: "load", videoId: VIDEO }));
    await a.nextOf("playback");
    await watcher.nextOf("playback");
    watcher.drain();
    a.ws!.close(1000); // page refresh: old socket goes away ...
    await sleep(150);
    const again = await join(body.roomId, "Ali", "client-refresh-1"); // ... and the new page says hello
    expect(again.welcome.userId).toBe(a.welcome.userId);
    expect(again.welcome.members.filter((m) => m.name === "Ali")).toHaveLength(1);
    expect(again.welcome.playback.status).toBe("playing");
    await sleep(200);
    const presence = watcher.drain().filter((m) => m.type === "system" && /joined|left/.test(m.text));
    expect(presence).toEqual([]); // neither "Ali left" nor "Ali joined"
    expect((await deadlines(body.roomId)).some((r) => r.kind.startsWith("left:"))).toBe(false);
  });

  it("[MEM-02] if they do not come back, the 'left' line is announced once the grace window ends", async () => {
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ali", "client-gone-1");
    const watcher = await join(body.roomId, "Bo");
    a.ws!.close(1000);
    await until(() => deadlines(body.roomId), (d) => d.some((r) => r.kind.startsWith("left:")));
    expect(watcher.drain().filter((m) => m.type === "system" && m.text.includes("left"))).toHaveLength(0);
    const stub = stubFor(body.roomId);
    await runInDurableObject(stub, async (_i, state) => {
      state.storage.sql.exec("UPDATE deadlines SET at = ? WHERE kind LIKE 'left:%'", Date.now() - 1);
      await state.storage.setAlarm(Date.now() + 1000);
    });
    await runDurableObjectAlarm(stub);
    expect((await watcher.nextOf("system")).text).toBe("Ali left");
  });

  it("[PB-06][PLY-08] a finished video pauses the room at its end once; an early or repeated ended report changes nothing", async () => {
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ali");
    const b = await join(body.roomId, "Bo");
    a.ws!.send(cmd({ name: "load", videoId: VIDEO }));
    await a.nextOf("playback");
    a.ws!.send(JSON.stringify({ type: "player", state: "ready", videoId: VIDEO, duration: 19 }));
    // reported at 0 s of a 19 s video: a lone client must not end the room
    b.ws!.send(JSON.stringify({ type: "player", state: "ended", videoId: VIDEO }));
    a.ws!.send(cmd({ name: "seek", pos: 18.5 }));
    expect((await a.nextOf("playback")).playback.status).toBe("playing");
    a.drain();
    b.ws!.send(JSON.stringify({ type: "player", state: "ended", videoId: VIDEO }));
    const ended = (await a.nextOf("playback")).playback;
    expect(ended).toMatchObject({ status: "paused", posAtRef: 19, cause: "ended" });
    expect(await readPlayback(body.roomId)).toEqual(ended);
    a.drain();
    a.ws!.send(JSON.stringify({ type: "player", state: "ended", videoId: VIDEO })); // duplicate: ignored
    a.ws!.send(JSON.stringify({ type: "chat.send", id: "msg-after-end-01", text: "gg" }));
    expect((await a.nextOf("chat.msg")).message.text).toBe("gg"); // the next thing heard is the chat, not another playback
    a.ws!.send(cmd({ name: "play" }));
    expect((await a.nextOf("playback")).playback).toMatchObject({ status: "playing", posAtRef: 0 }); // play on a finished video replays it
  });

  it("[MEM-03] rename updates the member list for everyone, is announced, and old messages keep the old name", async () => {
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ali");
    const b = await join(body.roomId, "Bo");
    a.ws!.send(JSON.stringify({ type: "chat.send", id: "msg-rename-001", text: "hi" }));
    await b.nextOf("chat.msg");
    b.drain();
    a.ws!.send(JSON.stringify({ type: "rename", name: "  Alice  " }));
    expect((await b.nextOf("members")).members.map((m) => m.name).sort()).toEqual(["Alice", "Bo"]);
    expect((await b.nextOf("system")).text).toBe("Ali is now Alice");
    const late = await join(body.roomId, "Late");
    expect(late.welcome.chat[0]!.name).toBe("Ali"); // sent as Ali, stays Ali
    expect(late.welcome.members.map((m) => m.name)).toContain("Alice");
    a.ws!.send(JSON.stringify({ type: "rename", name: "   " }));
    expect(await a.nextOf("error")).toMatchObject({ code: "bad-message" });
    a.ws!.send(JSON.stringify({ type: "rename", name: "x".repeat(33) }));
    expect(await a.nextOf("error")).toMatchObject({ code: "bad-message" });
  });

  it("[MEM-01] a member keeps the same userId after a refresh, so their earlier chat messages are still theirs", async () => {
    const { body } = await createRoom();
    const first = await join(body.roomId, "Ali", "client-mine-1");
    first.ws!.send(JSON.stringify({ type: "chat.send", id: "msg-mine-0001", text: "before refresh" }));
    await first.nextOf("chat.msg");
    first.ws!.close(1000);
    const again = await join(body.roomId, "Ali", "client-mine-1");
    expect(again.welcome.chat[0]!.userId).toBe(again.welcome.userId);
    // and a different device is not them
    const other = await join(body.roomId, "Ali", "client-mine-2");
    expect(other.welcome.userId).not.toBe(again.welcome.userId);
  });

  it("[ROOM-03] a join cancels the idle-expiry deadline", async () => {
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ali");
    expect((await deadlines(body.roomId)).some((r) => r.kind === "expire")).toBe(false);
    a.ws!.close(1000);
    await until(() => deadlines(body.roomId), (d) => d.some((r) => r.kind === "expire"));
    await join(body.roomId, "Bo");
    expect((await deadlines(body.roomId)).some((r) => r.kind === "expire")).toBe(false);
  });

  it("[ROOM-07] an idle room whose expiry is due is wiped completely by the alarm (back to ROOM-01)", async () => {
    const { body } = await createRoom();
    const stub = stubFor(body.roomId);
    await runInDurableObject(stub, (_i, state) => {
      state.storage.sql.exec("UPDATE deadlines SET at = ? WHERE kind = 'expire'", Date.now() - 1);
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const meta = await runInDurableObject(stub, (_i, state) => state.storage.sql.exec("SELECT key FROM meta").toArray());
    expect(meta).toHaveLength(0);
    const prev = await exports.default.fetch(`${ORIGIN}/api/rooms/${body.roomId}/preview`);
    expect(prev.status).toBe(404);
    const c = await connect(body.roomId);
    expect(await c.closed).toBe(CLOSE.roomGone);
  });

  it("[ROOM-07] the alarm leaves a room alone when someone is present, and drops only the stale deadline", async () => {
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ali");
    const stub = stubFor(body.roomId);
    await runInDurableObject(stub, async (_i, state) => {
      state.storage.sql.exec("INSERT OR REPLACE INTO deadlines (kind, at) VALUES ('expire', ?)", Date.now() - 1);
      await state.storage.setAlarm(Date.now() + 1000); // an alarm must be pending for runDurableObjectAlarm to fire it
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const prev = await exports.default.fetch(`${ORIGIN}/api/rooms/${body.roomId}/preview`);
    expect(prev.status).toBe(200);
    expect((await deadlines(body.roomId)).some((r) => r.kind === "expire")).toBe(false);
    a.ws!.close(1000);
  });
});
