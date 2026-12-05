import { beforeEach, describe, expect, it } from "vitest";
import { metadata } from "../../worker/metadata";
import { QUEUE_LIMIT, addItem, moveItem, nextIndex, orderedQueue, removeItem, setVote, takeItem } from "../../shared/queue";
import type { QueueItem } from "../../shared/protocol";
import { createRoom, join, sleep } from "./helpers";

const A = "aaaaaaaaaaa", B = "bbbbbbbbbbb", C = "ccccccccccc";
const by = { userId: "u", name: "Sam" };
const item = (id: string, videoId = A): QueueItem => ({ id, videoId, title: videoId, addedBy: by, votes: [] });
const ids = (q: QueueItem[]) => q.map((i) => i.id);

describe("queue (pure)", () => {
  it("[QUEUE-03] adding the same video again makes a second item and flags it as a duplicate", () => {
    const first = addItem([], item("item-0001"));
    expect(first).toMatchObject({ ok: true, duplicate: false });
    const second = addItem((first as { queue: QueueItem[] }).queue, item("item-0002"));
    expect(second).toMatchObject({ ok: true, duplicate: true });
    expect(ids((second as { queue: QueueItem[] }).queue)).toEqual(["item-0001", "item-0002"]);
  });

  it("[QUEUE-03] a retried send of the same item id changes nothing", () => {
    const q = [item("item-0001")];
    const again = addItem(q, item("item-0001"));
    expect(again).toMatchObject({ ok: true });
    expect((again as { queue: QueueItem[] }).queue).toHaveLength(1);
  });

  it("[QUEUE-11] the 201st item is rejected with a message", () => {
    let q: QueueItem[] = [];
    for (let i = 0; i < QUEUE_LIMIT; i++) q = (addItem(q, item(`item-${String(i).padStart(4, "0")}`)) as { queue: QueueItem[] }).queue;
    const res = addItem(q, item("item-over-limit"));
    expect(res.ok).toBe(false);
    expect((res as { reason: string }).reason).toMatch(/full/);
  });

  it("[QUEUE-07] moves use ids: two reorders in a row land where each asked, and an id that vanished is a no-op", () => {
    const q = [item("item-aaaa"), item("item-bbbb", B), item("item-cccc", C)];
    const afterFirst = moveItem(q, "item-cccc", "item-aaaa"); // c before a
    expect(ids(afterFirst)).toEqual(["item-cccc", "item-aaaa", "item-bbbb"]);
    // a second person, who still saw the old list, moves b before a: it follows the ids, not the old indexes
    expect(ids(moveItem(afterFirst, "item-bbbb", "item-aaaa"))).toEqual(["item-cccc", "item-bbbb", "item-aaaa"]);
    expect(ids(moveItem(afterFirst, "item-aaaa", null))).toEqual(["item-cccc", "item-bbbb", "item-aaaa"]);
    expect(moveItem(afterFirst, "item-gone", "item-aaaa")).toBe(afterFirst);
    expect(moveItem(afterFirst, "item-aaaa", "item-gone")).toBe(afterFirst);
  });

  it("[QUEUE-08] removing and taking only edit the upcoming list", () => {
    const q = [item("item-aaaa"), item("item-bbbb", B)];
    expect(ids(removeItem(q, "item-aaaa"))).toEqual(["item-bbbb"]);
    expect(takeItem(q)?.item.id).toBe("item-aaaa");
    expect(takeItem([])).toBeNull();
  });
});

describe("queue (room)", () => {
  beforeEach(() => {
    metadata.fetchMeta = async () => null; // never touch the network from tests
  });
  async function setup() {
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ann");
    return { a };
  }
  const add = (id: string, videoId: string) => JSON.stringify({ type: "queue.add", id, videoId });
  const send = (a: { ws: WebSocket | null }, m: object | string) => a.ws!.send(typeof m === "string" ? m : JSON.stringify(m));

  it("[QUEUE-01][QUEUE-08] a new room starts with an empty queue, and removing an item broadcasts the new list", async () => {
    const { a } = await setup();
    expect(a.welcome.queue).toEqual([]);
    send(a, add("item-room-1", A));
    expect((await a.nextOf("queue")).queue.map((i) => i.id)).toEqual(["item-room-1"]);
    send(a, { type: "queue.remove", itemId: "item-room-1" });
    expect((await a.nextOf("queue")).queue).toEqual([]);
  });

  it("[QUEUE-03] a duplicate add tells the adder", async () => {
    const { a } = await setup();
    send(a, add("item-dup-1", A));
    await a.nextOf("queue");
    send(a, add("item-dup-2", A));
    expect((await a.nextOf("notice")).text).toMatch(/Already in the queue/);
  });

  it("[PB-06] when the video ends, the next queued video loads and plays, and the queue shrinks", async () => {
    const { a } = await setup();
    send(a, { type: "cmd", cmd: { name: "load", videoId: A } });
    await a.nextOf("playback");
    send(a, add("item-next-1", B));
    await a.nextOf("queue");
    send(a, { type: "player", state: "ready", videoId: A, duration: 5 });
    await sleep(100);
    send(a, { type: "cmd", cmd: { name: "seek", pos: 5 } });
    await a.nextOf("playback");
    send(a, { type: "player", state: "ended", videoId: A });
    expect((await a.nextOf("queue")).queue).toEqual([]);
    const pb = await a.nextOf("playback");
    // Ann's player had reported, so the new video waits for her player to load it (PB-04) ...
    expect(pb.playback).toMatchObject({ videoId: B, status: "paused", cause: "auto-wait" });
    send(a, { type: "player", state: "ready", videoId: B });
    expect((await a.nextOf("playback")).playback).toMatchObject({ videoId: B, status: "playing" }); // ... then plays
  });

  it("[QUEUE-08] Play now loads that item for everyone and takes it out of the list", async () => {
    const { a } = await setup();
    send(a, add("item-now-01", C));
    await a.nextOf("queue");
    send(a, { type: "queue.playNow", itemId: "item-now-01" });
    expect((await a.nextOf("queue")).queue).toEqual([]);
    const pb = await a.nextOf("playback");
    expect(pb.playback).toMatchObject({ videoId: C, status: "playing" });
  });
});

describe("queue ordering (pure)", () => {
  const voted = (id: string, votes: string[]): QueueItem => ({ ...item(id, id.slice(-1).repeat(11)), votes });
  it("[QUEUE-10] vote mode picks the most votes; a tie goes to the earliest added; manual ignores votes", () => {
    const q = [voted("item-aaaa", ["u1"]), voted("item-bbbb", ["u1", "u2"]), voted("item-cccc", ["u1", "u2"])];
    expect(nextIndex(q, "vote")).toBe(1); // b and c tie on two votes: b was added first
    expect(nextIndex(q, "manual")).toBe(0);
    expect(nextIndex([], "vote")).toBe(-1);
    expect(ids(orderedQueue(q, "vote"))).toEqual(["item-bbbb", "item-cccc", "item-aaaa"]);
    expect(ids(orderedQueue(q, "manual"))).toEqual(["item-aaaa", "item-bbbb", "item-cccc"]);
  });
  it("[QUEUE-10] a vote is per person per item, and unknown items change nothing", () => {
    const q = [voted("item-aaaa", [])];
    const once = setVote(q, "item-aaaa", "u1", true);
    expect(once[0]!.votes).toEqual(["u1"]);
    expect(setVote(once, "item-aaaa", "u1", true)).toBe(once);
    expect(setVote(once, "item-aaaa", "u1", false)[0]!.votes).toEqual([]);
    expect(setVote(q, "item-gone", "u1", true)).toBe(q);
  });
});
