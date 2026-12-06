import { useEffect, useRef, useState } from "react";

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
 * @state UI-02 — where the page does not shrink for the keyboard, the floating chat is lifted by the part of the screen the keyboard
 * covers (null = keyboard closed, leave it where it is).
 * @state UI-09 — Chrome on Android shrinks the whole page instead, so layout and visual heights are equal and the difference is 0. A
 * keyboard known to be open (the caller's remembered full height says so) still gets the small bottom offset, never "leave it where it is":
 * its fullscreen position would put the box above the top of a short screen.
 */
export function liftAboveKeyboard(layoutHeight: number, visualHeight: number, keyboardOpen = false): number | null {
  const inset = keyboardInset(layoutHeight, visualHeight);
  if (inset > 0) return inset + 8;
  return keyboardOpen ? 8 : null;
}

/**
 * @state UI-02 — Android Chrome shrinks the whole page when the keyboard opens, so the layout and visual heights stay equal and
 * the difference tells nothing. Remember the full height from before typing started and compare against that: the baseline follows
 * the page while nobody is typing (browser bars, rotation) and holds still while a text field has focus.
 */
export function keyboardBaseline(prev: { width: number; height: number }, width: number, height: number, typing: boolean): { width: number; height: number } {
  if (prev.width !== width || !typing) return { width, height };
  return { width, height: Math.max(prev.height, height) };
}

const isTyping = () => {
  const el = document.activeElement;
  return el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !["button", "checkbox", "radio", "submit"].includes(el.type)) || (el instanceof HTMLElement && el.isContentEditable);
};

/** Height of the visual viewport while the keyboard is open, else null. */
export function useKeyboardHeight(): number | null {
  const [height, setHeight] = useState<number | null>(null);
  const base = useRef({ width: 0, height: 0 });
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => {
      const layout = Math.max(window.innerHeight, vv.height);
      base.current = keyboardBaseline(base.current, window.innerWidth, layout, isTyping());
      setHeight(keyboardInset(base.current.height, vv.height) > 0 ? Math.round(vv.height) : null);
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    document.addEventListener("focusout", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      document.removeEventListener("focusout", update);
    };
  }, []);
  return height;
}
