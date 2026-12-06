import { describe, expect, it } from "vitest";
import { keyboardBaseline, keyboardInset, liftAboveKeyboard } from "../../src/room/keyboard";

describe("keyboard", () => {
  it("[UI-02] a visual viewport much shorter than the layout viewport means the keyboard is open; small differences (browser bars) do not", () => {
    expect(keyboardInset(800, 480)).toBe(320);
    expect(keyboardInset(800, 790)).toBe(0);
    expect(keyboardInset(800, 640)).toBe(160);
    expect(keyboardInset(800, 800)).toBe(0); // closing the keyboard restores everything
  });

  it("[UI-02] when the page itself shrinks for the keyboard, the height from before typing is the baseline; it follows the page otherwise", () => {
    let b = keyboardBaseline({ width: 0, height: 0 }, 390, 800, false);
    expect(b).toEqual({ width: 390, height: 800 });
    b = keyboardBaseline(b, 390, 780, false); // a browser bar appeared: follows
    expect(b.height).toBe(780);
    b = keyboardBaseline(b, 390, 430, true); // keyboard opened and the page shrank: holds the old height
    expect(b.height).toBe(780);
    expect(keyboardInset(b.height, 430)).toBe(350);
    b = keyboardBaseline(b, 390, 780, false); // keyboard closed
    expect(keyboardInset(b.height, 780)).toBe(0);
    b = keyboardBaseline(b, 800, 390, true); // rotated while typing: starts over
    expect(b).toEqual({ width: 800, height: 390 });
  });

  it("[UI-02] the floating fullscreen chat is lifted by what the keyboard covers, and stays put when there is no keyboard", () => {
    expect(liftAboveKeyboard(400, 400)).toBeNull();
    expect(liftAboveKeyboard(400, 330)).toBeNull(); // browser chrome, not a keyboard
    expect(liftAboveKeyboard(800, 400)).toBe(408);
  });

  // KNOWN BUG (fix comes later): Chrome on Android shrinks the whole page for the keyboard (index.html sets interactive-widget=resizes-content),
  // so layout and visual heights are equal and the lift is always null: the floating chat then keeps its fullscreen offset and the composer
  // slides off the top of a short screen. The fix gives the function a third argument, "the keyboard is open" (known from the text-box focus
  // and the remembered full height), and returns a small offset instead of null. Written with it.fails so `npm test` stays green while the bug
  // exists; when the fix lands this test starts passing, vitest reports it as failing, and the fix removes the ".fails".
  it.fails("[UI-09] when the page shrinks together with the keyboard, a keyboard known to be open still gives the chat a small offset (not null)", () => {
    const lift = liftAboveKeyboard as (layoutHeight: number, visualHeight: number, keyboardOpen?: boolean) => number | null;
    const offset = lift(155, 155, true);
    expect(offset, "equal layout and visual heights with the keyboard open must not mean 'no keyboard'").not.toBeNull();
    expect(offset).toBeGreaterThanOrEqual(0);
    expect(offset).toBeLessThanOrEqual(16);
  });
});
