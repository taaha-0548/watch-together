import type { ChatMessage } from "../../shared/protocol";

export type ItemStatus = "pending" | "sent" | "failed";
export interface ChatItem {
  msg: ChatMessage;
  status: ItemStatus;
  /** Reason shown next to the red marker (CHAT-06). */
  error?: string;
  retryable?: boolean;
}

export interface ChatState {
  items: ChatItem[];
  /** Becomes true on the first welcome; false = skeleton (CHAT-01). */
  loaded: boolean;
  hasMore: boolean;
  /** userId -> { name, until } (CHAT-11). */
  typing: Record<string, { name: string; until: number }>;
}

export const TYPING_TTL_MS = 5000;
export const initialChat = (): ChatState => ({ items: [], loaded: false, hasMore: false, typing: {} });

const isLocal = (i: ChatItem) => i.status !== "sent";

/** Server rows ordered by seq, then local pending/failed bubbles in creation order. */
function order(items: ChatItem[]): ChatItem[] {
  const server = items.filter((i) => !isLocal(i)).sort((a, b) => a.msg.seq - b.msg.seq);
  const local = items.filter(isLocal).sort((a, b) => a.msg.t - b.msg.t);
  return [...server, ...local];
}

/**
 * Welcome / reconnect snapshot. Local pending and failed bubbles survive (CHAT-04) unless the snapshot already
 * contains their id (then the server copy wins: CHAT-05).
 */
export function onWelcome(state: ChatState, history: ChatMessage[], hasMore: boolean): ChatState {
  const ids = new Set(history.map((m) => m.id));
  const local = state.items.filter((i) => isLocal(i) && !ids.has(i.msg.id));
  // Older pages the user already loaded stay when they are older than the snapshot.
  const firstSeq = history[0]?.seq ?? Number.MAX_SAFE_INTEGER;
  const olderKept = state.items.filter((i) => i.status === "sent" && i.msg.seq < firstSeq);
  const items = [...olderKept, ...history.map((msg): ChatItem => ({ msg, status: "sent" })), ...local];
  return { ...state, items: order(items), loaded: true, hasMore: olderKept.length ? state.hasMore : hasMore };
}

/** @state CHAT-03 — optimistic bubble with a client-generated id, shown greyed until acknowledged. */
export function addPending(state: ChatState, msg: ChatMessage): ChatState {
  if (state.items.some((i) => i.msg.id === msg.id)) return state;
  return { ...state, items: order([...state.items, { msg, status: "pending" }]) };
}

/** @state CHAT-05 — the broadcast with the same id replaces the pending copy; it is never duplicated. */
export function onMsg(state: ChatState, msg: ChatMessage): ChatState {
  const without = state.items.filter((i) => i.msg.id !== msg.id);
  return { ...state, items: order([...without, { msg, status: "sent" }]) };
}

/** @state CHAT-06 — a rejected send turns red with a reason; the user may Retry or Delete. */
export function onRejected(state: ChatState, id: string, error: string, retryable: boolean): ChatState {
  return {
    ...state,
    items: state.items.map((i) => (i.msg.id === id && i.status !== "sent" ? { ...i, status: "failed", error, retryable } : i)),
  };
}

/** Retry keeps the same id so the server can dedupe.
 * @state CHAT-04 — pending bubbles survive reconnects (onWelcome) and are resent once with the same id. */
export function retry(state: ChatState, id: string): ChatState {
  return {
    ...state,
    items: state.items.map((i) => {
      if (i.msg.id !== id || i.status !== "failed") return i;
      return { msg: i.msg, status: "pending" };
    }),
  };
}

/** Delete a local (failed/pending) bubble that never reached the server. */
export function discard(state: ChatState, id: string): ChatState {
  return { ...state, items: state.items.filter((i) => !(i.msg.id === id && isLocal(i))) };
}

export const pendingIds = (state: ChatState): string[] => state.items.filter((i) => i.status === "pending").map((i) => i.msg.id);

export function onReactions(state: ChatState, id: string, reactions: Record<string, string[]>): ChatState {
  return { ...state, items: state.items.map((i) => (i.msg.id === id ? { ...i, msg: { ...i.msg, reactions } } : i)) };
}

