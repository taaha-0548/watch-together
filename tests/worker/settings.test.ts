import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it, beforeEach } from "vitest";
import { check } from "../../shared/permissions";
import { DEFAULT_SETTINGS, PROTOCOL_VERSION } from "../../shared/protocol";
import { metadata, parseOEmbed } from "../../worker/metadata";
import { connect, createRoom, join, sleep, stubFor } from "./helpers";

const deadlines = (roomId: string) =>
  runInDurableObject(stubFor(roomId), (_i, state) => state.storage.sql.exec<{ kind: string }>("SELECT kind FROM deadlines").toArray());

const A = "aaaaaaaaaaa", B = "bbbbbbbbbbb";
const owner = { ...DEFAULT_SETTINGS, control: "owner" as const, queueAdd: "owner" as const };

describe("permissions (pure)", () => {
  it("[PERM-01] with everyone allowed, a member passes; the owner always passes", () => {
    expect(check(DEFAULT_SETTINGS, "playback", false)).toEqual({ ok: true });
    expect(check(owner, "playback", true)).toEqual({ ok: true });
    expect(check(owner, "settings", true)).toEqual({ ok: true });
  });
  it("[PERM-02] owner-only settings refuse a member with a reason; settings are never a member action", () => {
    for (const a of ["playback", "queue.edit", "queue.add"] as const) {
      const r = check(owner, a, false);
      expect(r.ok).toBe(false);
      expect((r as { reason: string }).reason).toMatch(/owner/);
    }
    expect(check(DEFAULT_SETTINGS, "settings", false).ok).toBe(false);
  });
});

describe("metadata (pure)", () => {
  it("[QUEUE-05] an oEmbed response yields a trimmed, length-capped title", () => {
    expect(parseOEmbed({ title: "  Me at the zoo  " })).toEqual({ title: "Me at the zoo" });
    expect(parseOEmbed({ title: "x".repeat(500) })!.title).toHaveLength(200);
  });
  it("[QUEUE-06] anything that is not a usable title is a failure, so the item keeps its videoId", () => {
    expect(parseOEmbed(null)).toBeNull();
    expect(parseOEmbed({})).toBeNull();
    expect(parseOEmbed({ title: 5 })).toBeNull();
    expect(parseOEmbed({ title: "   " })).toBeNull();
  });
});

describe("settings and titles (room)", () => {
  beforeEach(() => {
    metadata.fetchMeta = async () => null;
  });

  async function twoPeople() {
    const { body } = await createRoom();
    const o = await connect(body.roomId);
    o.ws!.send(JSON.stringify({ type: "hello", v: PROTOCOL_VERSION, name: "Owner", clientId: "client-owner-12345", ownerToken: body.ownerToken }));
    const ow = await o.nextOf("welcome");
    const m = await join(body.roomId, "Member");
    return { o, ow, m };
  }
  const send = (c: { ws: WebSocket | null }, msg: object) => c.ws!.send(JSON.stringify(msg));

  it("[QUEUE-04][QUEUE-05] an added item shows the videoId at once and its real title when metadata arrives", async () => {
    metadata.fetchMeta = async () => ({ title: "Me at the zoo" });
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ann");
    send(a, { type: "queue.add", id: "item-meta-01", videoId: A });
    expect((await a.nextOf("queue")).queue[0]!.title).toBe(A);
    expect((await a.nextOf("queue")).queue[0]!.title).toBe("Me at the zoo");
  });

  it("[QUEUE-06] when metadata fails the item stays, titled by its videoId", async () => {
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ann");
    send(a, { type: "queue.add", id: "item-meta-02", videoId: A });
    expect((await a.nextOf("queue")).queue[0]!.title).toBe(A);
    await sleep(150);
    expect(a.drain().filter((m) => m.type === "queue")).toEqual([]);
  });

  it("[PERM-03][PB-12] the moment the owner restricts control, a member's next command is refused, state is unchanged, and only they are told", async () => {
    const { o, ow, m } = await twoPeople();
    expect(ow.isOwner).toBe(true);
    expect(m.welcome.isOwner).toBe(false);
    send(m, { type: "cmd", cmd: { name: "load", videoId: A } });
    await m.nextOf("playback"); // allowed while everyone may control
    send(o, { type: "settings.update", settings: { control: "owner" } });
    expect((await m.nextOf("settings")).settings.control).toBe("owner");
    o.drain();
    send(m, { type: "cmd", cmd: { name: "load", videoId: B } });
    expect((await m.nextOf("error")).code).toBe("forbidden");
    const resync = await m.nextOf("playback");
    expect(resync.playback.videoId).toBe(A); // unchanged; the sender is pointed back at the real state
    await sleep(100);
    expect(o.drain().filter((x) => x.type === "playback" || x.type === "error")).toEqual([]);
  });

  it("[PERM-02] a member cannot change settings", async () => {
    const { m } = await twoPeople();
    send(m, { type: "settings.update", settings: { control: "owner" } });
    expect((await m.nextOf("error")).code).toBe("forbidden");
  });

  it("[PERM-02] with queue adding owner-only, a member's add is refused and the owner's works", async () => {
    const { o, m } = await twoPeople();
    send(o, { type: "settings.update", settings: { queueAdd: "owner" } });
    await m.nextOf("settings");
    send(m, { type: "queue.add", id: "item-perm-01", videoId: A });
    expect((await m.nextOf("error")).code).toBe("forbidden");
    expect((await m.nextOf("queue")).queue).toEqual([]); // the refused member is resynced to the real (empty) queue
    send(o, { type: "queue.add", id: "item-perm-02", videoId: A });
    expect((await m.nextOf("queue")).queue.map((i) => i.id)).toEqual(["item-perm-02"]);
  });

  it("[PB-06] with auto-advance off, an ended video stays ended and the queue is untouched", async () => {
    const { body } = await createRoom();
    const o = await connect(body.roomId);
    o.ws!.send(JSON.stringify({ type: "hello", v: PROTOCOL_VERSION, name: "Owner", clientId: "client-owner-12345", ownerToken: body.ownerToken }));
    await o.nextOf("welcome");
    send(o, { type: "settings.update", settings: { autoAdvance: false } });
    await o.nextOf("settings");
    send(o, { type: "cmd", cmd: { name: "load", videoId: A } });
    await o.nextOf("playback");
    send(o, { type: "queue.add", id: "item-stay-01", videoId: B });
    await o.nextOf("queue");
    send(o, { type: "player", state: "ready", videoId: A, duration: 5 });
    await sleep(100);
    send(o, { type: "cmd", cmd: { name: "seek", pos: 5 } });
    await o.nextOf("playback");
    send(o, { type: "player", state: "ended", videoId: A });
    const pb = await o.nextOf("playback");
    expect(pb.playback).toMatchObject({ videoId: A, status: "paused", cause: "ended" });
  });
});

