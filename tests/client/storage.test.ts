import { afterEach, describe, expect, it, vi } from "vitest";
import { getClientId, readLocal, writeLocal } from "../../src/app/storage";

describe("storage unavailable", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("[UI-08] when localStorage throws (private mode, blocked), reads give null, writes are ignored, and the app still gets a stable id for the session", () => {
    const boom = () => {
      throw new DOMException("blocked", "SecurityError");
    };
    vi.stubGlobal("localStorage", { getItem: boom, setItem: boom, removeItem: boom });
    expect(readLocal("anything")).toBeNull();
    expect(() => writeLocal("k", "v")).not.toThrow();
    const a = getClientId();
    expect(a.length).toBeGreaterThanOrEqual(8);
    expect(getClientId()).toBe(a); // session-only, but stable
  });

  it("[UI-08] when localStorage is not defined at all, the same holds", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(readLocal("x")).toBeNull();
    expect(() => writeLocal("k", "v")).not.toThrow();
  });
});
