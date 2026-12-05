import { describe, expect, it } from "vitest";
import { keyboardInset } from "../../src/room/keyboard";

describe("keyboard", () => {
  it("[UI-02] a visual viewport much shorter than the layout viewport means the keyboard is open; small differences (browser bars) do not", () => {
    expect(keyboardInset(800, 480)).toBe(320);
    expect(keyboardInset(800, 790)).toBe(0);
    expect(keyboardInset(800, 640)).toBe(160);
    expect(keyboardInset(800, 800)).toBe(0); // closing the keyboard restores everything
  });
});
