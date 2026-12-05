import { describe, expect, it } from "vitest";
import { FLOAT_CLASS } from "../../src/chat/overlay";

describe("fullscreen floating chat", () => {
  it("[UI-07] is a small bounded box anchored to a corner and never a full-bleed layer; its wrapper lets taps through", () => {
    const cls = FLOAT_CLASS.split(" ");
    expect(cls).toContain("absolute");
    expect(cls).toContain("pointer-events-none");
    expect(cls.some((c) => c.startsWith("max-w-["))).toBe(true);
    expect(cls.some((c) => /^(bottom|right|left)-/.test(c))).toBe(true);
    for (const banned of ["inset-0", "w-full", "h-full", "fixed", "inset-y-0", "inset-x-0", "top-0"]) expect(cls).not.toContain(banned);
  });
});
