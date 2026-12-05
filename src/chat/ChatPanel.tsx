import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { parseYouTubeUrl } from "../../shared/youtube-url";
import { formatTime } from "../../shared/sync-math";
import { CHAT_MAX_CHARS } from "../../shared/protocol";
import type { RoomSession } from "../room/session";
import { useRoom } from "../room/store";
import { activeTypers, chatView, replyTarget, tokenize, type ChatItem } from "./chat-state";

const QUICK = ["👍", "❤️", "😂", "😮", "😢", "🔥"];
const EmojiPicker = lazy(() => import("./EmojiPicker"));

const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export function ChatPanel({ session }: { session: RoomSession }) {
  const chat = useRoom((s) => s.chat);
  const lines = useRoom((s) => s.lines);
  const members = useRoom((s) => s.members);
  const userId = useRoom((s) => s.userId);
  const replyId = useRoom((s) => s.replyTo);
  const setStore = useRoom((s) => s.set);
  const playback = useRoom((s) => s.playback);
  const [draft, setDraft] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [picker, setPicker] = useState<"composer" | string | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [unseen, setUnseen] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const prevCount = useRef(0);
  const view = chatView(chat);

  // typing indicators expire on their own (CHAT-11)
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  // system lines and chat interleaved by time
  const feed = useMemo(() => {
    type Row = { t: number; key: string; item?: ChatItem; text?: string };
    const rows: Row[] = [
      ...chat.items.map((item): Row => ({ t: item.status === "sent" ? item.msg.t : Number.MAX_SAFE_INTEGER - 1, key: `c${item.msg.id}`, item })),
      ...lines.map((l): Row => ({ t: l.t, key: `s${l.id}`, text: l.text })),
    ];
    return rows.sort((a, b) => a.t - b.t);
  }, [chat.items, lines]);

  // stick to the bottom; otherwise count what arrived ("jump to latest")
  useEffect(() => {
    const added = feed.length - prevCount.current;
    prevCount.current = feed.length;
    if (added <= 0) return;
    const el = listRef.current;
    if (atBottom && el) el.scrollTop = el.scrollHeight;
    else setUnseen((n) => n + added);
  }, [feed.length, atBottom]);

  const typers = activeTypers(chat, now, userId);
  const reply = replyId ? chat.items.find((i) => i.msg.id === replyId)?.msg : undefined;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.trim()) return;
    session.sendChat(draft, replyId);
    setDraft("");
    setPicker(null);
  }

  function jump(id: string) {
    const el = document.getElementById(`msg-${id}`);
    el?.scrollIntoView({ block: "center" });
    el?.classList.add("ring-2", "ring-indigo-400");
    setTimeout(() => el?.classList.remove("ring-2", "ring-indigo-400"), 1500);
  }

  return (
    <aside className="flex min-h-0 flex-col" aria-label="Chat">
      <p className="text-sm opacity-70">In room: {members.map((m) => m.name).join(", ")}</p>

      <div className="relative min-h-0 flex-1">
        <div
          ref={listRef}
          role="log"
          aria-live="polite"
          className="my-2 h-full space-y-1 overflow-y-auto text-sm"
          onScroll={(e) => {
            const el = e.currentTarget;
            const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
            setAtBottom(bottom);
            if (bottom) setUnseen(0);
          }}
        >
          {view === "loading" && (
            <div aria-busy="true" className="space-y-2 p-1">
              {[60, 80, 45].map((w) => (
                <div key={w} className="h-4 animate-pulse rounded bg-white/10" style={{ width: `${w}%` }} />
              ))}
            </div>
          )}
          {view === "empty" && feed.every((r) => !r.item) && (
            <p className="p-2 text-center opacity-60">No messages yet — say hi 👋</p>
          )}
          {chat.hasMore && (
            <button className="w-full rounded bg-white/5 py-1 text-xs hover:bg-white/10" onClick={() => session.loadOlder()}>
              Load older messages
            </button>
          )}
          {feed.map((r) =>
            r.item ? (
              <Bubble
                key={r.key}
                item={r.item}
                mine={r.item.msg.userId === userId}
                userId={userId}
                session={session}
                replyState={r.item.msg.replyTo ? replyTarget(chat, r.item.msg.replyTo.id) : null}
                onReply={() => setStore({ replyTo: r.item!.msg.id })}
                onJump={jump}
                picker={picker === r.item.msg.id}
                setPicker={(open) => setPicker(open ? r.item!.msg.id : null)}
                canSeek={!!playback?.videoId}
              />
            ) : (
              <p key={r.key} className="px-1 text-xs italic opacity-60">
                {r.text}
              </p>
            ),
          )}
        </div>
        {!atBottom && (
          <button
            className="absolute bottom-3 right-3 rounded-full bg-indigo-600 px-3 py-1 text-xs shadow"
            onClick={() => {
              const el = listRef.current;
              if (el) el.scrollTop = el.scrollHeight;
            }}
          >
            {unseen ? `${unseen} new ↓` : "Latest ↓"}
          </button>
        )}
      </div>

      <p className="h-5 px-1 text-xs opacity-70" aria-live="polite">
        {typers.length === 1 && `${typers[0]} is typing…`}
        {typers.length === 2 && `${typers[0]} and ${typers[1]} are typing…`}
        {typers.length > 2 && "Several people are typing…"}
      </p>

      {reply && (
        <div className="mb-1 flex items-start gap-2 rounded border-l-2 border-indigo-400 bg-white/5 p-1 text-xs">
          <span className="min-w-0 flex-1 truncate">
            Replying to <b>{reply.name}</b>: {reply.deleted ? "message deleted" : reply.text}
          </span>
          <button aria-label="Cancel reply" onClick={() => setStore({ replyTo: null })}>
            ✕
          </button>
        </div>
      )}

      <form className="relative flex gap-2" onSubmit={submit}>
        {picker === "composer" && (
          <div className="absolute bottom-12 right-0 z-10">
            <Suspense fallback={<p className="rounded bg-zinc-800 p-2 text-xs">Loading…</p>}>
              <EmojiPicker onPick={(e) => setDraft((d) => d + e)} onClose={() => setPicker(null)} />
            </Suspense>
          </div>
        )}
        <input
          className="min-w-0 flex-1 rounded bg-white/10 px-3 py-2 text-base"
          value={draft}
          maxLength={CHAT_MAX_CHARS}
          onChange={(e) => {
            setDraft(e.target.value);
            if (e.target.value) session.typing();
          }}
          aria-label="Message"
          placeholder="Message"
        />
        <button type="button" className="rounded bg-white/10 px-2" aria-label="Emoji" onClick={() => setPicker(picker === "composer" ? null : "composer")}>
          😊
        </button>
        <button className="rounded bg-indigo-600 px-4 py-2">Send</button>
      </form>
    </aside>
  );
}

