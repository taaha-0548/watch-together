export interface ParsedVideo {
  videoId: string;
  /** seconds, from t= / start= */
  startAt?: number;
}

const ID_RE = /^[A-Za-z0-9_-]{11}$/;

/** "1h2m3s", "90s", "90" -> seconds */
function parseTimeParam(raw: string | null): number | undefined {
  if (!raw) return undefined;
  if (/^\d+$/.test(raw)) return Number(raw);
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(raw);
  if (!m || (!m[1] && !m[2] && !m[3])) return undefined;
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}

/**
 * @state QUEUE-02 — unparseable input gives null; callers show an inline error and add nothing.
 * Parses every common YouTube URL form (and a bare 11-char id). Returns null when unparseable. */
export function parseYouTubeUrl(input: string): ParsedVideo | null {
  const text = input.trim();
  if (ID_RE.test(text)) return { videoId: text };
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www\.|m\.|music\.)/, "");
  let id: string | undefined;
  if (host === "youtu.be") id = url.pathname.split("/")[1];
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (url.pathname === "/watch") id = url.searchParams.get("v") ?? undefined;
    else {
      const m = /^\/(?:live|shorts|embed|v)\/([^/]+)/.exec(url.pathname);
      id = m?.[1];
    }
  }
  if (!id || !ID_RE.test(id)) return null;
  const startAt = parseTimeParam(url.searchParams.get("t") ?? url.searchParams.get("start"));
  return startAt !== undefined ? { videoId: id, startAt } : { videoId: id };
}