describe("unplayable video (room)", () => {
  beforeEach(() => {
    metadata.fetchMeta = async () => null;
  });
  const send = (c: { ws: WebSocket | null }, msg: object) => c.ws!.send(JSON.stringify(msg));

  async function roomWithBrokenVideo(queued: boolean) {
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ann");
    const b = await join(body.roomId, "Bo");
    send(a, { type: "cmd", cmd: { name: "load", videoId: A } });
    await a.nextOf("playback");
    if (queued) {
      send(a, { type: "queue.add", id: "item-skip-01", videoId: B });
      await a.nextOf("queue");
    }
    a.drain();
    b.drain();
    return { body, a, b };
  }

  it("[PLY-09] an error report pauses the room and shows everyone the reason; further reports for that video are ignored", async () => {
    const { a, b } = await roomWithBrokenVideo(false);
    send(a, { type: "player", state: "error", videoId: A, code: 101 });
    const u = await b.nextOf("unplayable");
    expect(u.unplayable).toMatchObject({ videoId: A, code: 101, skipInMs: null });
    expect(u.unplayable!.reason).toMatch(/doesn’t allow it to play outside YouTube/);
    const pb = await a.nextOf("playback");
    expect(pb.playback.status).toBe("paused");
    b.drain();
    send(b, { type: "player", state: "error", videoId: A, code: 101 });
    await sleep(100);
    expect(b.drain().filter((m) => m.type === "unplayable" || m.type === "playback")).toEqual([]);
  });

  it("[QUEUE-09] with something queued the card counts down and, when nobody stays, the room moves to the next video", async () => {
    const { body, a } = await roomWithBrokenVideo(true);
    send(a, { type: "player", state: "error", videoId: A, code: 100 });
    const u = await a.nextOf("unplayable");
    expect(u.unplayable!.skipInMs).toBeGreaterThan(3000);
    await runInDurableObject(stubFor(body.roomId), (_i, state) => {
      state.storage.sql.exec("UPDATE deadlines SET at = 1 WHERE kind = 'skip'");
    });
    await runDurableObjectAlarm(stubFor(body.roomId));
    expect((await a.nextOf("unplayable")).unplayable).toBeNull();
    expect((await a.nextOf("queue")).queue).toEqual([]);
    expect((await a.nextOf("playback")).playback).toMatchObject({ videoId: B }); // starts once players are ready (PB-04)
  });

  it("[QUEUE-09] pressing Stay cancels the skip: the alarm no longer moves the room", async () => {
    const { body, a, b } = await roomWithBrokenVideo(true);
    send(a, { type: "player", state: "error", videoId: A, code: 100 });
    await a.nextOf("unplayable");
    send(b, { type: "stay" });
    expect((await a.nextOf("unplayable")).unplayable!.skipInMs).toBeNull();
    expect((await deadlines(body.roomId)).some((d) => d.kind === "skip")).toBe(false);
    a.drain();
    await runDurableObjectAlarm(stubFor(body.roomId));
    await sleep(100);
    expect(a.drain().filter((m) => m.type === "playback")).toEqual([]);
  });

  it("[PLY-09] loading a new video clears the card", async () => {
    const { a } = await roomWithBrokenVideo(false);
    send(a, { type: "player", state: "error", videoId: A, code: 2 });
    await a.nextOf("unplayable");
    send(a, { type: "cmd", cmd: { name: "load", videoId: B } });
    expect((await a.nextOf("unplayable")).unplayable).toBeNull();
  });
});
