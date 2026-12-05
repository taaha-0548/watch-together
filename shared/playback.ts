import type { CmdBody, Playback } from "./protocol";
import { expectedPosition, formatTime } from "./sync-math";

export const MIN_RATE = 0.25;
export const MAX_RATE = 2;

export function initialPlayback(now: number): Playback {
  return {
    videoId: null,
    kind: "vod",
    status: "paused",
    posAtRef: 0,
    refServerTime: now,
    rate: 1,
    seq: 0,
    setBy: null,
    cause: "pause",
    duration: null,
    lastSeek: null,
  };
}

export interface CmdContext {
  now: number;
  by: { userId: string; name: string };
}

export type ReduceResult =
  | { ok: true; changed: boolean; playback: Playback; system: string | null }
  | { ok: false; reason: string };

const bump = (pb: Playback, patch: Partial<Playback>, ctx: CmdContext): Playback => ({
  ...pb,
  ...patch,
  seq: pb.seq + 1,
  setBy: ctx.by,
});

/**
 * Pure server-side playback transition. The Durable Object calls this once per
 * command, in arrival order (PB-10: last arrival wins; each applied change gets its own seq).
 */
export function reducePlayback(pb: Playback, cmd: CmdBody, ctx: CmdContext): ReduceResult {
  const here = expectedPosition(pb, ctx.now);
  const who = ctx.by.name;

  switch (cmd.name) {
    case "play": {
      // @state PB-01 — paused -> playing from the *current computed* position.
      if (pb.status === "playing") return { ok: true, changed: false, playback: pb, system: null };
      if (!pb.videoId) return { ok: false, reason: "Nothing is loaded yet" };
      const next = bump(pb, { status: "playing", posAtRef: here, refServerTime: ctx.now, cause: "play" }, ctx);
      return { ok: true, changed: true, playback: next, system: `${who} played at ${formatTime(here)}` };
    }
    case "pause": {
      // @state PB-02 — position frozen at the server-receipt time.
      if (pb.status === "paused") return { ok: true, changed: false, playback: pb, system: null };
      const next = bump(pb, { status: "paused", posAtRef: here, refServerTime: ctx.now, cause: "pause" }, ctx);
      return { ok: true, changed: true, playback: next, system: `${who} paused at ${formatTime(here)}` };
    }
    case "seek": {
      // @state PB-03 — 0 <= pos <= duration (clamped when the duration is known); previous pos kept for Undo.
      if (!pb.videoId) return { ok: false, reason: "Nothing is loaded yet" };
      if (!Number.isFinite(cmd.pos) || cmd.pos < 0) return { ok: false, reason: "Invalid position" };
      const pos = pb.duration !== null ? Math.min(cmd.pos, pb.duration) : cmd.pos;
      const next = bump(
        pb,
        { posAtRef: pos, refServerTime: ctx.now, cause: "seek", lastSeek: { fromPos: here, seq: pb.seq + 1, at: ctx.now } },
        ctx,
      );
      return { ok: true, changed: true, playback: next, system: `${who} jumped to ${formatTime(pos)}` };
    }
    case "rate": {
      // @state PB-05 — room-wide rate: rebase the reference point at now, then change the rate.
      if (!Number.isFinite(cmd.r) || cmd.r < MIN_RATE || cmd.r > MAX_RATE) return { ok: false, reason: "Unsupported speed" };
      if (cmd.r === pb.rate) return { ok: true, changed: false, playback: pb, system: null };
      const next = bump(pb, { rate: cmd.r, posAtRef: here, refServerTime: ctx.now, cause: "rate" }, ctx);
      return { ok: true, changed: true, playback: next, system: `${who} set the speed to ${cmd.r}×` };
    }
    case "load": {
      // Phase 2: "Wait for everyone" does not exist yet, so a load starts playing at once.
      // The PB-04 / PB-11 waiting branches arrive in Phase 4 and those IDs are claimed then.
      const start = cmd.startAt ?? 0;
      const next = bump(
        pb,
        {
          videoId: cmd.videoId,
          kind: "vod",
          status: "playing",
          posAtRef: start,
          refServerTime: ctx.now,
          rate: 1,
          cause: "load",
          duration: null,
          lastSeek: null,
        },
        ctx,
      );
      return { ok: true, changed: true, playback: next, system: `${who} loaded a new video` };
    }
  }
}

/** ROOM-04: freeze a playing room at its computed position (no state change when already paused). */
export function freezePlayback(pb: Playback, now: number): Playback {
  if (pb.status === "paused") return pb;
  return { ...pb, status: "paused", posAtRef: expectedPosition(pb, now), refServerTime: now, cause: "pause", seq: pb.seq + 1 };
}
