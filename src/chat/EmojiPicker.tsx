import { useEffect, useRef } from "react";

/** Loaded lazily (spec 5.6): the picker web component and its dataset stay out of the main bundle. */
export default function EmojiPicker({ onPick, onClose, fill = false, maxHeight = "min(20rem, 55dvh)" }: { onPick(emoji: string): void; onClose(): void; /** take the width of the container instead of a fixed 20rem */ fill?: boolean; maxHeight?: string }) {
  const host = useRef<HTMLDivElement>(null);
  // callbacks are read through refs so a re-render of the parent never rebuilds (and flickers) the picker
  const pick = useRef(onPick);
  const close = useRef(onClose);
  pick.current = onPick;
  close.current = onClose;
  useEffect(() => {
    let cancelled = false;
    let picker: HTMLElement | null = null;
    const handler = (e: Event) => pick.current((e as CustomEvent<{ unicode?: string }>).detail.unicode ?? "");
    void import("emoji-picker-element").then(() => {
      if (cancelled || !host.current) return;
      picker = document.createElement("emoji-picker");
      // fit the container (the chat panel is only ~340px wide in the fullscreen overlay)
      picker.style.width = "100%";
      picker.style.height = maxHeight;
      picker.style.setProperty("--num-columns", "7");
      picker.style.setProperty("--emoji-size", "1.5rem");
      picker.addEventListener("emoji-click", handler);
      host.current.appendChild(picker);
    });
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close.current();
    document.addEventListener("keydown", onKey);
    return () => {
      cancelled = true;
      picker?.removeEventListener("emoji-click", handler);
      picker?.remove();
      document.removeEventListener("keydown", onKey);
    };
  }, []);
  return <div ref={host} className={`${fill ? "w-full" : "w-[min(20rem,calc(100vw-1.5rem))]"} max-w-full overflow-hidden rounded-lg shadow-lg`} />;
}
