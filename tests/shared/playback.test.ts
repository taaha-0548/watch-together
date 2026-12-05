import { describe, expect, it } from "vitest";
import { freezePlayback, initialPlayback, reducePlayback } from "../../shared/playback";
import type { CmdBody, Playback } from "../../shared/protocol";

const sam = { userId: "u1", name: "Sam" };
const apply = (pb: Playback, cmd: CmdBody, now: number) => {
  const r = reducePlayback(pb, cmd, { now, by: sam });
  if (!r.ok) throw new Error(r.reason);
  return r;
};
const loaded = (now = 1000) =>
  apply(initialPlayback(0), { name: "load", videoId: "dQw4w9WgXcQ", startAt: 30 }, now).playback;

describe("playback reducer", () => {
  it("[PB-01] play: starts from the current computed position, sets refServerTime/setBy, bumps seq", () => {
    const paused = { ...loaded(), status: "paused" as const, posAtRef: 50 };
    const r = apply(paused, { name: "play" }, 7000);
    expect(r.playback).toMatchObject({ status: "playing", posAtRef: 50, refServerTime: 7000, seq: paused.seq + 1, setBy: sam, cause: "play" });
    expect(r.system).toBe("Sam played at 0:50");
  });

  it("[PB-01] play when already playing is a no-op (no seq bump => no ping-pong); with no video it is rejected", () => {
    const pb = loaded();
    const r = apply(pb, { name: "play" }, 5000);
    expect(r.changed).toBe(false);
    expect(r.playback).toBe(pb);
    expect(reducePlayback(initialPlayback(0), { name: "play" }, { now: 1, by: sam }).ok).toBe(false);
  });

  it("[PB-02] pause: freezes the position computed at the server receipt time", () => {
    const pb = loaded(1000); // playing from 30 s at t=1000
    const r = apply(pb, { name: "pause" }, 11_000); // 10 s later
    expect(r.playback).toMatchObject({ status: "paused", posAtRef: 40, refServerTime: 11_000, cause: "pause" });
    expect(apply(r.playback, { name: "pause" }, 12_000).changed).toBe(false);
  });

  it("[PB-03] seek: keeps status, remembers the previous position for Undo, clamps to a known duration", () => {
    const pb = { ...loaded(1000), duration: 600 };
    const r = apply(pb, { name: "seek", pos: 120 }, 11_000);
    expect(r.playback).toMatchObject({ status: "playing", posAtRef: 120, refServerTime: 11_000, cause: "seek" });
    expect(r.playback.lastSeek).toEqual({ fromPos: 40, seq: pb.seq + 1, at: 11_000 });
    expect(apply(pb, { name: "seek", pos: 9999 }, 11_000).playback.posAtRef).toBe(600);
    expect(r.system).toBe("Sam jumped to 2:00");
  });

  it("[PB-03] seek rejects negative / non-finite positions and a room with no video", () => {
    expect(reducePlayback(loaded(), { name: "seek", pos: -1 }, { now: 5, by: sam }).ok).toBe(false);
    expect(reducePlayback(loaded(), { name: "seek", pos: Number.NaN }, { now: 5, by: sam }).ok).toBe(false);
    expect(reducePlayback(initialPlayback(0), { name: "seek", pos: 5 }, { now: 5, by: sam }).ok).toBe(false);
  });

  it("[PB-05] rate is room-wide: the reference point is rebased at now so the position does not jump", () => {
    const pb = loaded(1000); // 30 s at t=1000, rate 1
    const r = apply(pb, { name: "rate", r: 1.5 }, 11_000); // at 40 s
    expect(r.playback).toMatchObject({ rate: 1.5, posAtRef: 40, refServerTime: 11_000, cause: "rate" });
    expect(apply(r.playback, { name: "rate", r: 1.5 }, 12_000).changed).toBe(false);
    expect(reducePlayback(pb, { name: "rate", r: 10 }, { now: 1, by: sam }).ok).toBe(false);
  });

  it("load starts the new video from startAt, resets rate/duration/undo, and bumps seq", () => {
    const pb = { ...loaded(), rate: 1.5, duration: 600 };
    const r = apply(pb, { name: "load", videoId: "9bZkp7q19f0", startAt: 12 }, 2000);
    expect(r.playback).toMatchObject({ videoId: "9bZkp7q19f0", posAtRef: 12, rate: 1, duration: null, lastSeek: null, status: "playing", cause: "load" });
  });

  it("[ROOM-04] freezePlayback pauses a playing room at its computed position (and leaves a paused room alone)", () => {
    const pb = loaded(1000);
    const frozen = freezePlayback(pb, 61_000);
    expect(frozen).toMatchObject({ status: "paused", posAtRef: 90, refServerTime: 61_000 });
    expect(freezePlayback(frozen, 99_000)).toBe(frozen);
  });
});

describe("undo seek", () => {
  const by = { userId: "u1", name: "Ann" };
  const at = (now: number) => ({ now, by });
  const seeked = () => {
    const loaded = reducePlayback(initialPlayback(0), { name: "load", videoId: "dQw4w9WgXcQ" }, at(1000));
    if (!loaded.ok) throw new Error("load");
    const s = reducePlayback(loaded.playback, { name: "seek", pos: 300 }, at(5000));
    if (!s.ok) throw new Error("seek");
    return s.playback;
  };

  it("[PB-09] undo within 10 s goes back to where the seek started, once", () => {
    const pb = seeked();
    const undone = reducePlayback(pb, { name: "undoSeek" }, at(9000));
    expect(undone.ok && undone.playback.posAtRef).toBeCloseTo(4, 0); // it was at about 0:04 when the seek happened
    expect(undone.ok && undone.playback.lastSeek).toBeNull();
    const again = reducePlayback((undone as { playback: Playback }).playback, { name: "undoSeek" }, at(9100));
    expect(again.ok).toBe(false); // no redo/undo chain
  });

  it("[PB-09] undo after 10 s is rejected with a reason", () => {
    const r = reducePlayback(seeked(), { name: "undoSeek" }, at(5000 + 10_001));
    expect(r.ok).toBe(false);
    expect((r as { reason: string }).reason).toMatch(/too late/);
  });

  it("[PB-09] undo is rejected once anything else has changed since the seek", () => {
    const paused = reducePlayback(seeked(), { name: "pause" }, at(6000));
    if (!paused.ok) throw new Error("pause");
    const r = reducePlayback(paused.playback, { name: "undoSeek" }, at(7000));
    expect(r.ok).toBe(false);
    expect((r as { reason: string }).reason).toMatch(/Something else changed/);
  });

  it("[PB-09] with no seek on record there is nothing to undo", () => {
    expect(reducePlayback(initialPlayback(0), { name: "undoSeek" }, at(1)).ok).toBe(false);
  });
});
