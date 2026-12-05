// Secrets that are not in wrangler.jsonc (so `wrangler types` does not generate them).
interface Env {
  /** YouTube Data API key for live detection. Optional: without it live streams are not detected (LIVE-02). */
  YOUTUBE_API_KEY?: string;
}
