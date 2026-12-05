import { beforeEach, describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "../../shared/protocol";
import { metadata } from "../../worker/metadata";
import { connect, createRoom, join, sleep } from "./helpers";

const A = "aaaaaaaaaaa", B = "bbbbbbbbbbb";
const send = (c: { ws: WebSocket | null }, msg: object) => c.ws!.send(JSON.stringify(msg));

/** Two people watching A, both with a ready player, room playing. */
async function watching() {
  const { body } = await createRoom();
  const ann = await join(body.roomId, "Ann");
  const bo = await join(body.roomId, "Bo");
  send(ann, { type: "cmd", cmd: { name: "load", videoId: A } });
  await ann.nextOf("playback");
  send(ann, { type: "player", state: "ready", videoId: A, duration: 600 });
  send(bo, { type: "player", state: "ready", videoId: A });
  await sleep(60);
  ann.drain();
  bo.drain();
  return { body, ann, bo };
}

describe("wait for everyone", () => {
  beforeEach(() => {
    metadata.fetchMeta = async () => null;
  });

  it("[PB-07] someone buffering pauses the room with cause auto-wait and says who we wait for", async () => {
    const { ann, bo } = await watching();
    send(bo, { type: "player", state: "buffering" });
    const pb = await ann.nextOf("playback");
    expect(pb.playback).toMatchObject({ status: "paused", cause: "auto-wait" });
    expect((await ann.nextOf("system")).text).toBe("Waiting for Bo…");
    expect((await ann.nextOf("waiting")).names).toEqual(["Bo"]);
  });

  it("[PB-08] when they are ready again the room resumes from the same position", async () => {
    const { ann, bo } = await watching();
    send(bo, { type: "player", state: "buffering" });
    const paused = await ann.nextOf("playback");
    await sleep(120); // time spent waiting must not move the video
    send(bo, { type: "player", state: "playing" });
    const resumed = await ann.nextOf("playback");
    expect(resumed.playback).toMatchObject({ status: "playing", cause: "play" });
    expect(resumed.playback.posAtRef).toBe(paused.playback.posAtRef);
    expect((await ann.nextOf("waiting")).names).toEqual([]);
  });

  it("[PB-08] a manual pause is never resumed by the wait, even if the pause happened during it", async () => {
    const { ann, bo } = await watching();
    send(bo, { type: "player", state: "buffering" });
    await ann.nextOf("playback");
    send(ann, { type: "cmd", cmd: { name: "pause" } }); // pause while waiting: now a real pause
    expect((await ann.nextOf("playback")).playback.cause).toBe("pause");
    ann.drain();
    send(bo, { type: "player", state: "playing" });
    await sleep(150);
    expect(ann.drain().filter((m) => m.type === "playback")).toEqual([]);
  });

  it("[SYNC-10][PB-11] Play anyway during the wait resumes at once, says so, and the waiters stop blocking", async () => {
    const { ann, bo } = await watching();
    send(bo, { type: "player", state: "buffering" });
    await ann.nextOf("playback");
    ann.drain();
    send(ann, { type: "cmd", cmd: { name: "play" } });
    expect((await ann.nextOf("playback")).playback.status).toBe("playing");
    expect((await ann.nextOf("system")).text).toBe("Ann skipped the wait");
    await sleep(100);
    expect(ann.drain().filter((m) => m.type === "waiting" && m.names.length > 0)).toEqual([]);
  });

  it("[PB-04] loading a different video starts paused and plays only once every player is ready", async () => {
    const { ann, bo } = await watching();
    send(ann, { type: "cmd", cmd: { name: "load", videoId: B } });
    const loaded = await bo.nextOf("playback");
    expect(loaded.playback).toMatchObject({ videoId: B, status: "paused", cause: "auto-wait", posAtRef: 0 });
    ann.drain();
    send(ann, { type: "player", state: "ready", videoId: B });
    await sleep(100);
    expect(bo.drain().filter((m) => m.type === "playback")).toEqual([]); // Bo is still loading
    send(bo, { type: "player", state: "ready", videoId: B });
    const go = await bo.nextOf("playback");
    expect(go.playback).toMatchObject({ videoId: B, status: "playing", posAtRef: 0 });
  });

  it("[MEM-02] a member who leaves while we wait for them stops blocking", async () => {
    const { ann, bo } = await watching();
    send(bo, { type: "player", state: "buffering" });
    await ann.nextOf("playback");
    bo.ws!.close(1000);
    expect((await ann.nextOf("playback")).playback.status).toBe("playing");
  });

  it("[PB-08] turning the setting off while waiting resumes the room", async () => {
    const { body } = await createRoom();
    const owner = await connect(body.roomId);
    owner.ws!.send(JSON.stringify({ type: "hello", v: PROTOCOL_VERSION, name: "Owner", clientId: "client-owner-12345", ownerToken: body.ownerToken }));
    await owner.nextOf("welcome");
    const bo = await join(body.roomId, "Bo");
    send(owner, { type: "cmd", cmd: { name: "load", videoId: A } });
    await owner.nextOf("playback");
    send(bo, { type: "player", state: "ready", videoId: A });
    send(bo, { type: "player", state: "buffering" });
    await owner.nextOf("playback"); // auto-wait
    send(owner, { type: "settings.update", settings: { waitForEveryone: false } });
    const pb = await owner.nextOf("playback");
    expect(pb.playback.status).toBe("playing");
  });

  it("[MEM-05][PB-07] a hidden tab that reported ready does not block", async () => {
    const { ann, bo } = await watching();
    send(bo, { type: "player", state: "ready" }); // what the client sends when its tab goes hidden (MEM-05)
    await sleep(100);
    expect(ann.drain().filter((m) => m.type === "playback")).toEqual([]);
  });
});

describe("undo seek (room)", () => {
  it("[PB-09] anyone can undo the latest seek: everyone gets the old position; a later change makes undo fail for the sender only", async () => {
    const { ann, bo } = await watching();
    send(ann, { type: "cmd", cmd: { name: "seek", pos: 400 } });
    const seek = await bo.nextOf("playback");
    expect(seek.playback.lastSeek?.seq).toBe(seek.playback.seq);
    await ann.nextOf("playback"); // Ann's own copy of the seek
    send(bo, { type: "cmd", cmd: { name: "undoSeek" } });
    const back = await ann.nextOf("playback");
    expect(back.playback.posAtRef).toBeLessThan(60);
    expect((await ann.nextOf("system")).text).toMatch(/Bo undid the seek/);
    // now a new seek, then someone pauses: the undo is no longer valid
    send(ann, { type: "cmd", cmd: { name: "seek", pos: 200 } });
    await bo.nextOf("playback");
    send(ann, { type: "cmd", cmd: { name: "pause" } });
    await bo.nextOf("playback");
    await sleep(150); // let every copy of the seek and the pause arrive before looking for new traffic
    ann.drain();
    bo.drain();
    send(bo, { type: "cmd", cmd: { name: "undoSeek" } });
    expect((await bo.nextOf("error")).message).toMatch(/Something else changed/);
    await sleep(80);
    expect(ann.drain().filter((m) => m.type === "playback")).toEqual([]);
  });
});

describe("ad suspected (room)", () => {
  it("[PLY-11] a member whose player shows an ad holds the room like buffering, and it resumes when they report playing", async () => {
    const { ann, bo } = await watching();
    send(bo, { type: "player", state: "ad-suspected" });
    expect((await ann.nextOf("playback")).playback).toMatchObject({ status: "paused", cause: "auto-wait" });
    expect((await ann.nextOf("waiting")).names).toEqual(["Bo"]);
    send(bo, { type: "player", state: "playing" });
    expect((await ann.nextOf("playback")).playback.status).toBe("playing");
  });
});
