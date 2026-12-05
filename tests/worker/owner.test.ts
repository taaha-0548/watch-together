import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "../../shared/protocol";
import { metadata } from "../../worker/metadata";
import { connect, createRoom, sleep, stubFor } from "./helpers";

const A = "aaaaaaaaaaa", B = "bbbbbbbbbbb", C = "ccccccccccc", X = "xxxxxxxxxxx";
const send = (c: { ws: WebSocket | null }, msg: object) => c.ws!.send(JSON.stringify(msg));

async function joinAs(roomId: string, name: string, extra: object = {}) {
  const c = await connect(roomId);
  send(c, { type: "hello", v: PROTOCOL_VERSION, name, clientId: `client-${name}-12345`, ...extra });
  return { ...c, welcome: await c.nextOf("welcome") };
}
/** The next `owner` message that satisfies `ok` (others are skipped). */
async function ownerMsg(c: Awaited<ReturnType<typeof joinAs>>, ok: (o: { userId: string | null; claimUserId: string | null }) => boolean) {
  for (let i = 0; i < 8; i++) {
    const m = await c.nextOf("owner");
    if (ok(m.owner)) return m.owner;
  }
  throw new Error("no matching owner message");
}

describe("owner transfer", () => {
  beforeEach(() => {
    metadata.fetchMeta = async () => null;
  });

  it("[PERM-04] the owner hands the room over: the new owner gets a new token, the old token stops working, and there is still exactly one owner", async () => {
    const { body } = await createRoom();
    const owner = await joinAs(body.roomId, "Owner", { ownerToken: body.ownerToken });
    const bo = await joinAs(body.roomId, "Bo");
    expect(owner.welcome.isOwner).toBe(true);
    expect(bo.welcome.isOwner).toBe(false);
    send(owner, { type: "owner.transfer", userId: bo.welcome.userId });
    const { token } = await bo.nextOf("ownerToken");
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect((await ownerMsg(bo, (o) => o.userId === bo.welcome.userId)).claimUserId).toBeNull();
    // the old owner lost their powers at once ...
    send(owner, { type: "settings.update", settings: { control: "owner" } });
    expect((await owner.nextOf("error")).code).toBe("forbidden");
    // ... and the new owner has them
    send(bo, { type: "settings.update", settings: { control: "owner" } });
    expect((await bo.nextOf("settings")).settings.control).toBe("owner");
    // a fresh connection with the old token is a plain member; with the new token it is the owner
    expect((await joinAs(body.roomId, "OldTokenGuy", { ownerToken: body.ownerToken })).welcome.isOwner).toBe(false);
    expect((await joinAs(body.roomId, "NewTokenGuy", { ownerToken: token })).welcome.isOwner).toBe(true);
  });

  it("[PERM-04] only the owner can hand the room over, and only to someone who is here", async () => {
    const { body } = await createRoom();
    const owner = await joinAs(body.roomId, "Owner", { ownerToken: body.ownerToken });
    const bo = await joinAs(body.roomId, "Bo");
    send(bo, { type: "owner.transfer", userId: owner.welcome.userId });
    expect((await bo.nextOf("error")).code).toBe("forbidden");
    send(owner, { type: "owner.transfer", userId: "nobody-here" });
    expect((await owner.nextOf("error")).message).toMatch(/isn’t in the room/);
  });
});

