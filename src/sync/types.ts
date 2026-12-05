/** YouTube IFrame player states. */
export const YT_STATE = {
  UNSTARTED: -1,
  ENDED: 0,
  PLAYING: 1,
  PAUSED: 2,
  BUFFERING: 3,
  CUED: 5,
} as const;

/** The subset of the IFrame Player API the sync engine uses (fakeable in tests). */
export interface PlayerLike {
  /** loadVideoById when autoplay, cueVideoById otherwise. */
  load(videoId: string, startSeconds: number, autoplay: boolean): void;
  play(): void;
  pause(): void;
  seekTo(seconds: number): void;
  getCurrentTime(): number;
  getPlayerState(): number;
  getPlaybackRate(): number;
  setPlaybackRate(rate: number): void;
  getAvailablePlaybackRates(): number[];
  getDuration(): number;
}
