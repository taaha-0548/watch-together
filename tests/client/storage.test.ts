import { afterEach, describe, expect, it, vi } from "vitest";
import { eraseRoomLocal, getClientId, readLocal, writeLocal } from "../../src/app/storage";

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

describe("erasing a room from this browser", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("[ROOM-10] the joined name, owner token and passcode of that room are removed; other rooms and the person's own settings stay", () => {
    const data = new Map<string, string>([
      ["wt.joined.r1", "Sam"],
      ["wt.owner.r1", "tok"],
      ["wt.pass.r1", "pw"],
      ["wt.joined.r2", "Sam"],
      ["wt.name", "Sam"],
      ["wt.clientId", "abcdefgh"],
    ]);
    vi.stubGlobal("localStorage", { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => data.set(k, v), removeItem: (k: string) => data.delete(k) });
    eraseRoomLocal("r1");
    expect([...data.keys()].sort()).toEqual(["wt.clientId", "wt.joined.r2", "wt.name"]);
  });

  it("[ROOM-10] erasing never throws when storage is blocked", () => {
    const boom = () => {
      throw new DOMException("blocked", "SecurityError");
    };
    vi.stubGlobal("localStorage", { getItem: boom, setItem: boom, removeItem: boom });
    expect(() => eraseRoomLocal("r1")).not.toThrow();
  });
});
