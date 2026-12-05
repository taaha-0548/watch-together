import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { liveEdgeSeconds } from "../../shared/live";
import { detector, metadata, parseVideoDetails, type VideoDetails } from "../../worker/metadata";
import { createRoom, join, sleep, stubFor } from "./helpers";

const V = "aaaaaaaaaaa";
const send = (c: { ws: WebSocket | null }, msg: object) => c.ws!.send(JSON.stringify(msg));
const realFetch = detector.fetchDetails;
const live: VideoDetails = { live: "live", startedAt: 1_700_000_000_000, scheduledAt: null };
const none: VideoDetails = { live: "none", startedAt: null, scheduledAt: null };
const upcoming: VideoDetails = { live: "upcoming", startedAt: null, scheduledAt: 1_900_000_000_000 };

/** The next videoInfo that carries information (a load first sends a null that clears the old one). */
async function info(c: Awaited<ReturnType<typeof join>>) {
  for (;;) {
    const m = await c.nextOf("videoInfo");
    if (m.info) return m.info;
  }
}

describe("live detection (pure)", () => {
  it("[LIVE-03][LIVE-05] the Data API response tells live, upcoming and ordinary videos apart", () => {
    const item = (c: string, d: object = {}) => ({ items: [{ snippet: { liveBroadcastContent: c }, liveStreamingDetails: d }] });
    expect(parseVideoDetails(item("live", { actualStartTime: "2026-01-01T10:00:00Z" }))).toMatchObject({ live: "live", startedAt: Date.parse("2026-01-01T10:00:00Z") });
    expect(parseVideoDetails(item("upcoming", { scheduledStartTime: "2026-02-01T10:00:00Z" }))).toMatchObject({ live: "upcoming", scheduledAt: Date.parse("2026-02-01T10:00:00Z") });
    expect(parseVideoDetails(item("none"))).toMatchObject({ live: "none", startedAt: null });
    expect(parseVideoDetails({ items: [] })).toBeNull();
    expect(parseVideoDetails(null)).toBeNull();
  });

  it("[LIVE-07] when getDuration() is 0 the live edge comes from the stream's start time", () => {
    expect(liveEdgeSeconds(5400, null, 0)).toBe(5400);
    expect(liveEdgeSeconds(0, 1_000_000, 1_000_000 + 3_600_000)).toBe(3600);
    expect(liveEdgeSeconds(0, null, 5)).toBeNull();
  });
});

describe("live detection (room)", () => {
  beforeEach(() => {
    metadata.fetchMeta = async () => null;
  });
  afterEach(() => {
    detector.fetchDetails = realFetch;
  });

  it("[LIVE-01] until detection answers the video is an ordinary one", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    detector.fetchDetails = async () => {
      await gate;
      return live;
    };
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ann");
    send(a, { type: "cmd", cmd: { name: "load", videoId: V } });
    expect((await a.nextOf("playback")).playback.kind).toBe("vod");
    release();
    expect((await info(a)).kind).toBe("live");
  });

  it("[LIVE-02] with no key at all the video stays ordinary and nobody is shown a warning (the check is simply not configured)", async () => {
    detector.fetchDetails = async () => null;
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ann");
    send(a, { type: "cmd", cmd: { name: "load", videoId: V } });
    expect(await info(a)).toMatchObject({ check: "no-key", kind: "vod" });
  });

  it("[LIVE-02] with a key but no answer (quota, network) the video stays ordinary and the room is told the check failed", async () => {
    detector.fetchDetails = async () => null;
    const { body } = await createRoom();
    await runInDurableObject(stubFor(body.roomId), (inst) => {
      const o = inst as unknown as { env: Record<string, unknown> };
      o.env = { ...o.env, YOUTUBE_API_KEY: "test-key" };
    });
    const a = await join(body.roomId, "Ann");
    send(a, { type: "cmd", cmd: { name: "load", videoId: V } });
    expect(await info(a)).toMatchObject({ check: "failed", kind: "vod" });
    a.drain();
    await sleep(60);
    expect(a.drain().filter((m) => m.type === "playback")).toEqual([]);
  });

  it("[LIVE-03] a live stream has no shared position: the room is marked live and Wait for everyone never pauses it", async () => {
    detector.fetchDetails = async () => live;
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ann");
    const b = await join(body.roomId, "Bo");
    send(a, { type: "cmd", cmd: { name: "load", videoId: V } });
    expect((await info(a)).kind).toBe("live");
    a.drain();
    send(b, { type: "player", state: "ready", videoId: V });
    send(b, { type: "player", state: "buffering" });
    await sleep(120);
    expect(a.drain().filter((m) => m.type === "playback" && m.playback.status === "paused")).toEqual([]);
    const late = await join(body.roomId, "Cy");
    expect(late.welcome.playback.kind).toBe("live");
    expect(late.welcome.videoInfo?.kind).toBe("live");
  });

  it("[LIVE-05] an upcoming stream shows its start time, has no sync, and is checked again until it goes live", async () => {
    detector.fetchDetails = async () => upcoming;
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ann");
    send(a, { type: "cmd", cmd: { name: "load", videoId: V } });
    expect(await info(a)).toMatchObject({ kind: "upcoming", scheduledAt: upcoming.scheduledAt });
    const due = await runInDurableObject(stubFor(body.roomId), (_i, state) => {
      state.storage.sql.exec("UPDATE deadlines SET at = 1 WHERE kind = 'live-recheck'");
      return state.storage.sql.exec("SELECT kind FROM deadlines WHERE kind = 'live-recheck'").toArray().length;
    });
    expect(due).toBe(1);
    detector.fetchDetails = async () => live; // it started
    await runDurableObjectAlarm(stubFor(body.roomId));
    expect((await info(a)).kind).toBe("live");
  });

  it("[LIVE-06] when the stream ends the room looks it up again and, if it is now a recording, syncs it like a normal video", async () => {
    detector.fetchDetails = async () => live;
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ann");
    send(a, { type: "cmd", cmd: { name: "load", videoId: V } });
    await info(a);
    detector.fetchDetails = async () => none;
    send(a, { type: "player", state: "ended", videoId: V });
    const pb = (await a.nextOf("playback")).playback; // the room is told first, then the info
    expect(pb).toMatchObject({ kind: "vod", status: "paused", posAtRef: 0 });
    expect((await info(a)).kind).toBe("vod");
  });
});