/** @state CHAT-10 — rendered as "message deleted"; the row stays so replies keep working. */
export function onDeleted(state: ChatState, id: string): ChatState {
  return {
    ...state,
    items: state.items.map((i) => (i.msg.id === id ? { ...i, msg: { ...i.msg, text: "", deleted: true, reactions: {} } } : i)),
  };
}

export function onOlder(state: ChatState, messages: ChatMessage[], hasMore: boolean): ChatState {
  const have = new Set(state.items.map((i) => i.msg.id));
  const fresh = messages.filter((m) => !have.has(m.id)).map((msg): ChatItem => ({ msg, status: "sent" }));
  return { ...state, items: order([...fresh, ...state.items]), hasMore };
}

export const oldestSeq = (state: ChatState): number | null => state.items.find((i) => i.status === "sent")?.msg.seq ?? null;

export function onTyping(state: ChatState, userId: string, name: string, now: number): ChatState {
  return { ...state, typing: { ...state.typing, [userId]: { name, until: now + TYPING_TTL_MS } } };
}

/** @state CHAT-11 — entries expire 5 s after the last keystroke; a message from that user clears it at once. */
export function activeTypers(state: ChatState, now: number, selfId: string | null): string[] {
  return Object.entries(state.typing)
    .filter(([id, v]) => id !== selfId && v.until > now)
    .map(([, v]) => v.name);
}
export function clearTyping(state: ChatState, userId: string): ChatState {
  if (!(userId in state.typing)) return state;
  const rest = { ...state.typing };
  delete rest[userId];
  return { ...state, typing: rest };
}

/**
 * What the list area shows.
 * @state CHAT-01 — before the snapshot arrives: skeleton (composer already enabled).
 * @state CHAT-02 — no messages: friendly empty state.
 */
export function chatView(state: Pick<ChatState, "loaded" | "items">): "loading" | "empty" | "list" {
  if (!state.loaded) return "loading";
  return state.items.length ? "list" : "empty";
}

/**
 * What a reply quote shows.
 * @state CHAT-07 — original deleted: stored snippet + "Original deleted".
 * @state CHAT-08 — original older than the loaded history: stored snippet, with a way to load older.
 */
export function replyTarget(state: ChatState, replyId: string): "present" | "deleted" | "not-loaded" {
  const hit = state.items.find((i) => i.msg.id === replyId);
  if (!hit) return "not-loaded";
  return hit.msg.deleted ? "deleted" : "present";
}

// ---- text rendering (CHAT-13) -------------------------------------------------

export type Token =
  | { kind: "text"; text: string }
  | { kind: "link"; text: string; href: string }
  | { kind: "time"; text: string; seconds: number };

const URL_RE = /\bhttps?:\/\/[^\s<>"']+/gi;
const TIME_RE = /(?<![\d:])(?:(\d{1,2}):)?([0-5]?\d):([0-5]\d)(?![\d:])/g;

/**
 * Splits text into plain text, safe links and timestamp links. The UI renders each token as a React text node or
 * an <a rel="noopener noreferrer"> — never innerHTML.
 * @state CHAT-13 — only http(s) URLs become links; everything else stays literal text.
 */
export function tokenize(input: string): Token[] {
  const out: Token[] = [];
  let last = 0;
  const pushText = (text: string) => {
    if (!text) return;
    // timestamps only in the non-URL parts
    let from = 0;
    for (const m of text.matchAll(TIME_RE)) {
      const idx = m.index ?? 0;
      if (idx > from) out.push({ kind: "text", text: text.slice(from, idx) });
      const h = m[1] ? Number(m[1]) : 0;
      out.push({ kind: "time", text: m[0], seconds: h * 3600 + Number(m[2]) * 60 + Number(m[3]) });
      from = idx + m[0].length;
    }
    if (from < text.length) out.push({ kind: "text", text: text.slice(from) });
  };
  for (const m of input.matchAll(URL_RE)) {
    const idx = m.index ?? 0;
    pushText(input.slice(last, idx));
    // trailing punctuation belongs to the sentence, not the link
    const url = m[0].replace(/[.,;:!?)\]]+$/, "");
    let safe: string | null = null;
    try {
      const u = new URL(url);
      if (u.protocol === "http:" || u.protocol === "https:") safe = u.href;
    } catch {
      /* not a URL */
    }
    if (safe) {
      out.push({ kind: "link", text: url, href: safe });
      last = idx + url.length;
    } else {
      last = idx;
    }
  }
  pushText(input.slice(last));
  return out;
}
