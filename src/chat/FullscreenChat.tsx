import { useEffect, useRef, useState } from "react";
import { CHAT_MAX_CHARS } from "../../shared/protocol";
import type { RoomSession } from "../room/session";
import { useRoom } from "../room/store";
import { Icon } from "../ui/icons";

const SHOW_MS = 7000;
const MAX_LINES = 4;
type Line = { id: string; name: string; text: string; at: number };

/**
 * Fullscreen chat: new messages float up in the lower-left corner and fade after a few seconds; a one-line box opens on
 * demand. Nothing here takes clicks except the box itself, so the picture stays clear (UI-07 spirit).
 */
export function FullscreenChat({ session, composing, onClose, onOpenAll }: { session: RoomSession; composing: boolean; onClose: () => void; onOpenAll: () => void }) {
  const items = useRoom((s) => s.chat.items);
  const [lines, setLines] = useState<Line[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [draft, setDraft] = useState("");
  const seen = useRef<Set<string> | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const ids = new Set(items.filter((i) => i.status === "sent").map((i) => i.msg.id)); // pending ones are not seen yet
    if (seen.current === null) {
      seen.current = ids; // what was already there when fullscreen opened is not "new"
      return;
    }
    const fresh = items.filter((i) => i.status === "sent" && !i.msg.deleted && !seen.current!.has(i.msg.id));
    seen.current = ids;
    if (fresh.length) setLines((l) => [...l, ...fresh.map((i) => ({ id: i.msg.id, name: i.msg.name, text: i.msg.text, at: Date.now() }))].slice(-MAX_LINES));
  }, [items]);

  useEffect(() => {
    if (!lines.length) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [lines.length]);

  useEffect(() => {
    if (composing) input.current?.focus();
  }, [composing]);

  const visible = lines.filter((l) => now - l.at < SHOW_MS || composing);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.trim()) return;
    session.sendChat(draft, null);
    setDraft("");
    onClose();
  }

  return (
    <div className="pointer-events-none absolute bottom-16 left-4 z-30 flex max-w-[min(26rem,70%)] flex-col items-start gap-1 text-[#f2efe8] [color-scheme:dark]">
      <div role="log" aria-live="polite" className="flex flex-col items-start gap-1">
        {visible.map((l) => (
          <p key={l.id} className="max-w-full break-words rounded-md bg-black/60 px-2.5 py-1 text-sm leading-snug [text-shadow:0_1px_2px_rgba(0,0,0,.8)]">
            <b className="mr-1.5 font-semibold text-signal">{l.name}</b>
            {l.text}
          </p>
        ))}
      </div>
      {composing && (
        <form onSubmit={submit} className="pointer-events-auto mt-1 flex w-[min(24rem,80vw)] items-center gap-1 rounded-lg border border-white/15 bg-black/80 p-1">
          <input
            ref={input}
            aria-label="Message"
            value={draft}
            maxLength={CHAT_MAX_CHARS}
            autoComplete="off"
            placeholder="Message the room"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && onClose()}
            className="min-h-9 min-w-0 flex-1 bg-transparent px-2 text-sm outline-none placeholder:text-white/50"
          />
          <button type="button" onClick={onOpenAll} className="min-h-9 rounded-md px-2 text-xs text-white/80 hover:bg-white/10" title="Show the full chat">
            All
          </button>
          <button type="submit" aria-label="Send" className="grid min-h-9 min-w-9 place-items-center rounded-md bg-signal text-on-signal">
            <Icon name="send" size={16} />
          </button>
        </form>
      )}
    </div>
  );
}
