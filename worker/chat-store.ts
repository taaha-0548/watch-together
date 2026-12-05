import { CHAT_MAX_CHARS, type ChatMessage, type ChatRejectCode } from "../shared/protocol";

/** Max messages kept per room (spec 5.9 / CHAT-12). */
export const CHAT_KEEP = 500;
export const CHAT_PAGE = 50;
/** Per-connection rate limit: 5 messages / 3 s (spec 5.6). */
export const RATE_LIMIT_COUNT = 5;
export const RATE_LIMIT_WINDOW_MS = 3000;
export const TYPING_THROTTLE_MS = 3000;
const SNIPPET_CHARS = 80;

interface Row {
  id: string;
  seq: number;
  user_id: string;
  name: string;
  text: string;
  t: number;
  reply_id: string | null;
  reply_name: string | null;
  reply_snippet: string | null;
  deleted: number;
  reactions: string;
  [key: string]: SqlStorageValue;
}

const toMessage = (r: Row): ChatMessage => ({
  id: r.id,
  seq: r.seq,
  userId: r.user_id,
  name: r.name,
  text: r.deleted ? "" : r.text,
  t: r.t,
  replyTo: r.reply_id ? { id: r.reply_id, name: r.reply_name ?? "", snippet: r.reply_snippet ?? "" } : null,
  deleted: r.deleted === 1,
  reactions: r.deleted ? {} : (JSON.parse(r.reactions) as Record<string, string[]>),
});

export function ensureChatSchema(sql: SqlStorage) {
  sql.exec(`CREATE TABLE IF NOT EXISTS chat (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    text TEXT NOT NULL,
    t INTEGER NOT NULL,
    reply_id TEXT,
    reply_name TEXT,
    reply_snippet TEXT,
    deleted INTEGER NOT NULL DEFAULT 0,
    reactions TEXT NOT NULL DEFAULT '{}'
  )`);
}

export type SendResult =
  | { ok: true; message: ChatMessage; duplicate: boolean }
  | { ok: false; code: ChatRejectCode; message: string; retryable: boolean };

/** Pure rate-limit check over a list of recent send timestamps. Returns the pruned list, or null when limited. */
export function checkRate(recent: number[], now: number): number[] | null {
  const kept = recent.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
  if (kept.length >= RATE_LIMIT_COUNT) return null;
  return [...kept, now];
}

export class ChatStore {
  constructor(private sql: SqlStorage) {}

  get(id: string): ChatMessage | null {
    const r = this.sql.exec<Row>("SELECT * FROM chat WHERE id = ?", id).toArray()[0];
    return r ? toMessage(r) : null;
  }

  /** Newest `limit` messages (ascending) and whether older ones exist. */
  latest(limit = CHAT_PAGE): { messages: ChatMessage[]; hasMore: boolean } {
    return this.page(Number.MAX_SAFE_INTEGER, limit);
  }

  page(beforeSeq: number, limit = CHAT_PAGE): { messages: ChatMessage[]; hasMore: boolean } {
    const rows = this.sql
      .exec<Row>("SELECT * FROM chat WHERE seq < ? ORDER BY seq DESC LIMIT ?", beforeSeq, limit + 1)
      .toArray();
    const hasMore = rows.length > limit;
    return { messages: rows.slice(0, limit).reverse().map(toMessage), hasMore };
  }

  /**
   * @state CHAT-05 — a message id is stored once; a resend (CHAT-04) returns the stored copy so the
   * client can replace its pending bubble instead of duplicating it.
   * @state CHAT-12 — only the newest CHAT_KEEP rows are kept; replies keep their own snapshot (CHAT-07).
   */
  add(by: { userId: string; name: string }, id: string, rawText: string, replyTo: string | undefined, now: number): SendResult {
    const existing = this.get(id);
    if (existing) return { ok: true, message: existing, duplicate: true };
    const text = rawText.trim();
    if (!text) return { ok: false, code: "empty", message: "Type a message first.", retryable: false };
    if ([...text].length > CHAT_MAX_CHARS) {
      return { ok: false, code: "too-long", message: `Messages are limited to ${CHAT_MAX_CHARS} characters.`, retryable: false };
    }
    const reply = replyTo ? this.get(replyTo) : null;
    try {
      this.sql.exec(
        "INSERT INTO chat (id, user_id, name, text, t, reply_id, reply_name, reply_snippet) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        id,
        by.userId,
        by.name,
        text,
        now,
        reply?.id ?? null,
        reply?.name ?? null,
        reply ? (reply.deleted ? "" : [...reply.text].slice(0, SNIPPET_CHARS).join("")) : null,
      );
      this.sql.exec("DELETE FROM chat WHERE seq <= (SELECT MAX(seq) FROM chat) - ?", CHAT_KEEP);
    } catch {
      return { ok: false, code: "storage-failed", message: "Couldn’t save that message. Retry.", retryable: true };
    }
    return { ok: true, message: this.get(id)!, duplicate: false };
  }

  /** @state CHAT-09 — the server owns the set per (message, emoji, user); `on` is absolute, so repeats are idempotent. */
  react(messageId: string, emoji: string, userId: string, on: boolean): Record<string, string[]> | null {
    const r = this.sql.exec<Row>("SELECT * FROM chat WHERE id = ?", messageId).toArray()[0];
    if (!r || r.deleted) return null;
    const reactions = JSON.parse(r.reactions) as Record<string, string[]>;
    const users = new Set(reactions[emoji] ?? []);
    if (on) users.add(userId);
    else users.delete(userId);
    if (users.size) reactions[emoji] = [...users];
    else delete reactions[emoji];
    this.sql.exec("UPDATE chat SET reactions = ? WHERE id = ?", JSON.stringify(reactions), messageId);
    return reactions;
  }

  /**
   * @state CHAT-10 — soft delete: text cleared, reactions dropped, row kept so replies keep working (CHAT-07).
   * There is deliberately no edit operation.
   */
  remove(messageId: string, requesterId: string, isOwner: boolean): "ok" | "forbidden" | "not-found" {
    const r = this.sql.exec<Row>("SELECT * FROM chat WHERE id = ?", messageId).toArray()[0];
    if (!r) return "not-found";
    if (r.user_id !== requesterId && !isOwner) return "forbidden";
    this.sql.exec("UPDATE chat SET deleted = 1, text = '', reactions = '{}' WHERE id = ?", messageId);
    return "ok";
  }
}
