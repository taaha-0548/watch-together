import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { FLOAT_CLASS } from "./overlay";
import { CHAT_MAX_CHARS } from "../../shared/protocol";
import type { RoomSession } from "../room/session";
import { useRoom } from "../room/store";
import { Icon } from "../ui/icons";
import { readLocal, writeLocal } from "../app/storage";
import { liftAboveKeyboard, useKeyboardHeight } from "../room/keyboard";
import { useAutoGrow } from "./autogrow";
import { QUICK_REACTIONS } from "./quick";

const EmojiPicker = lazy(() => import("./EmojiPicker"));
const SHOW_MS = 7000;
/** The box closes itself after this long without typing, sending or moving it; a half-typed draft is kept. */
const IDLE_CLOSE_MS = 8000;
const MAX_LINES = 4;
/** A line you tapped stays on screen (and its reaction bar open) this long after the last tap. */
const PIN_MS = 4000;
const reactionCount = (r: Record<string, string[]>) => Object.values(r).reduce((n, u) => n + u.length, 0);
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
const toLine = (m: { id: string; name: string; text: string; replyTo?: { name: string; snippet: string } | null }, at: number): Line => ({ id: m.id, name: m.name, text: m.text, at, reply: m.replyTo ? { name: m.replyTo.name, snippet: m.replyTo.snippet } : null });

/**
 * Fullscreen chat: new messages float up in the lower-right corner and fade after a few seconds; a one-line box opens on
 * demand. Nothing here takes clicks except the box itself, so the picture stays clear (UI-07 spirit).
 */
