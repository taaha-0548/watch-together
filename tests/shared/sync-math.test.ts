import { describe, expect, it } from "vitest";
import { bestSample, classifyDrift, expectedPosition, formatTime, nudgeRate, sampleOffset } from "../../shared/sync-math";

const base = { status: "playing", posAtRef: 100, refServerTime: 10_000, rate: 1 } as const;

describe("sync-math", () => {
  it("[SYNC-02] expected position: paused stays put, playing advances with rate", () => {
    expect(expectedPosition({ ...base, status: "paused" }, 99_999)).toBe(100);
    expect(expectedPosition(base, 12_500)).toBeCloseTo(102.5);
    expect(expectedPosition({ ...base, rate: 1.5 }, 12_000)).toBeCloseTo(103);
    expect(expectedPosition({ ...base, posAtRef: 0, rate: 1 }, 5_000)).toBe(0); // never negative
  });

  it("[SYNC-04][SYNC-05] drift classification matches the 0.35 / 2 s thresholds", () => {
    expect(classifyDrift(0.349, true)).toBe("none");
    expect(classifyDrift(-0.349, true)).toBe("none");
    expect(classifyDrift(0.35, true)).toBe("nudge");
    expect(classifyDrift(-2, true)).toBe("nudge");
    expect(classifyDrift(2.01, true)).toBe("seek");
    expect(classifyDrift(0.4, false)).toBe("seek"); // paused: any drift > 0.35 s
    expect(classifyDrift(0.1, false)).toBe("none");
  });

  it("[SYNC-04] nudgeRate speeds up when behind, slows down when ahead, null when nothing usable", () => {
    const steps = [0.25, 0.5, 1, 1.25, 1.5, 2];
    expect(nudgeRate(1, -1, steps)).toBe(1.25);
    expect(nudgeRate(1, 1, steps)).toBe(0.5);
    expect(nudgeRate(1, -1, [0.5, 1])).toBeNull();
    expect(nudgeRate(1, 1, [1, 2])).toBeNull();
  });

  it("clock samples: offset = serverTime + rtt/2 - clientNow; the lowest RTT wins; negative RTT ignored", () => {
    expect(sampleOffset({ t0: 100, t1: 300, serverTime: 5_000 })).toEqual({ rtt: 200, offset: 4_800 });
    const best = bestSample([
      { t0: 0, t1: 500, serverTime: 1 },
      { t0: 0, t1: 60, serverTime: 10_000 },
      { t0: 10, t1: 5, serverTime: 0 },
    ]);
    expect(best?.rtt).toBe(60);
    expect(bestSample([])).toBeNull();
  });

  it("formatTime", () => {
    expect(formatTime(0)).toBe("0:00");
    expect(formatTime(75.9)).toBe("1:15");
    expect(formatTime(3725)).toBe("1:02:05");
  });
});
