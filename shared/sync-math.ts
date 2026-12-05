import type { Playback } from "./protocol";

export const DRIFT_OK_S = 0.35;
export const DRIFT_SEEK_S = 2;

type PosState = Pick<Playback, "status" | "posAtRef" | "refServerTime" | "rate"> & { duration?: number | null };

/** Where the room's playhead should be at `serverNow` (ms). Spec 4.1. */
export function expectedPosition(pb: PosState, serverNow: number): number {
  if (pb.status === "paused") return pb.posAtRef;
  const pos = Math.max(0, pb.posAtRef + ((serverNow - pb.refServerTime) / 1000) * pb.rate);
  // never past the end of the video (PB-03/PB-06): a finished video must not look like an ever-growing position
  return pb.duration ? Math.min(pos, pb.duration) : pos;
}

export type DriftAction = "none" | "nudge" | "seek";

/** drift = local - expected (seconds). Spec 4.5 / SYNC-02,04,05. */
export function classifyDrift(drift: number, playing: boolean): DriftAction {
  const a = Math.abs(drift);
  if (a < DRIFT_OK_S) return "none";
  if (!playing) return "seek"; // paused: any drift > 0.35 s is corrected by seeking
  return a > DRIFT_SEEK_S ? "seek" : "nudge";
}

/**
 * Pick a playback rate to close a small drift, or null when the player offers no
 * usable rate (caller falls back to seeking). Behind (drift<0) => faster, ahead => slower.
 */
export function nudgeRate(roomRate: number, drift: number, available: number[]): number | null {
  const target = roomRate * (drift < 0 ? 1.05 : 0.95);
  const candidates = available.filter((r) => (drift < 0 ? r > roomRate : r < roomRate));
  if (!candidates.length) return null;
  let best = candidates[0]!;
  for (const r of candidates) if (Math.abs(r - target) < Math.abs(best - target)) best = r;
  return best;
}

// ---- clock sync (spec 4.3) -------------------------------------------------
export interface PingSample {
  /** client clock when ping was sent / pong received (same monotonic clock) */
  t0: number;
  t1: number;
  /** server clock stamped in the pong */
  serverTime: number;
}

export function sampleOffset(s: PingSample): { rtt: number; offset: number } {
  const rtt = s.t1 - s.t0;
  return { rtt, offset: s.serverTime + rtt / 2 - s.t1 };
}

/** Keep the lowest-RTT sample. */
export function bestSample(samples: PingSample[]): { rtt: number; offset: number } | null {
  let best: { rtt: number; offset: number } | null = null;
  for (const s of samples) {
    const r = sampleOffset(s);
    if (r.rtt < 0) continue;
    if (!best || r.rtt < best.rtt) best = r;
  }
  return best;
}

export function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}
