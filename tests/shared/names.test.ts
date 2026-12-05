import { describe, expect, it } from "vitest";
import { displayNames } from "../../shared/names";
import { isQuotaError, nextQuotaReset } from "../../shared/quota";

const m = (userId: string, name: string) => ({ userId, name });

describe("duplicate names", () => {
  it("[MEM-04] people sharing a name are told apart by a join-order suffix; unique names are left alone", () => {
    const names = displayNames([m("u1", "Bo"), m("u2", "Ann"), m("u3", "Bo"), m("u4", "Bo")]);
    expect(names.get("u1")).toBe("Bo #1");
    expect(names.get("u3")).toBe("Bo #2");
    expect(names.get("u4")).toBe("Bo #3");
    expect(names.get("u2")).toBe("Ann");
  });
  it("[MEM-04] when the other Bo leaves, the remaining one loses the suffix", () => {
    expect(displayNames([m("u3", "Bo")]).get("u3")).toBe("Bo");
  });
});

describe("platform limit", () => {
  it("[ROOM-09] limit errors are recognised, ordinary errors are not, and the reset is the next 00:00 UTC", () => {
    expect(isQuotaError(new Error("Exceeded allowed duration in Durable Objects free tier"))).toBe(false); // not a daily-limit wording we rely on
    expect(isQuotaError(new Error("Durable Object daily limit exceeded"))).toBe(true);
    expect(isQuotaError(new Error("Worker exceeded free tier limit"))).toBe(true);
    expect(isQuotaError(new Error("connection reset"))).toBe(false);
    expect(nextQuotaReset(Date.UTC(2026, 11, 5, 13, 30))).toBe(Date.UTC(2026, 11, 6));
    expect(nextQuotaReset(Date.UTC(2026, 11, 31, 23, 59))).toBe(Date.UTC(2027, 0, 1));
  });
});
