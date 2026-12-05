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
  return <div ref={host} className="overflow-hidden rounded shadow-lg" />;
}
