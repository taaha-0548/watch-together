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
