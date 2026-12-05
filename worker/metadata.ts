/** Video metadata (QUEUE-04..06). oEmbed needs no API key; the Data API (durations, live flag) arrives with LIVE-*. */
export interface VideoMeta {
  title: string;
}

export const metadata = {
  /** Null on any failure: the queue keeps the videoId as the title (QUEUE-06). Swappable so tests never touch the network. */
  async fetchMeta(videoId: string): Promise<VideoMeta | null> {
    try {
      const url = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
      if (!res.ok) return null;
      return parseOEmbed(await res.json());
    } catch {
      return null;
    }
  },
};

/** Pure: pull a safe title out of an oEmbed response. */
export function parseOEmbed(json: unknown): VideoMeta | null {
  const title = (json as { title?: unknown } | null)?.title;
  if (typeof title !== "string") return null;
  const clean = title.trim().slice(0, 200);
  return clean ? { title: clean } : null;
}

export interface VideoDetails {
  live: "none" | "live" | "upcoming";
  startedAt: number | null;
  scheduledAt: number | null;
}

/** Pure: read `videos.list?part=snippet,liveStreamingDetails` (section 4.8). Null when the response has no such video. */
export function parseVideoDetails(json: unknown): VideoDetails | null {
  const item = (json as { items?: unknown[] } | null)?.items?.[0] as
    | { snippet?: { liveBroadcastContent?: string }; liveStreamingDetails?: { actualStartTime?: string; scheduledStartTime?: string } }
    | undefined;
  if (!item?.snippet) return null;
  const c = item.snippet.liveBroadcastContent;
  const ms = (s?: string) => {
    const t = s ? Date.parse(s) : NaN;
    return Number.isFinite(t) ? t : null;
  };
  return {
    live: c === "live" || c === "upcoming" ? c : "none",
    startedAt: ms(item.liveStreamingDetails?.actualStartTime),
    scheduledAt: ms(item.liveStreamingDetails?.scheduledStartTime),
  };
}

/** Data API call. Null without a key or on any failure: the caller falls back to VOD behaviour (LIVE-02). Swappable in tests. */
export const detector = {
  async fetchDetails(videoId: string, apiKey: string | undefined): Promise<VideoDetails | null> {
    if (!apiKey) return null;
    try {
      const url = `https://www.googleapis.com/youtube/v3/videos?part=snippet,liveStreamingDetails&id=${encodeURIComponent(videoId)}&key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
      if (!res.ok) return null;
      return parseVideoDetails(await res.json());
    } catch {
      return null;
    }
  },
};