function Bubble(props: {
  item: ChatItem;
  mine: boolean;
  userId: string | null;
  session: RoomSession;
  replyState: "present" | "deleted" | "not-loaded" | null;
  onReply(): void;
  onJump(id: string): void;
  picker: boolean;
  setPicker(open: boolean): void;
  canSeek: boolean;
}) {
  const { item, mine, userId, session, replyState } = props;
  const { msg, status } = item;
  const owner = useRoom((s) => s.isOwner);
  const canDelete = status === "sent" && !msg.deleted && (mine || owner);

  return (
    <div
      id={`msg-${msg.id}`}
      className={`group relative rounded px-1 py-0.5 transition-shadow ${status === "pending" ? "opacity-50" : ""} ${status === "failed" ? "bg-red-900/30" : ""}`}
    >
      <div className="flex items-baseline gap-2">
        <b className="truncate">{msg.name}</b>
        {status === "sent" && <time className="text-xs opacity-50" title={new Date(msg.t).toLocaleString()}>{clock(msg.t)}</time>}
        {status === "pending" && <span className="text-xs opacity-60">sending…</span>}
      </div>

      {msg.replyTo && (
        <button
          className="mb-0.5 block w-full truncate rounded border-l-2 border-white/30 bg-white/5 px-1 text-left text-xs opacity-80"
          onClick={() => (replyState === "present" ? props.onJump(msg.replyTo!.id) : replyState === "not-loaded" ? session.loadOlder() : undefined)}
        >
          <b>{msg.replyTo.name}</b>: {msg.replyTo.snippet}
          {replyState === "deleted" && <i className="ml-1 opacity-70">· Original deleted</i>}
          {replyState === "not-loaded" && <i className="ml-1 opacity-70">· Load older</i>}
        </button>
      )}

      {msg.deleted ? (
        <p className="italic opacity-50">message deleted</p>
      ) : (
        <p className="whitespace-pre-wrap break-words">
          <RichText text={msg.text} session={session} canSeek={props.canSeek} />
        </p>
      )}
      {!msg.deleted && <LinkCards text={msg.text} session={session} />}

      {status === "failed" && (
        <p role="alert" className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-red-300">
          <span>⚠ {item.error ?? "Couldn’t send"}</span>
          <button className="underline" onClick={() => session.retryChat(msg.id)}>
            Retry
          </button>
          <button className="underline" onClick={() => session.discardChat(msg.id)}>
            Delete
          </button>
        </p>
      )}

      {status === "sent" && !msg.deleted && Object.keys(msg.reactions).length > 0 && (
        <div className="mt-0.5 flex flex-wrap gap-1">
          {Object.entries(msg.reactions).map(([emoji, users]) => {
            const on = !!userId && users.includes(userId);
            return (
              <button
                key={emoji}
                className={`rounded-full px-2 text-xs ${on ? "bg-indigo-600" : "bg-white/10"}`}
                title={`${users.length} reaction${users.length === 1 ? "" : "s"}`}
                aria-pressed={on}
                onClick={() => session.react(msg.id, emoji, !on)}
              >
                {emoji} {users.length}
              </button>
            );
          })}
        </div>
      )}

      {status === "sent" && !msg.deleted && (
        <div className="absolute -top-3 right-1 hidden gap-1 rounded bg-zinc-800 px-1 text-xs shadow group-focus-within:flex group-hover:flex">
          {QUICK.map((e) => (
            <button key={e} aria-label={`React ${e}`} onClick={() => session.react(msg.id, e, !(msg.reactions[e] ?? []).includes(userId ?? ""))}>
              {e}
            </button>
          ))}
          <button aria-label="More reactions" onClick={() => props.setPicker(!props.picker)}>
            ＋
          </button>
          <button aria-label="Reply" onClick={props.onReply}>
            ↩
          </button>
          {canDelete && (
            <button aria-label="Delete message" onClick={() => session.deleteChat(msg.id)}>
              🗑
            </button>
          )}
        </div>
      )}
      {props.picker && (
        <div className="absolute right-0 top-4 z-10">
          <Suspense fallback={null}>
            <EmojiPicker
              onPick={(e) => {
                session.react(msg.id, e, true);
                props.setPicker(false);
              }}
              onClose={() => props.setPicker(false)}
            />
          </Suspense>
        </div>
      )}
    </div>
  );
}

