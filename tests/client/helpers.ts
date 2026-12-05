import type { SocketLike } from "../../src/room/connector";
import { YT_STATE, type PlayerLike } from "../../src/sync/types";

/** Deterministic timers + clock. */
export class FakeTimers {
  now = 0;
  private seq = 0;
  private items = new Map<number, { at: number; fn: () => void; every?: number }>();
  setTimeout = (fn: () => void, ms: number) => {
    const id = ++this.seq;
    this.items.set(id, { at: this.now + ms, fn });
    return id;
  };
  setInterval = (fn: () => void, ms: number) => {
    const id = ++this.seq;
    this.items.set(id, { at: this.now + ms, fn, every: ms });
    return id;
  };
  clear = (h: unknown) => void this.items.delete(h as number);
  get pending() {
    return this.items.size;
  }
  advance(ms: number) {
    const end = this.now + ms;
    for (;;) {
      let nextId: number | null = null;
      let next = Infinity;
      for (const [id, it] of this.items) {
        if (it.at <= end && it.at < next) {
          next = it.at;
          nextId = id;
        }
      }
      if (nextId === null) break;
      const it = this.items.get(nextId)!;
      this.now = it.at;
      if (it.every) it.at += it.every;
      else this.items.delete(nextId);
      it.fn();
    }
    this.now = end;
  }
}

export class FakeSocket implements SocketLike {
  sent: string[] = [];
  closedWith: number | undefined;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  send(d: string) {
    this.sent.push(d);
  }
  close(code?: number) {
    this.closedWith = code;
  }
  // test helpers
  open() {
    this.onopen?.();
  }
  say(msg: unknown) {
    this.onmessage?.({ data: typeof msg === "string" ? msg : JSON.stringify(msg) });
  }
  drop(code = 1006) {
    this.onclose?.({ code });
  }
  get types(): string[] {
    return this.sent.map((s) => (s.startsWith("{") ? (JSON.parse(s) as { type: string }).type : s));
  }
}

/** Fake YouTube player. Calls queue the events the real player would emit; `flush` delivers them. */
export class FakePlayer implements PlayerLike {
  state: number = YT_STATE.UNSTARTED;
  time = 0;
  rate = 1;
  rates = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  duration = 600;
  calls: string[] = [];
  applyRateChanges = true;
  private queue: (() => void)[] = [];
  onState: (s: number) => void = () => undefined;
  onRate: (r: number) => void = () => undefined;

  /** Advance playback by dt ms. */
  tick(dt: number) {
    if (this.state === YT_STATE.PLAYING) this.time += (dt / 1000) * this.rate;
  }
  flush() {
    const q = this.queue;
    this.queue = [];
    q.forEach((f) => f());
  }
  private setState(s: number) {
    this.state = s;
    this.queue.push(() => this.onState(s));
  }
  load(videoId: string, start: number, autoplay: boolean) {
    this.calls.push(`load:${videoId}@${start.toFixed(1)}:${autoplay ? "play" : "cue"}`);
    this.time = start;
    this.rate = 1; // loading resets the rate (assumption 12)
    this.setState(autoplay ? YT_STATE.PLAYING : YT_STATE.CUED);
  }
  play() {
    this.calls.push("play");
    this.setState(YT_STATE.PLAYING);
  }
  pause() {
    this.calls.push("pause");
    this.setState(YT_STATE.PAUSED);
  }
  seekTo(s: number) {
    this.calls.push(`seek:${s.toFixed(1)}`);
    this.time = s;
  }
  getCurrentTime = () => this.time;
  getPlayerState = () => this.state;
  getPlaybackRate = () => this.rate;
  setPlaybackRate(r: number) {
    this.calls.push(`rate:${r}`);
    if (!this.applyRateChanges) return;
    this.rate = r;
    this.queue.push(() => this.onRate(r));
  }
  getAvailablePlaybackRates = () => this.rates;
  getDuration = () => this.duration;
  /** Simulate the user/OS changing state outside our control. */
  external(s: number) {
    this.state = s;
    this.onState(s);
  }
}
