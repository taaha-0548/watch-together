import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../../shared/protocol";
import * as chat from "../../src/chat/chat-state";

const msg = (id: string, seq: number, over: Partial<ChatMessage> = {}): ChatMessage => ({
  id, seq, userId: "u1", name: "Ali", text: `text ${id}`, t: 1000 + seq, replyTo: null, deleted: false, reactions: {}, ...over,
});
const local = (id: string, t = 5000): ChatMessage => msg(id, Number.MAX_SAFE_INTEGER, { t });

describe("chat state", () => {
  it("[CHAT-01] before the snapshot arrives the list shows a skeleton; the snapshot loads history", () => {
    let s = chat.initialChat();
    expect(chat.chatView(s)).toBe("loading");
    s = chat.onWelcome(s, [msg("a", 1), msg("b", 2)], true);
    expect(chat.chatView(s)).toBe("list");
    expect(s.hasMore).toBe(true);
  });

  it("[CHAT-02] a loaded room with no messages shows the empty state", () => {
    expect(chat.chatView(chat.onWelcome(chat.initialChat(), [], false))).toBe("empty");
  });

  it("[CHAT-03] sending adds an optimistic pending bubble with the client-generated id", () => {
    let s = chat.onWelcome(chat.initialChat(), [msg("a", 1)], false);
    s = chat.addPending(s, local("mine-1"));
    expect(s.items.at(-1)).toMatchObject({ status: "pending", msg: { id: "mine-1" } });
    expect(chat.pendingIds(s)).toEqual(["mine-1"]);
    expect(chat.addPending(s, local("mine-1")).items).toHaveLength(2); // same id: no second bubble
  });

  it("[CHAT-04] a bubble sent while disconnected stays pending across the reconnect snapshot, then is resent by id", () => {
    let s = chat.onWelcome(chat.initialChat(), [msg("a", 1)], false);
    s = chat.addPending(s, local("offline-1"));
    // reconnect: a fresh snapshot arrives that does not contain it yet
    s = chat.onWelcome(s, [msg("a", 1), msg("b", 2)], false);
    expect(chat.pendingIds(s)).toEqual(["offline-1"]);
    expect(s.items.map((i) => i.msg.id)).toEqual(["a", "b", "offline-1"]);
  });

  it("[CHAT-05] the broadcast with the same id replaces the pending copy instead of duplicating it", () => {
    let s = chat.onWelcome(chat.initialChat(), [], false);
    s = chat.addPending(s, local("mine-1"));
    s = chat.onMsg(s, msg("mine-1", 7, { text: "text mine-1" }));
    expect(s.items).toHaveLength(1);
    expect(s.items[0]).toMatchObject({ status: "sent", msg: { seq: 7 } });
    // a snapshot that already contains the id also wins over the local copy
    let r = chat.addPending(chat.onWelcome(chat.initialChat(), [], false), local("x-1"));
    r = chat.onWelcome(r, [msg("x-1", 3)], false);
    expect(r.items).toHaveLength(1);
    expect(r.items[0]!.status).toBe("sent");
  });

  it("[CHAT-06] a rejected send turns red with its reason; Retry keeps the id, Delete removes the bubble", () => {
    let s = chat.addPending(chat.onWelcome(chat.initialChat(), [], false), local("m1"));
    s = chat.onRejected(s, "m1", "Too fast", true);
    expect(s.items[0]).toMatchObject({ status: "failed", error: "Too fast", retryable: true });
    const retried = chat.retry(s, "m1");
    expect(retried.items[0]).toMatchObject({ status: "pending", msg: { id: "m1" } });
    expect(retried.items[0]!.error).toBeUndefined();
    expect(chat.discard(s, "m1").items).toHaveLength(0);
    // a rejection never downgrades a message the server already stored
    const stored = chat.onMsg(retried, msg("m1", 4));
    expect(chat.onRejected(stored, "m1", "late", true).items[0]!.status).toBe("sent");
  });

  it("[CHAT-07] a reply whose original was deleted keeps the stored snippet and reports the original as deleted", () => {
    const reply = msg("r", 2, { replyTo: { id: "o", name: "Ali", snippet: "the original" } });
    let s = chat.onWelcome(chat.initialChat(), [msg("o", 1), reply], false);
    expect(chat.replyTarget(s, "o")).toBe("present");
    s = chat.onDeleted(s, "o");
    expect(chat.replyTarget(s, "o")).toBe("deleted");
    expect(s.items.find((i) => i.msg.id === "r")!.msg.replyTo!.snippet).toBe("the original");
  });

  it("[CHAT-08] a reply to something older than the loaded history is 'not-loaded' until the older page arrives", () => {
    let s = chat.onWelcome(chat.initialChat(), [msg("r", 60, { replyTo: { id: "old", name: "Bo", snippet: "way back" } })], true);
    expect(chat.replyTarget(s, "old")).toBe("not-loaded");
    expect(chat.oldestSeq(s)).toBe(60);
    s = chat.onOlder(s, [msg("old", 5)], false);
    expect(chat.replyTarget(s, "old")).toBe("present");
    expect(s.hasMore).toBe(false);
    expect(s.items[0]!.msg.id).toBe("old"); // older page goes above
  });

  it("[CHAT-09] reaction updates replace the whole server-owned set (idempotent for the client)", () => {
    let s = chat.onWelcome(chat.initialChat(), [msg("a", 1)], false);
    s = chat.onReactions(s, "a", { "👍": ["u1", "u2"] });
    s = chat.onReactions(s, "a", { "👍": ["u1", "u2"] });
    expect(s.items[0]!.msg.reactions).toEqual({ "👍": ["u1", "u2"] });
  });

  it("[CHAT-10] a deleted message becomes 'message deleted': text and reactions cleared, row kept", () => {
    let s = chat.onWelcome(chat.initialChat(), [msg("a", 1, { reactions: { "🔥": ["u1"] } })], false);
    s = chat.onDeleted(s, "a");
    expect(s.items[0]!.msg).toMatchObject({ deleted: true, text: "", reactions: {} });
  });

  it("[CHAT-11] typing indicators expire 5 s after the last refresh and never include yourself", () => {
    let s = chat.onTyping(chat.initialChat(), "u2", "Bo", 1000);
    s = chat.onTyping(s, "me", "Me", 1000);
    expect(chat.activeTypers(s, 1000, "me")).toEqual(["Bo"]);
    expect(chat.activeTypers(s, 5999, "me")).toEqual(["Bo"]);
    expect(chat.activeTypers(s, 6001, "me")).toEqual([]);
    s = chat.onTyping(s, "u2", "Bo", 5000); // refreshed
    expect(chat.activeTypers(s, 8000, "me")).toEqual(["Bo"]);
    expect(chat.activeTypers(chat.clearTyping(s, "u2"), 8000, "me")).toEqual([]);
  });

  it("[CHAT-13] HTML/script payloads stay literal text; only http(s) URLs become links", () => {
    const evil = [
      '<img src=x onerror=alert(1)>',
      "<script>alert(1)</script>",
      "javascript:alert(1)",
      "[click](javascript:alert(1))",
      "data:text/html,<b>x</b>",
    ];
    for (const e of evil) {
      const t = chat.tokenize(e);
      expect(t.every((x) => x.kind === "text" || x.kind === "time")).toBe(true);
      expect(t.map((x) => x.text).join("")).toBe(e);
    }
    const tokens = chat.tokenize("see https://example.com/a?b=1, then javascript:void(0)");
    const link = tokens.find((x) => x.kind === "link");
    expect(link).toMatchObject({ href: "https://example.com/a?b=1", text: "https://example.com/a?b=1" });
    expect(tokens.map((x) => x.text).join("")).toBe("see https://example.com/a?b=1, then javascript:void(0)");
  });

  it("timestamps like 12:30 and 1:02:03 become seek links, but not inside URLs or longer numbers", () => {
    const t = chat.tokenize("jump to 12:30 or 1:02:03 not 99:99 and https://x.com/v?t=1:30");
    const times = t.filter((x) => x.kind === "time");
    expect(times.map((x) => (x.kind === "time" ? x.seconds : 0))).toEqual([750, 3723]);
  });
});
