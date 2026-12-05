import { describe, expect, it } from "vitest";
import { keyboardInset, liftAboveKeyboard } from "../../src/room/keyboard";

describe("keyboard", () => {
  it("[UI-02] a visual viewport much shorter than the layout viewport means the keyboard is open; small differences (browser bars) do not", () => {
    expect(keyboardInset(800, 480)).toBe(320);
    expect(keyboardInset(800, 790)).toBe(0);
    expect(keyboardInset(800, 640)).toBe(160);
    expect(keyboardInset(800, 800)).toBe(0); // closing the keyboard restores everything
  });

  it("[UI-02] the floating fullscreen chat is lifted by what the keyboard covers, and stays put when there is no keyboard", () => {
    expect(liftAboveKeyboard(400, 400)).toBeNull();
    expect(liftAboveKeyboard(400, 330)).toBeNull(); // browser chrome, not a keyboard
    expect(liftAboveKeyboard(800, 400)).toBe(408);
  });
});
