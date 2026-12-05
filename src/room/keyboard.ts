import { useEffect, useState } from "react";

/** The on-screen keyboard is "open" when the visual viewport is much shorter than the layout viewport. */
const KEYBOARD_MIN_PX = 150;

/**
 * @state UI-02 — keyboard open: the page follows the visual viewport (so the composer stays above the keyboard) and the player
 * shrinks to a strip (CSS only, never remounted: UI-01). Closing the keyboard restores everything because this is derived, not stored.
 */
export function keyboardInset(layoutHeight: number, visualHeight: number): number {
  const lost = layoutHeight - visualHeight;
  return lost > KEYBOARD_MIN_PX ? Math.round(lost) : 0;
}

/**
 * @state UI-02 — in fullscreen the page does not shrink for the keyboard, so the floating chat is lifted by the part of the screen
 * the keyboard covers (null = keyboard closed, leave it where it is).
 */
export function liftAboveKeyboard(layoutHeight: number, visualHeight: number): number | null {
  const inset = keyboardInset(layoutHeight, visualHeight);
  return inset > 0 ? inset + 8 : null;
}

/** Height of the visual viewport while the keyboard is open, else null. */
export function useKeyboardHeight(): number | null {
  const [height, setHeight] = useState<number | null>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => setHeight(keyboardInset(window.innerHeight, vv.height) > 0 ? Math.round(vv.height) : null);
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, []);
  return height;
}
