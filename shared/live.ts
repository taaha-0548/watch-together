/**
 * @state LIVE-07 — `getDuration()` on a live stream is the time since it started, but some streams return 0.
 * Fall back to `actualStartTime` from the Data API. Null when neither is known.
 */
export function liveEdgeSeconds(duration: number, startedAtMs: number | null, nowMs: number): number | null {
  if (duration > 0) return duration;
  if (startedAtMs !== null && nowMs > startedAtMs) return (nowMs - startedAtMs) / 1000;
  return null;
}

/**
 * @state LIVE-04 — position sync for live streams with a DVR window is OFF. A live stream has no shared position, so the room
 * does not sync it; this flips only after the spec's section 10.1 experiment passes on a real DVR stream.
 */
export const LIVE_DVR_SYNC = false;
