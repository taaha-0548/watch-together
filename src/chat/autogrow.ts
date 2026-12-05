import { useLayoutEffect, type RefObject } from "react";

const native = typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("field-sizing", "content");

/**
 * A message box that wraps long text and grows with it, then scrolls past maxPx. Browsers that support `field-sizing: content`
 * (Chrome on Android) size it themselves, so it always matches what is on screen; the rest are measured by hand, and measured again
 * whenever the width changes (rotation, keyboard, a scrollbar appearing), which is when a one-time measurement goes stale.
 */
export function useAutoGrow(ref: RefObject<HTMLTextAreaElement | null>, signal: unknown, maxPx: number): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (native) {
      el.style.height = "";
      el.style.setProperty("field-sizing", "content");
      return;
    }
    const fit = () => {
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, maxPx)}px`;
    };
    fit();
    let width = el.clientWidth;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth !== width) {
        width = el.clientWidth;
        fit();
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, signal, maxPx]);
}
