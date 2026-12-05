import { YT_STATE, type PlayerLike } from "../sync/types";

interface YTPlayerRaw {
  getIframe(): HTMLIFrameElement;
  loadVideoById(o: { videoId: string; startSeconds: number }): void;
  cueVideoById(o: { videoId: string; startSeconds: number }): void;
  playVideo(): void;
  pauseVideo(): void;
  seekTo(s: number, allowSeekAhead: boolean): void;
  getCurrentTime(): number;
  getPlayerState(): number;
  getPlaybackRate(): number;
  setPlaybackRate(r: number): void;
  getAvailablePlaybackRates(): number[];
  getDuration(): number;
  destroy(): void;
}
interface YTNamespace {
  Player: new (el: HTMLElement, opts: unknown) => YTPlayerRaw;
}
declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let apiPromise: Promise<void> | null = null;

/**
 * @state PLY-01 — the API is loaded once; no player calls happen before it is ready.
 * @state PLY-02 — a blocked script / no network / 15 s timeout rejects, so the UI can show
 *   the "YouTube player blocked" banner with Retry while chat and queue keep working.
 */
export function loadYouTubeApi(timeoutMs = 15_000): Promise<void> {
  if (window.YT?.Player) return Promise.resolve();
  if (apiPromise) return apiPromise;
  apiPromise = new Promise<void>((resolve, reject) => {
    const fail = (why: string) => {
      apiPromise = null; // allow Retry
      document.getElementById("yt-iframe-api")?.remove();
      reject(new Error(why));
    };
    const timer = setTimeout(() => fail("timeout"), timeoutMs);
    window.onYouTubeIframeAPIReady = () => {
      clearTimeout(timer);
      resolve();
    };
    const s = document.createElement("script");
    s.id = "yt-iframe-api";
    s.src = "https://www.youtube.com/iframe_api";
    s.onerror = () => {
      clearTimeout(timer);
      fail("blocked");
    };
    document.head.appendChild(s);
  });
  return apiPromise;
}

export interface PlayerEvents {
  onState(state: number): void;
  onRate(rate: number): void;
  onError(code: number): void;
  onAutoplayBlocked(): void;
}

/** Creates the player from a <div> (not by wrapping an existing iframe). */
export function createYouTubePlayer(el: HTMLElement, ev: PlayerEvents): Promise<PlayerLike & { destroy(): void }> {
  return new Promise((resolve) => {
    const yt = window.YT!;
    const raw = new yt.Player(el, {
      width: "100%",
      height: "100%",
      playerVars: {
        // fs=0 hides YouTube's own fullscreen button so nobody fullscreens the bare iframe (verify in Phase 5).
        fs: 0,
        playsinline: 1,
        rel: 0,
        enablejsapi: 1,
        origin: location.origin,
      },
      events: {
        onReady: () => {
          raw.getIframe().setAttribute("title", "YouTube video player");
          resolve({
            load: (videoId, startSeconds, autoplay) =>
              autoplay ? raw.loadVideoById({ videoId, startSeconds }) : raw.cueVideoById({ videoId, startSeconds }),
            play: () => raw.playVideo(),
            pause: () => raw.pauseVideo(),
            seekTo: (s) => raw.seekTo(s, true),
            getCurrentTime: () => raw.getCurrentTime(),
            getPlayerState: () => raw.getPlayerState(),
            getPlaybackRate: () => raw.getPlaybackRate(),
            setPlaybackRate: (r) => raw.setPlaybackRate(r),
            getAvailablePlaybackRates: () => raw.getAvailablePlaybackRates(),
            getDuration: () => raw.getDuration(),
            destroy: () => raw.destroy(),
          });
        },
        onStateChange: (e: { data: number }) => ev.onState(e.data),
        onPlaybackRateChange: (e: { data: number }) => ev.onRate(e.data),
        onError: (e: { data: number }) => ev.onError(e.data),
        onAutoplayBlocked: () => ev.onAutoplayBlocked(),
      },
    });
    void YT_STATE;
  });
}
