import { describe, expect, it } from "vitest";
import { ClockSync, PING_ROUNDS } from "../../src/sync/clock";

function makeClock() {
  const t = { perf: 1000, wall: 1_700_000_000_000 };
  const clock = new ClockSync({ perf: () => t.perf, wall: () => t.wall });
  return { t, clock };
}

describe("clock sync", () => {
  it("[SYNC-01] uncalibrated until the 5-ping round completes, using the wall clock (offset 0) meanwhile", () => {
    const { t, clock } = makeClock();
    expect(clock.calibrated).toBe(false);
    expect(clock.serverNow()).toBe(t.wall);
    const t0 = clock.beginRound();
    for (let i = 0; i < PING_ROUNDS - 1; i++) {
      expect(clock.onPong(t0, 5000)).toBe(false);
      expect(clock.calibrated).toBe(false);
    }
    expect(clock.onPong(t0, 5000)).toBe(true);
    expect(clock.calibrated).toBe(true);
  });

  it("[SYNC-01] keeps the lowest-RTT sample: offset = serverTime + rtt/2 - clientNow", () => {
    const { t, clock } = makeClock();
    const rtts = [400, 80, 250, 90, 300];
    clock.beginRound();
    for (const rtt of rtts) {
      const t0 = t.perf;
      t.perf += rtt;
      // server stamped its clock in the middle of the round trip; true offset is +10_000
      clock.onPong(t0, t0 + rtt / 2 + 10_000);
    }
    expect(clock.calibrated).toBe(true);
    expect(clock.serverNow()).toBeCloseTo(t.perf + 10_000, 0);
  });

  it("[SYNC-03] a wall-clock jump (sleep/resume, manual change) un-calibrates; steady clocks do not", () => {
    const { t, clock } = makeClock();
    clock.beginRound();
    for (let i = 0; i < PING_ROUNDS; i++) clock.onPong(t.perf, 100);
    expect(clock.calibrated).toBe(true);
    t.perf += 5000;
    t.wall += 5000;
    expect(clock.checkJump()).toBe(false);
    expect(clock.calibrated).toBe(true);
    t.perf += 1000;
    t.wall += 3_600_000; // user changed the clock by an hour
    expect(clock.checkJump()).toBe(true);
    expect(clock.calibrated).toBe(false);
  });
});
