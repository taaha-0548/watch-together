import { bestSample, type PingSample } from "../../shared/sync-math";

export const PING_ROUNDS = 5;
/** Re-check cadence (spec 4.3 says every 30–60 s). */
export const RECALIBRATE_MS = 45_000;
/** wall-vs-monotonic divergence that counts as a clock jump (SYNC-03). */
export const CLOCK_JUMP_MS = 1000;

export interface ClockDeps {
  /** monotonic ms (performance.now) */
  perf(): number;
  /** wall-clock ms (Date.now) */
  wall(): number;
}

/**
 * Maps the monotonic client clock onto server time.
 * serverNow() = perf() + offset, where offset comes from the lowest-RTT ping sample.
 */
export class ClockSync {
  private offset: number;
  private isCalibrated = false;
  private samples: PingSample[] = [];
  private lastPerf: number;
  private lastWall: number;

  constructor(private d: ClockDeps) {
    // @state SYNC-01 — until the first sample, offset 0 relative to the wall clock.
    this.offset = d.wall() - d.perf();
    this.lastPerf = d.perf();
    this.lastWall = d.wall();
  }

  get calibrated(): boolean {
    return this.isCalibrated;
  }

  serverNow(): number {
    return this.d.perf() + this.offset;
  }

  /** Start a calibration round; returns t0 for the first ping. */
  beginRound(): number {
    this.samples = [];
    return this.d.perf();
  }

  nextPing(): number {
    return this.d.perf();
  }

  /** Feed a pong. Returns true when the round (5 samples) is complete and applied. */
  onPong(t0: number, serverTime: number): boolean {
    this.samples.push({ t0, t1: this.d.perf(), serverTime });
    if (this.samples.length < PING_ROUNDS) return false;
    const best = bestSample(this.samples);
    if (best) {
      this.offset = best.offset;
      this.isCalibrated = true;
    }
    this.samples = [];
    return true;
  }

  /**
   * @state SYNC-03 — wall clock and monotonic clock must advance together. If they
   * diverge (sleep/resume, manual clock change) we distrust the offset and recalibrate.
   * Returns true when a jump was detected.
   */
  checkJump(): boolean {
    const p = this.d.perf();
    const w = this.d.wall();
    const diverged = Math.abs(w - this.lastWall - (p - this.lastPerf)) > CLOCK_JUMP_MS;
    this.lastPerf = p;
    this.lastWall = w;
    if (diverged) this.isCalibrated = false;
    return diverged;
  }

  /** Tab became visible again etc.: keep the old offset but show "Syncing…" until refreshed. */
  invalidate() {
    this.isCalibrated = false;
  }
}
