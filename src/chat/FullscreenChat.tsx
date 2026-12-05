import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { FLOAT_CLASS } from "./overlay";
import { CHAT_MAX_CHARS } from "../../shared/protocol";
import type { RoomSession } from "../room/session";
import { useRoom } from "../room/store";
import { Icon } from "../ui/icons";
import { readLocal, writeLocal } from "../app/storage";
import { liftAboveKeyboard, useKeyboardHeight } from "../room/keyboard";

const EmojiPicker = lazy(() => import("./EmojiPicker"));
const SHOW_MS = 7000;
/** The box closes itself after this long without typing, sending or moving it; a half-typed draft is kept. */
const IDLE_CLOSE_MS = 8000;
const MAX_LINES = 4;
const POS_KEY = "wt.chatpos-r"; // offsets are measured from the right-hand default
type Pos = { x: number; y: number };
const loadPos = (): Pos => {
  try {
    const p = JSON.parse(readLocal(POS_KEY) ?? "null") as Pos | null;
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) return p;
  } catch {
    /* fall through */
  }
  return { x: 0, y: 0 };
};
type Line = { id: string; name: string; text: string; at: number; reply: { name: string; snippet: string } | null };

/**
 * Fullscreen chat: new messages float up in the lower-right corner and fade after a few seconds; a one-line box opens on
 * demand. Nothing here takes clicks except the box itself, so the picture stays clear (UI-07 spirit).
 */
