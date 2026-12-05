import { describe, expect, it } from "vitest";
import { OVERLAY_CLASS } from "../../src/chat/overlay";

describe("fullscreen chat overlay", () => {
  it("[UI-07] is a bounded box (explicit size, anchored to a corner) and never a full-bleed layer", () => {
    const cls = OVERLAY_CLASS.split(/\s+/);
    expect(cls).toContain("absolute");
    expect(cls.some((c) => /^h-\[/.test(c))).toBe(true);
    expect(cls.some((c) => /^w-\[/.test(c))).toBe(true);
    for (const banned of ["inset-0", "w-full", "h-full", "fixed", "inset-y-0", "top-0"]) expect(cls).not.toContain(banned);
  });
});
