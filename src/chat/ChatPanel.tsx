import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useAutoGrow } from "./autogrow";
import { displayNames } from "../../shared/names";
import { parseYouTubeUrl } from "../../shared/youtube-url";
import { formatTime } from "../../shared/sync-math";
import { CHAT_MAX_CHARS } from "../../shared/protocol";
import type { RoomSession } from "../room/session";
import { useRoom } from "../room/store";
import { Avatar, nameColor } from "../ui/Avatar";
import { Icon } from "../ui/icons";
import { QueuePanel } from "../queue/QueuePanel";
import { readLocal, writeLocal } from "../app/storage";
import { activeTypers, chatView, replyTarget, tokenize, type ChatItem } from "./chat-state";

import { QUICK_REACTIONS as QUICK } from "./quick";
const EmojiPicker = lazy(() => import("./EmojiPicker"));

const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export function ChatPanel({ session }: { session: RoomSession }) {
  const chat = useRoom((s) => s.chat);
  const lines = useRoom((s) => s.lines);
  const members = useRoom((s) => s.members);
  const userId = useRoom((s) => s.userId);
  const replyId = useRoom((s) => s.replyTo);
  const setStore = useRoom((s) => s.set);
  const playback = useRoom((s) => s.playback);
  const [tab, setTab] = useState<"chat" | "queue" | "people">("chat");
  const [renaming, setRenaming] = useState(false);
  const queueCount = useRoom((s) => s.queue.length);
  const owner = useRoom((s) => s.isOwner);
  const names = displayNames(members);
  const ownerUserId = useRoom((s) => s.owner.userId);
  const [confirmOwner, setConfirmOwner] = useState<string | null>(null);
  const [shortcuts, setShortcuts] = useState(() => readLocal("wt.shortcuts") !== "off");
  const [nameDraft, setNameDraft] = useState("");
  const [unread, setUnread] = useState(0);
  const seenCount = useRef(chat.items.length);
  const [draft, setDraft] = useState("");
  const composer = useRef<HTMLTextAreaElement>(null);
  // the message box wraps long text and grows with it (up to about four lines), then scrolls
  useAutoGrow(composer, `${draft}|${tab}`, 112);
  const [now, setNow] = useState(() => Date.now());
  const [picker, setPicker] = useState<"composer" | string | null>(null);
  /** The message whose reply / react toolbar is open: a tap selects it (touch screens have no hover). */
  const [selected, setSelected] = useState<string | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [unseen, setUnseen] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const prevCount = useRef(0);
  const view = chatView(chat);
  const me = members.find((m) => m.userId === userId)?.name ?? "?";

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

  // messages from others that arrive while the People tab is open
  useEffect(() => {
    const added = chat.items.slice(seenCount.current).filter((i) => i.msg.userId !== userId).length;
    seenCount.current = chat.items.length;
    if (tab === "people" && added > 0) setUnread((n) => n + added);
  }, [chat.items, tab, userId]);

  function saveName(e: React.FormEvent) {
    e.preventDefault();
    session.rename(nameDraft);
    setRenaming(false);
  }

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
    el?.classList.add("bg-white/10");
    setTimeout(() => el?.classList.remove("bg-white/10"), 1500);
  }

  const tabCls = (on: boolean) =>
    `min-h-10 short:min-h-9 whitespace-nowrap px-3 land:px-2 text-sm rounded-md py-1 font-medium ${on ? "bg-signal text-on-signal" : "bg-raised text-fg hover:bg-hover"}`;

  return (
    <aside
      className="flex min-h-[220px] min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-line bg-surface lg:h-full lg:min-h-0 lg:flex-none land:h-full land:min-h-0 land:flex-none"
      aria-label="Chat"
    >
      <div className={`flex items-center justify-between border-b border-line px-3 py-2 short:py-1`}>
        <h2 className="font-semibold land:hidden">Chat</h2>
        <div
          className="flex gap-1"
          role="tablist"
          aria-label="Chat and people"
          onKeyDown={(e) => {
            if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") return;
            e.preventDefault();
            const order = ["chat", "queue", "people"] as const;
            const at = order.indexOf(tab);
            const next = e.key === "Home" ? order[0] : e.key === "End" ? order[2] : order[Math.min(2, Math.max(0, at + (e.key === "ArrowRight" ? 1 : -1)))]!;
            setTab(next);
            if (next === "chat") setUnread(0);
            document.getElementById(`tab-${next}`)?.focus();
          }}
        >
          <button
            role="tab"
            id="tab-chat"
            aria-controls="panel-chat"
            tabIndex={tab === "chat" ? 0 : -1}
            aria-selected={tab === "chat"}
            className={tabCls(tab === "chat")}
            onClick={() => {
              setTab("chat");
              setUnread(0);
            }}
          >
            Chat
            {unread > 0 && (
              <span className="ml-1.5 rounded-sm bg-signal px-1 font-mono text-[11px] text-on-signal" aria-label={`${unread} unread`}>
                {unread}
              </span>
            )}
          </button>
          <button role="tab" id="tab-queue" aria-controls="panel-queue" tabIndex={tab === "queue" ? 0 : -1} aria-selected={tab === "queue"} className={tabCls(tab === "queue")} onClick={() => setTab("queue")}>
            Queue · {queueCount}
          </button>
          <button role="tab" id="tab-people" aria-controls="panel-people" tabIndex={tab === "people" ? 0 : -1} aria-selected={tab === "people"} className={tabCls(tab === "people")} onClick={() => setTab("people")}>
            People · {members.length}
          </button>
        </div>
      </div>

      {tab === "queue" ? (
        <div role="tabpanel" id="panel-queue" aria-labelledby="tab-queue" className="flex min-h-0 flex-1 flex-col">
          <QueuePanel session={session} />
        </div>
      ) : tab === "people" ? (
        <div role="tabpanel" id="panel-people" aria-labelledby="tab-people" className="flex min-h-0 flex-1 flex-col">
        <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-y-contain p-2">
          {members.map((m) => (
            <li key={m.userId} className="flex items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-raised">
              <Avatar name={m.name} size={32} />
              {m.userId === userId && renaming ? (
                <form className="flex min-w-0 flex-1 items-center gap-1" onSubmit={saveName}>
                  <input
                    autoFocus
                    aria-label="Your display name"
                    autoComplete="nickname"
                    className="min-w-0 flex-1 rounded-md border border-line bg-raised px-2 py-1.5 text-base outline-none focus:border-signal"
                    value={nameDraft}
                    maxLength={32}
                    onChange={(e) => setNameDraft(e.target.value)}
                  />
                  <button className="min-h-9 rounded-md bg-signal px-3 text-sm font-semibold text-on-signal disabled:opacity-40" disabled={!nameDraft.trim()}>
                    Save
                  </button>
                  <button type="button" className="min-h-9 rounded-md px-2 text-sm text-muted hover:bg-hover" onClick={() => setRenaming(false)}>
                    Cancel
                  </button>
                </form>
              ) : (
                <>
                  <span className="min-w-0 flex-1 truncate">{names.get(m.userId) ?? m.name}</span>
                  {m.userId === ownerUserId && <span className="rounded bg-raised px-1.5 py-0.5 text-xs text-muted">Owner</span>}
                  {m.userId === userId && (
                    <>
                      <span className="text-xs text-muted">You</span>
                      <button
                        className="min-h-9 rounded-md px-2 text-sm text-muted hover:bg-hover hover:text-fg"
                        onClick={() => {
                          setNameDraft(m.name);
                          setRenaming(true);
                        }}
                      >
                        Rename
                      </button>
                    </>
                  )}
                  {m.userId !== userId && owner && (
                    <button
                      className="min-h-9 rounded-md px-2 text-sm text-muted hover:bg-hover hover:text-fg"
                      aria-label={confirmOwner === m.userId ? `Confirm: make ${m.name} the owner` : `Make ${m.name} the owner`}
                      onClick={() => {
                        if (confirmOwner === m.userId) {
                          session.transferOwnership(m.userId);
                          setConfirmOwner(null);
                        } else setConfirmOwner(m.userId);
                      }}
                      onBlur={() => setConfirmOwner((c) => (c === m.userId ? null : c))}
                    >
                      {confirmOwner === m.userId ? "Sure?" : "Make owner"}
                    </button>
                  )}
                  {m.userId !== userId && owner && (
                    <button
                      className="min-h-9 rounded-md px-2 text-sm text-muted hover:bg-hover hover:text-danger"
                      aria-label={`Remove ${m.name} from the room`}
                      onClick={() => session.kick(m.userId)}
                    >
                      Remove
                    </button>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
        <label className="flex min-h-10 items-center gap-2 border-t border-line px-3 text-xs text-muted">
          <input
            type="checkbox"
            checked={shortcuts}
            onChange={(e) => {
              setShortcuts(e.target.checked);
              writeLocal("wt.shortcuts", e.target.checked ? "on" : "off");
            }}
          />
          Keyboard shortcuts (K play, J/L ±10 s, R resync, F fullscreen, T theater, C chat, / message)
        </label>
        </div>
      ) : (
        <div role="tabpanel" id="panel-chat" aria-labelledby="tab-chat" className="flex min-h-0 flex-1 flex-col">
          <div className="relative min-h-0 flex-1">
            <div
              ref={listRef}
              role="log"
              aria-live="polite"
              className="h-full space-y-0.5 overflow-y-auto overscroll-y-contain px-2 pb-2 pt-4 text-sm"
              onScroll={(e) => {
                const el = e.currentTarget;
                const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
                setAtBottom(bottom);
                if (bottom) setUnseen(0);
              }}
            >
              {view === "loading" && (
                <div aria-busy="true" className="space-y-3 p-1">
                  {[60, 80, 45].map((w) => (
                    <div key={w} className="flex items-center gap-2">
                      <div className="h-7 w-7 animate-pulse rounded-md bg-raised" />
                      <div className="h-3 animate-pulse rounded bg-raised" style={{ width: `${w}%` }} />
                    </div>
                  ))}
                </div>
              )}
              {view === "empty" && feed.every((r) => !r.item) && (
                <p className="px-4 py-6 text-center text-muted">No messages yet. Say something to the room.</p>
              )}
              {chat.hasMore && (
                <button className="mb-1 w-full rounded-md bg-raised py-1 text-xs hover:bg-hover" onClick={() => session.loadOlder()}>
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
                    onReply={() => {
                      setStore({ replyTo: r.item!.msg.id });
                      setSelected(null);
                      composer.current?.focus({ preventScroll: true }); // straight into the box, inside the click so a phone raises its keyboard
                    }}
                    onJump={jump}
                    selected={selected === r.item.msg.id}
                    onDone={() => setSelected(null)}
                    onSelect={() => setSelected((cur) => (cur === r.item!.msg.id ? null : r.item!.msg.id))}
                    picker={picker === r.item.msg.id}
                    setPicker={(open) => setPicker(open ? r.item!.msg.id : null)}
                    canSeek={!!playback?.videoId}
                  />
                ) : (
                  <p key={r.key} className="px-2 py-0.5 text-xs text-muted">
                    {r.text}
                  </p>
                ),
              )}
            </div>
            {!atBottom && (
              <button
                className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-md bg-signal px-3 py-1 text-xs font-medium text-on-signal shadow-lg"
                onClick={() => {
                  const el = listRef.current;
                  if (el) el.scrollTop = el.scrollHeight;
                }}
              >
                {unseen ? `${unseen} new messages ↓` : "Jump to latest ↓"}
              </button>
            )}
          </div>

          <p className="h-5 px-3 text-xs text-muted">
            {typers.length === 1 && `${typers[0]} is typing…`}
            {typers.length === 2 && `${typers[0]} and ${typers[1]} are typing…`}
            {typers.length > 2 && "Several people are typing…"}
          </p>

          {reply && (
            <div className="mx-2 mb-1 flex items-start gap-2 rounded-lg border-l-2 border-signal bg-raised p-2 text-xs">
              <span className="min-w-0 flex-1 truncate">
                Replying to <b>{reply.name}</b>: {reply.deleted ? "message deleted" : reply.text}
              </span>
              <button aria-label="Cancel reply" onClick={() => setStore({ replyTo: null })}>
                <Icon name="close" size={14} />
              </button>
            </div>
          )}

          <form className="relative flex items-center gap-2 border-t border-line p-2 short:p-1.5" onSubmit={submit}>
            {picker === "composer" && (
              <div className="absolute bottom-14 left-2 right-2 z-10 flex justify-end">
                <Suspense fallback={<p className="rounded bg-raised p-2 text-xs">Loading…</p>}>
                  <EmojiPicker onPick={(e) => setDraft((d) => d + e)} onClose={() => setPicker(null)} />
                </Suspense>
              </div>
            )}
            <span className="contents land:hidden">
              <Avatar name={me} size={28} />
            </span>
            <div className="flex min-w-0 flex-1 items-end rounded-md bg-raised pl-4 pr-1 ring-1 ring-transparent focus-within:ring-white/30">
              <textarea
                ref={composer}
                rows={1}
                className="max-h-28 min-h-10 short:min-h-9 min-w-0 flex-1 resize-none bg-transparent py-2.5 short:py-2 text-base leading-5 outline-none placeholder:text-muted"
                value={draft}
                maxLength={CHAT_MAX_CHARS}
                onChange={(e) => {
                  setDraft(e.target.value);
                  if (e.target.value) session.typing();
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault(); // Enter sends, Shift+Enter adds a line
                    e.currentTarget.form?.requestSubmit();
                  }
                }}
                aria-label="Message"
                data-chat-input
                enterKeyHint="send"
                autoComplete="off"
                placeholder="Chat with the room"
              />
              <button type="button" className="grid h-10 w-10 place-items-center rounded-md hover:bg-hover" aria-label="Emoji" onClick={() => setPicker(picker === "composer" ? null : "composer")}>
                <Icon name="smile" size={20} />
              </button>
            </div>
            <button onMouseDown={(e) => e.preventDefault()} className="grid h-11 w-11 short:h-10 short:w-10 shrink-0 place-items-center rounded-md bg-signal text-on-signal disabled:opacity-40" aria-label="Send" disabled={!draft.trim()}>
              <Icon name="send" size={18} />
            </button>
          </form>
        </div>
      )}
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
  selected: boolean;
  onSelect(): void;
  /** the reaction bar is finished with: close it */
  onDone(): void;
  canSeek: boolean;
}) {
  const { item, mine, userId, session, replyState } = props;
  const { msg, status } = item;
  const owner = useRoom((s) => s.isOwner);
  const canDelete = status === "sent" && !msg.deleted && (mine || owner);
  const iconBtn = "grid h-6 w-6 place-items-center rounded hover:bg-hover pointer-coarse:h-9 pointer-coarse:w-9";

  return (
    <div
      id={`msg-${msg.id}`}
      tabIndex={-1}
      onClick={(e) => {
        // a tap on the text selects the message (opens its toolbar); taps on buttons and links do their own thing
        if (!(e.target as HTMLElement).closest("button, a, input")) props.onSelect();
      }}
      className={`group relative flex gap-2 rounded-lg px-2 py-1 transition-colors outline-none hover:brightness-110/5 ${status === "pending" ? "opacity-50" : ""} ${status === "failed" ? "bg-danger/10" : ""}`}
    >
      <Avatar name={msg.name} size={28} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <b className="truncate text-[13px] font-medium" style={{ color: nameColor(msg.name) }}>
            {msg.name}
          </b>
          {status === "sent" && (
            <time className="font-mono text-[11px] text-muted" title={new Date(msg.t).toLocaleString()}>
              {clock(msg.t)}
            </time>
          )}
          {status === "pending" && <span className="text-[11px] text-muted">Sending…</span>}
        </div>

        {msg.replyTo && (
          <button
            className="mb-0.5 block w-full truncate rounded border-l-2 border-line bg-raised px-2 py-0.5 text-left text-xs text-muted"
            onClick={() => (replyState === "present" ? props.onJump(msg.replyTo!.id) : replyState === "not-loaded" ? session.loadOlder() : undefined)}
          >
            <b className="text-fg">{msg.replyTo.name}</b> {msg.replyTo.snippet}
            {replyState === "deleted" && <i className="ml-1">· Original deleted</i>}
            {replyState === "not-loaded" && <i className="ml-1">· Load older</i>}
          </button>
        )}

        {msg.deleted ? (
          <p className="italic text-muted">Message deleted</p>
        ) : (
          <p className="whitespace-pre-wrap break-words leading-snug">
            <RichText text={msg.text} session={session} canSeek={props.canSeek} />
          </p>
        )}
        {!msg.deleted && <LinkCards text={msg.text} session={session} />}

        {status === "failed" && (
          <p role="alert" className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-danger">
            <span>{item.error ?? "Couldn’t send."}</span>
            <button className="font-medium underline" onClick={() => session.retryChat(msg.id)}>
              Retry
            </button>
            <button className="font-medium underline" onClick={() => session.discardChat(msg.id)}>
              Delete
            </button>
          </p>
        )}

        {status === "sent" && !msg.deleted && Object.keys(msg.reactions).length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1">
            {Object.entries(msg.reactions).map(([emoji, users]) => {
              const on = !!userId && users.includes(userId);
              return (
                <button
                  key={emoji}
                  className={`rounded-md border px-2 text-xs ${on ? "border-signal bg-signal/15" : "border-line bg-raised"}`}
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
      </div>

      {status === "sent" && !msg.deleted && (
        <div className={`absolute -top-2.5 right-2 z-10 max-w-[calc(100%-1rem)] flex-wrap items-center gap-0.5 rounded-lg border border-line bg-raised px-1 py-0.5 text-sm shadow-lg group-focus-within:flex group-hover:flex ${props.selected ? "flex" : "hidden"}`}>
          {QUICK.map((e) => (
            <button
              key={e}
              className={iconBtn}
              aria-label={`React ${e}`}
              onClick={(ev) => {
                session.react(msg.id, e, !(msg.reactions[e] ?? []).includes(userId ?? ""));
                ev.currentTarget.blur(); // the bar also shows while focused
                props.onDone();
              }}
            >
              {e}
            </button>
          ))}
          <button className={iconBtn} aria-label="More reactions" onClick={() => props.setPicker(!props.picker)}>
            <Icon name="smile" size={16} />
          </button>
          <button className={iconBtn} aria-label="Reply" onClick={props.onReply}>
            <Icon name="reply" size={16} />
          </button>
          {canDelete && (
            <button className={iconBtn} aria-label="Delete message" onClick={() => session.deleteChat(msg.id)}>
              <Icon name="trash" size={16} />
            </button>
          )}
        </div>
      )}
      {props.picker && (
        <div className="fixed bottom-24 right-4 z-50 max-w-[calc(100vw-2rem)]">
          <Suspense fallback={null}>
            <EmojiPicker
              onPick={(e) => {
                session.react(msg.id, e, true);
                props.setPicker(false);
                props.onDone();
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
            <a key={i} href={t.href} target="_blank" rel="noopener noreferrer" className="text-link hover:underline">
              {t.text}
            </a>
          );
        }
        if (t.kind === "time" && canSeek) {
          return (
            <button key={i} className="rounded-sm bg-signal/15 px-1 font-mono text-[13px] text-link hover:bg-signal/25" title={`Seek to ${formatTime(t.seconds)}`} onClick={() => session.command({ name: "seek", pos: t.seconds })}>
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
        <div key={p.videoId} className="mt-1 flex items-center gap-2 rounded-lg border border-line bg-raised p-2 text-xs">
          <span className="grid h-8 w-12 shrink-0 place-items-center rounded bg-black">
            <Icon name="play" size={16} />
          </span>
          <span className="min-w-0 flex-1 truncate">YouTube video</span>
          <button
            className="rounded-md bg-signal px-3 py-1 font-medium text-on-signal"
            onClick={() => session.command({ name: "load", videoId: p.videoId, ...(p.startAt !== undefined ? { startAt: p.startAt } : {}) })}
          >
            Play now
          </button>
        </div>
      ))}
    </>
  );
}