export function FullscreenChat({ session, composing, onOpen, onClose }: { session: RoomSession; composing: boolean; onOpen: () => void; onClose: () => void }) {
  const items = useRoom((s) => s.chat.items);
  const replyId = useRoom((s) => s.replyTo);
  const setStore = useRoom((s) => s.set);
  const [picker, setPicker] = useState(false);
  const replyMsg = replyId ? items.find((i) => i.msg.id === replyId)?.msg : undefined;
  const [lines, setLines] = useState<Line[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [draft, setDraft] = useState("");
  const seen = useRef<Set<string> | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<Pos>(loadPos);
  const kbHeight = useKeyboardHeight();
  const lift = kbHeight === null ? null : liftAboveKeyboard(window.innerHeight, kbHeight);
  const posRef = useRef(pos);
  posRef.current = pos;
  const drag = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null);

  /** Keep the box inside the screen: its default spot plus the offset, limited by the parent's edges. */
  const clamp = (p: Pos): Pos => {
    const el = box.current;
    const parent = el?.offsetParent;
    if (!el || !parent) return p;
    const r = el.getBoundingClientRect();
    const pr = parent.getBoundingClientRect();
    const cur = posRef.current;
    const x = Math.min(Math.max(p.x, pr.left - (r.left - cur.x)), pr.right - (r.right - cur.x));
    const y = Math.min(Math.max(p.y, pr.top - (r.top - cur.y)), pr.bottom - (r.bottom - cur.y));
    return { x, y };
  };
  const moveTo = (p: Pos) => {
    const c = clamp(p);
    posRef.current = c; // the save on release must see the latest spot, not last render's
    setPos(c);
  };
  const save = () => writeLocal(POS_KEY, JSON.stringify(posRef.current));
  useEffect(() => {
    if (composing) setPos((p) => clamp(p)); // a saved spot from a bigger screen
  }, [composing]);

  useEffect(() => {
    const ids = new Set(items.filter((i) => i.status === "sent").map((i) => i.msg.id)); // pending ones are not seen yet
    if (seen.current === null) {
      seen.current = ids; // what was already there when fullscreen opened is not "new"
      return;
    }
    const fresh = items.filter((i) => i.status === "sent" && !i.msg.deleted && !seen.current!.has(i.msg.id));
    seen.current = ids;
    if (fresh.length) setLines((l) => [...l, ...fresh.map((i) => ({ id: i.msg.id, name: i.msg.name, text: i.msg.text, at: Date.now(), reply: i.msg.replyTo ? { name: i.msg.replyTo.name, snippet: i.msg.replyTo.snippet } : null }))].slice(-MAX_LINES));
  }, [items]);

  useEffect(() => {
    if (!lines.length) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [lines.length]);

  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!composing) return;
    const t = setTimeout(() => closeRef.current(), IDLE_CLOSE_MS);
    return () => clearTimeout(t);
  }, [composing, draft, pos, picker, replyId]);

  useEffect(() => {
    if (!composing) {
      setPicker(false);
      setStore({ replyTo: null });
    }
  }, [composing, setStore]);

  // the box wraps long messages and grows with them (up to about four lines), then scrolls
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 104)}px`;
  }, [draft, composing]);

  const mountedAt = useRef(Date.now());
  useEffect(() => {
    // entering fullscreen opens the box without taking the keyboard (Space, F, J, L keep working); opening it later does focus it
    const justEntered = Date.now() - mountedAt.current < 600;
    if (composing && !justEntered) input.current?.focus(); // opening, or picking a message to reply to, puts the cursor in the box
  }, [composing, replyId]);

  // with the keyboard up there is little room: keep only the latest two
  const visible = lines.filter((l) => now - l.at < SHOW_MS || composing).slice(lift === null ? -MAX_LINES : -2);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.trim()) return;
    session.sendChat(draft, replyId);
    setStore({ replyTo: null });
    setPicker(false);
    setDraft(""); // stays open: the message appears above the box, Esc closes it
  }

  return (
    <div ref={box} style={{ transform: `translate(${pos.x}px, ${lift === null ? pos.y : 0}px)`, ...(lift === null ? {} : { bottom: lift }) }} className={FLOAT_CLASS}>
      <div role="log" aria-live="polite" className="flex flex-col items-end gap-1">
        {visible.map((l) => (
          <button
            key={l.id}
            type="button"
            title="Reply"
            aria-label={`Reply to ${l.name}: ${l.text}`}
            onClick={() => {
              setStore({ replyTo: l.id });
              onOpen();
            }}
            className="pointer-events-auto max-w-full break-words rounded-md bg-black/60 px-2.5 py-1 text-left text-sm leading-snug [text-shadow:0_1px_2px_rgba(0,0,0,.8)] hover:bg-black/80"
          >
            {l.reply && (
              <span className="mb-0.5 block max-w-full truncate border-l-2 border-white/40 pl-2 text-xs text-white/70">
                <b className="font-semibold">{l.reply.name}</b> {l.reply.snippet}
              </span>
            )}
            <b className="mr-1.5 font-semibold text-signal">{l.name}</b>
            {l.text}
          </button>
        ))}
      </div>
      {composing && replyMsg && (
        <p className="pointer-events-auto flex w-[min(24rem,80vw)] items-center gap-2 rounded-md border-l-2 border-signal bg-black/80 px-2 py-1 text-xs">
          <span className="min-w-0 flex-1 truncate">
            Replying to <b>{replyMsg.name}</b>: {replyMsg.deleted ? "message deleted" : replyMsg.text}
          </span>
          <button type="button" aria-label="Cancel reply" onClick={() => setStore({ replyTo: null })}>
            <Icon name="close" size={14} />
          </button>
        </p>
      )}
      {composing && picker && (
        <div className="pointer-events-auto w-[min(24rem,80vw)] overflow-hidden rounded-lg border border-white/15 bg-black/90">
          <Suspense fallback={<p className="p-3 text-xs text-white/70">Loading…</p>}>
            <EmojiPicker
              fill
              maxHeight="min(16rem, 38dvh)"
              onPick={(e) => {
                setDraft((d) => d + e);
                input.current?.focus();
              }}
              onClose={() => setPicker(false)}
            />
          </Suspense>
        </div>
      )}
      {composing && (
        <form onSubmit={submit} className="pointer-events-auto mt-1 flex w-[min(24rem,80vw)] items-end gap-1 rounded-lg border border-white/15 bg-black/80 p-1 focus-within:border-white/50">
          <button
            type="button"
            aria-label="Move chat (drag, or use the arrow keys)"
            title="Drag to move"
            className="grid min-h-9 min-w-7 cursor-grab touch-none place-items-center rounded-md text-white/70 hover:bg-white/10 active:cursor-grabbing"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              drag.current = { sx: e.clientX, sy: e.clientY, ox: posRef.current.x, oy: posRef.current.y };
            }}
            onPointerMove={(e) => drag.current && moveTo({ x: drag.current.ox + e.clientX - drag.current.sx, y: drag.current.oy + e.clientY - drag.current.sy })}
            onPointerUp={() => {
              drag.current = null;
              save();
            }}
            onKeyDown={(e) => {
              const d = { ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16] }[e.key];
              if (!d) return;
              e.preventDefault();
              moveTo({ x: posRef.current.x + d[0]!, y: posRef.current.y + d[1]! });
              save();
            }}
          >
            <Icon name="grip" size={16} />
          </button>
          <textarea
            ref={input}
            rows={1}
            aria-label="Message"
            data-chat-input
            value={draft}
            maxLength={CHAT_MAX_CHARS}
            autoComplete="off"
            enterKeyHint="send"
            placeholder="Message the room"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") onClose();
              else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault(); // Enter sends, Shift+Enter adds a line
                e.currentTarget.form?.requestSubmit();
              }
            }}
            className="max-h-[6.5rem] min-h-9 min-w-0 flex-1 resize-none bg-transparent px-2 py-2 text-sm leading-5 pointer-coarse:text-base outline-none placeholder:text-white/50"
          />
          <button type="button" aria-label="Emoji" aria-pressed={picker} onClick={() => setPicker((v) => !v)} className="grid min-h-9 min-w-9 place-items-center rounded-md text-white/80 hover:bg-white/10">
            <Icon name="smile" size={18} />
          </button>
          <button type="button" aria-label="Close chat box" title="Close (Esc)" onClick={onClose} className="grid min-h-9 min-w-9 place-items-center rounded-md text-white/80 hover:bg-white/10">
            <Icon name="close" size={16} />
          </button>
          <button type="submit" aria-label="Send" className="grid min-h-9 min-w-9 place-items-center rounded-md bg-signal text-on-signal">
            <Icon name="send" size={16} />
          </button>
        </form>
      )}
    </div>
  );
}