/** CHAT-13: text nodes and safe anchors only — no innerHTML anywhere. */
function RichText({ text, session, canSeek }: { text: string; session: RoomSession; canSeek: boolean }) {
  return (
    <>
      {tokenize(text).map((t, i) => {
        if (t.kind === "link") {
          return (
            <a key={i} href={t.href} target="_blank" rel="noopener noreferrer" className="text-indigo-300 underline">
              {t.text}
            </a>
          );
        }
        if (t.kind === "time" && canSeek) {
          return (
            <button key={i} className="text-indigo-300 underline" title={`Seek to ${formatTime(t.seconds)}`} onClick={() => session.command({ name: "seek", pos: t.seconds })}>
              {t.text}
            </button>
          );
        }
        return <span key={i}>{t.text}</span>;
      })}
    </>
  );
}

/** A pasted YouTube link gets a small card with "Play now". */
function LinkCards({ text, session }: { text: string; session: RoomSession }) {
  const cards = tokenize(text)
    .filter((t) => t.kind === "link")
    .map((t) => (t.kind === "link" ? parseYouTubeUrl(t.href) : null))
    .filter((p): p is NonNullable<typeof p> => !!p);
  return (
    <>
      {cards.slice(0, 1).map((p) => (
        <div key={p.videoId} className="mt-1 flex items-center gap-2 rounded bg-white/5 p-1 text-xs">
          <span className="min-w-0 flex-1 truncate">▶ YouTube video</span>
          <button
            className="rounded bg-indigo-600 px-2 py-1"
            onClick={() => session.command({ name: "load", videoId: p.videoId, ...(p.startAt !== undefined ? { startAt: p.startAt } : {}) })}
          >
            Play now
          </button>
        </div>
      ))}
    </>
  );
}