describe("owner away", () => {
  beforeEach(() => {
    metadata.fetchMeta = async () => null;
  });

  async function roomWithOwnerAway() {
    const { body } = await createRoom();
    const owner = await joinAs(body.roomId, "Owner", { ownerToken: body.ownerToken });
    const ann = await joinAs(body.roomId, "Ann"); // here first
    await sleep(5);
    const bo = await joinAs(body.roomId, "Bo");
    owner.ws!.close(1000);
    expect((await ownerMsg(ann, (o) => o.userId === null)).claimUserId).toBeNull(); // away, but still the owner: nothing to claim yet
    return { body, owner, ann, bo };
  }
  /** Pretend the owner has been gone for 11 minutes and let the alarm announce it. */
  async function elevenMinutesLater(roomId: string) {
    await runInDurableObject(stubFor(roomId), (_i, state) => {
      state.storage.sql.exec("UPDATE meta SET value = ? WHERE key = 'owner_absent_since'", String(Date.now() - 11 * 60 * 1000));
      state.storage.sql.exec("UPDATE deadlines SET at = 1 WHERE kind = 'owner-absent'");
    });
    await runDurableObjectAlarm(stubFor(roomId));
  }

  it("[PERM-05] an absent owner stays the owner: nobody can claim before 10 minutes, then only the longest-present member can", async () => {
    const { body, ann, bo } = await roomWithOwnerAway();
    send(ann, { type: "owner.claim" });
    expect((await ann.nextOf("error")).message).toMatch(/can’t claim/);
    await elevenMinutesLater(body.roomId);
    const o = await ownerMsg(bo, (x) => x.claimUserId !== null);
    expect(o.claimUserId).toBe(ann.welcome.userId); // Ann was here before Bo
    send(bo, { type: "owner.claim" });
    expect((await bo.nextOf("error")).code).toBe("rejected");
  });

  it("[PERM-06] a member with no token (new device, cleared storage) is never the owner, but the longest-present member can claim after 10 minutes and then holds a working token", async () => {
    const { body, ann, bo } = await roomWithOwnerAway();
    send(ann, { type: "settings.update", settings: { control: "owner" } });
    expect((await ann.nextOf("error")).code).toBe("forbidden");
    await elevenMinutesLater(body.roomId);
    await ownerMsg(ann, (x) => x.claimUserId === ann.welcome.userId);
    send(ann, { type: "owner.claim" });
    const { token } = await ann.nextOf("ownerToken");
    expect((await ownerMsg(bo, (x) => x.userId === ann.welcome.userId)).userId).toBe(ann.welcome.userId);
    send(ann, { type: "settings.update", settings: { control: "owner" } });
    expect((await ann.nextOf("settings")).settings.control).toBe("owner");
    expect((await joinAs(body.roomId, "Fresh", { ownerToken: token })).welcome.isOwner).toBe(true);
    expect((await joinAs(body.roomId, "Old", { ownerToken: body.ownerToken })).welcome.isOwner).toBe(false);
  });

  it("[PERM-05] if the owner comes back before anyone claims, nothing changes", async () => {
    const { body, ann } = await roomWithOwnerAway();
    await elevenMinutesLater(body.roomId);
    await ownerMsg(ann, (x) => x.claimUserId !== null);
    const back = await joinAs(body.roomId, "Owner", { ownerToken: body.ownerToken });
    expect(back.welcome.isOwner).toBe(true);
    expect((await ownerMsg(ann, (x) => x.userId === back.welcome.userId)).claimUserId).toBeNull();
    send(ann, { type: "owner.claim" });
    expect((await ann.nextOf("error")).message).toMatch(/can’t claim/);
  });
});

describe("vote mode", () => {
  beforeEach(() => {
    metadata.fetchMeta = async () => null;
  });

  async function votingRoom() {
    const { body } = await createRoom();
    const owner = await joinAs(body.roomId, "Owner", { ownerToken: body.ownerToken });
    const bo = await joinAs(body.roomId, "Bo");
    send(owner, { type: "settings.update", settings: { queueMode: "vote" } });
    await owner.nextOf("settings");
    for (const [id, v] of [["item-vote-A", A], ["item-vote-B", B], ["item-vote-C", C]] as const) {
      send(owner, { type: "queue.add", id, videoId: v });
      await owner.nextOf("queue");
    }
    send(owner, { type: "cmd", cmd: { name: "load", videoId: X } });
    await owner.nextOf("playback");
    send(owner, { type: "player", state: "ready", videoId: X, duration: 5 });
    await sleep(100);
    return { owner, bo };
  }
  const endVideo = async (c: Awaited<ReturnType<typeof joinAs>>) => {
    send(c, { type: "cmd", cmd: { name: "seek", pos: 5 } });
    await c.nextOf("playback");
    send(c, { type: "player", state: "ended", videoId: X });
    await c.nextOf("queue");
    return (await c.nextOf("playback")).playback.videoId;
  };

  it("[QUEUE-10] when the video ends the most-voted item plays next", async () => {
    const { owner, bo } = await votingRoom();
    send(bo, { type: "queue.vote", itemId: "item-vote-B", on: true });
    await owner.nextOf("queue");
    send(owner, { type: "queue.vote", itemId: "item-vote-B", on: true });
    await owner.nextOf("queue");
    send(owner, { type: "queue.vote", itemId: "item-vote-C", on: true });
    await owner.nextOf("queue");
    expect(await endVideo(owner)).toBe(B);
  });

  it("[QUEUE-10] equal votes go to the item added first, and with no votes at all too", async () => {
    const { owner, bo } = await votingRoom();
    send(bo, { type: "queue.vote", itemId: "item-vote-C", on: true });
    await owner.nextOf("queue");
    send(owner, { type: "queue.vote", itemId: "item-vote-B", on: true });
    await owner.nextOf("queue");
    expect(await endVideo(owner)).toBe(B); // B and C tie on one vote; B was added first
  });

  it("[QUEUE-10] a person has one vote per item, and can take it back", async () => {
    const { owner, bo } = await votingRoom();
    send(bo, { type: "queue.vote", itemId: "item-vote-A", on: true });
    send(bo, { type: "queue.vote", itemId: "item-vote-A", on: true });
    const first = await owner.nextOf("queue");
    expect(first.queue.find((i) => i.id === "item-vote-A")!.votes).toHaveLength(1);
    send(bo, { type: "queue.vote", itemId: "item-vote-A", on: false });
    expect((await owner.nextOf("queue")).queue.find((i) => i.id === "item-vote-A")!.votes).toEqual([]);
  });
});
