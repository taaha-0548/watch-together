import { useEffect, useRef } from "react";

/** Loaded lazily (spec 5.6): the picker web component and its dataset stay out of the main bundle. */
export default function EmojiPicker({ onPick, onClose }: { onPick(emoji: string): void; onClose(): void }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let cancelled = false;
    let picker: HTMLElement | null = null;
    const handler = (e: Event) => onPick((e as CustomEvent<{ unicode?: string }>).detail.unicode ?? "");
    void import("emoji-picker-element").then(() => {
      if (cancelled || !host.current) return;
      picker = document.createElement("emoji-picker");
      // fit the container (the chat panel is only ~340px wide in the fullscreen overlay)
      picker.style.width = "100%";
      picker.style.height = "min(20rem, 55dvh)";
      picker.style.setProperty("--num-columns", "7");
      picker.style.setProperty("--emoji-size", "1.5rem");
      picker.addEventListener("emoji-click", handler);
      host.current.appendChild(picker);
    });
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => {
      cancelled = true;
      picker?.removeEventListener("emoji-click", handler);
      picker?.remove();
      document.removeEventListener("keydown", onKey);
    };
  }, [onPick, onClose]);
  return <div ref={host} className="w-[min(20rem,calc(100vw-1.5rem))] max-w-full overflow-hidden rounded-lg shadow-lg" />;
}