export function FullscreenChat({ session, composing, onOpen, onClose }: { session: RoomSession; composing: boolean; onOpen: () => void; onClose: () => void }) {
  const items = useRoom((s) => s.chat.items);
  const replyId = useRoom((s) => s.replyTo);
  const setStore = useRoom((s) => s.set);
  const userId = useRoom((s) => s.userId);
  const [picker, setPicker] = useState(false);
  /** The line whose reaction bar is open (UI-20), and the line the full emoji picker is reacting to. */
  const [sel, setSel] = useState<string | null>(null);
  const [reactPicker, setReactPicker] = useState<string | null>(null);
  const [pinTick, setPinTick] = useState(0);
  const msgById = new Map(items.map((i) => [i.msg.id, i.msg]));
  const replyMsg = replyId ? items.find((i) => i.msg.id === replyId)?.msg : undefined;
  const [lines, setLines] = useState<Line[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [draft, setDraft] = useState("");
  const seen = useRef<Set<string> | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<Pos>(loadPos);
  const kbHeight = useKeyboardHeight();
  const lift = kbHeight === null ? null : liftAboveKeyboard(window.innerHeight, kbHeight, true);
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
    if (fresh.length) setLines((l) => [...l, ...fresh.map((i) => toLine(i.msg, Date.now()))].slice(-MAX_LINES));
  }, [items]);

  // a new reaction on a line that already faded brings it back for a moment, so you see who reacted (UI-20)
  const counts = useRef<Map<string, number> | null>(null);
  useEffect(() => {
    const next = new Map(items.filter((i) => i.status === "sent").map((i) => [i.msg.id, reactionCount(i.msg.reactions)] as const));
    const prev = counts.current;
    counts.current = next;
    if (!prev) return;
    const bumped = items.filter((i) => i.status === "sent" && !i.msg.deleted && prev.has(i.msg.id) && (next.get(i.msg.id) ?? 0) > prev.get(i.msg.id)!);
    if (!bumped.length) return;
    const at = Date.now();
    setNow(at);
    setLines((l) => {
      const out = [...l];
      for (const i of bumped) {
        const k = out.findIndex((x) => x.id === i.msg.id);
        if (k >= 0) out[k] = { ...out[k]!, at };
        else out.push(toLine(i.msg, at));
      }
      return out.slice(-MAX_LINES);
    });
  }, [items]);

  // the reaction bar closes by itself, by a tap anywhere else in the page, or with Esc
  useEffect(() => {
    if (!sel || reactPicker) return;
    const t = setTimeout(() => setSel(null), PIN_MS);
    return () => clearTimeout(t);
  }, [sel, reactPicker, pinTick]);
  useEffect(() => {
    if (!sel) return;
    const close = () => {
      setSel(null);
      setReactPicker(null);
    };
    const down = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) close();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", key);
    };
  }, [sel]);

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
  useAutoGrow(input, `${draft}|${composing}`, 104);

  const mountedAt = useRef(Date.now());
  useEffect(() => {
    // entering fullscreen opens the box without taking the keyboard (Space, F, J, L keep working); opening it later does focus it
    const justEntered = Date.now() - mountedAt.current < 600;
    if (composing && !justEntered) input.current?.focus(); // opening, or picking a message to reply to, puts the cursor in the box
  }, [composing, replyId]);

  // with the keyboard up there is little room: keep only the latest two
  const visible = lines.filter((l) => !msgById.get(l.id)?.deleted && (now - l.at < SHOW_MS || composing || l.id === sel)).slice(lift === null ? -MAX_LINES : -2);

  function react(id: string, emoji: string, on: boolean) {
    session.react(id, emoji, on);
    setPinTick((t) => t + 1);
  }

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
        {visible.map((l) => {
          const reactions = msgById.get(l.id)?.reactions ?? {};
          const open = sel === l.id;
          const mine = (e: string) => !!userId && (reactions[e] ?? []).includes(userId);
          return (
            <div key={l.id} className="flex max-w-full flex-col items-end gap-0.5">
              <button
                type="button"
                aria-expanded={open}
                aria-label={`${l.name}: ${l.text}. React or reply`}
                onClick={() => {
                  setReactPicker(null);
                  setSel(open ? null : l.id);
                }}
                className={`pointer-events-auto max-w-full break-words rounded-md px-2.5 py-1 text-left text-sm leading-snug [text-shadow:0_1px_2px_rgba(0,0,0,.8)] hover:bg-black/80 ${open ? "bg-black/85 ring-1 ring-white/30" : "bg-black/60"}`}
              >
                {l.reply && (
                  <span className="mb-0.5 block max-w-full truncate border-l-2 border-white/40 pl-2 text-xs text-white/70">
                    <b className="font-semibold">{l.reply.name}</b> {l.reply.snippet}
                  </span>
                )}
                <b className="mr-1.5 font-semibold text-signal">{l.name}</b>
                {l.text}
              </button>
              {Object.keys(reactions).length > 0 && (
                <div className="flex max-w-full flex-wrap justify-end gap-1">
                  {Object.entries(reactions).map(([emoji, users]) => (
                    <button
                      key={emoji}
                      type="button"
                      aria-pressed={mine(emoji)}
                      aria-label={`${emoji} ${users.length}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => react(l.id, emoji, !mine(emoji))}
                      className={`pointer-events-auto rounded-md border px-2 py-0.5 text-xs ${mine(emoji) ? "border-signal bg-signal/25" : "border-white/20 bg-black/60"}`}
                    >
                      {emoji} {users.length}
                    </button>
                  ))}
                </div>
              )}
              {open && (
                <div role="toolbar" aria-label="React or reply" className="pointer-events-auto flex max-w-full flex-wrap justify-end gap-0.5 rounded-lg border border-white/15 bg-black/85 p-0.5">
                  {QUICK_REACTIONS.map((e) => (
                    <button
                      key={e}
                      type="button"
                      aria-label={`React ${e}`}
                      aria-pressed={mine(e)}
                      onMouseDown={(ev) => ev.preventDefault()}
                      onClick={() => {
                        react(l.id, e, !mine(e));
                        setSel(null); // the bar has done its job
                      }}
                      className={`grid min-h-10 min-w-10 place-items-center rounded-md text-lg hover:bg-white/10 ${mine(e) ? "bg-signal/25" : ""}`}
                    >
                      {e}
                    </button>
                  ))}
                  <button type="button" aria-label="More reactions" onMouseDown={(e) => e.preventDefault()} onClick={() => setReactPicker(reactPicker === l.id ? null : l.id)} className="grid min-h-10 min-w-10 place-items-center rounded-md text-white/80 hover:bg-white/10">
                    <Icon name="smile" size={18} />
                  </button>
                  <button
                    type="button"
                    aria-label="Reply"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setStore({ replyTo: l.id });
                      setSel(null);
                      setReactPicker(null);
                      onOpen();
                    }}
                    className="grid min-h-10 min-w-10 place-items-center rounded-md text-white/80 hover:bg-white/10"
                  >
                    <Icon name="reply" size={18} />
                  </button>
                </div>
              )}
            </div>
          );
        })}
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
      {reactPicker && (
        <div className="pointer-events-auto w-[min(24rem,80vw)] overflow-hidden rounded-lg border border-white/15 bg-black/90">
          <Suspense fallback={<p className="p-3 text-xs text-white/70">Loading…</p>}>
            <EmojiPicker
              fill
              maxHeight="min(16rem, 38dvh)"
              onPick={(e) => {
                react(reactPicker, e, true);
                setReactPicker(null);
                setSel(null);
              }}
              onClose={() => setReactPicker(null)}
            />
          </Suspense>
        </div>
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
          <button type="submit" aria-label="Send" onMouseDown={(e) => e.preventDefault()} className="grid min-h-9 min-w-9 place-items-center rounded-md bg-signal text-on-signal">
            <Icon name="send" size={16} />
          </button>
        </form>
      )}
    </div>
  );
}
