import { describe, expect, it } from "vitest";
import { shortcutFor } from "../../src/room/shortcuts";

describe("shortcuts", () => {
  it("maps the spec's keys in either case", () => {
    expect(["k", "K", " "].map((k) => shortcutFor(k, false))).toEqual(["playpause", "playpause", "playpause"]);
    expect([shortcutFor("j", false), shortcutFor("L", false), shortcutFor("r", false), shortcutFor("/", false)]).toEqual(["back", "forward", "resync", "focus-chat"]);
    expect([shortcutFor("f", false), shortcutFor("T", false), shortcutFor("c", false)]).toEqual(["fullscreen", "theater", "chat"]);
  });
  it("Space leaves a focused button alone (it presses it), but K still works there; unknown keys do nothing", () => {
    expect(shortcutFor(" ", true)).toBeNull();
    expect(shortcutFor("k", true)).toBe("playpause");
    expect(shortcutFor("x", false)).toBeNull();
    expect(shortcutFor("Enter", false)).toBeNull();
  });
});
