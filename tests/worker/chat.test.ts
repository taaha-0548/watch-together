import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { ChatStore, CHAT_KEEP } from "../../worker/chat-store";
import { PROTOCOL_VERSION } from "../../shared/protocol";
import { connect, createRoom, join, sleep, stubFor, type TestClient } from "./helpers";

let n = 0;
const mid = () => `msg-${Date.now()}-${n++}`;
const send = (c: TestClient, text: string, extra: Record<string, unknown> = {}) => {
  const id = (extra.id as string | undefined) ?? mid();
  c.ws!.send(JSON.stringify({ type: "chat.send", id, text, ...extra }));
  return id;
};

async function ownerJoin(roomId: string, ownerToken: string, name = "Owner") {
  const c = await connect(roomId);
  c.ws!.send(JSON.stringify({ type: "hello", v: PROTOCOL_VERSION, name, clientId: `client-${name}-owner`, ownerToken }));
  const welcome = await c.nextOf("welcome");
  return { ...c, welcome };
}

describe("chat over the real Durable Object", () => {
  it("[CHAT-05] a message is persisted once and broadcast to everyone (including the sender) with the client's id", async () => {
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ali");
    const b = await join(body.roomId, "Bo");
    const id = send(a, "hello world");
    const [fromA, fromB] = await Promise.all([a.nextOf("chat.msg"), b.nextOf("chat.msg")]);
    expect(fromA.message).toMatchObject({ id, text: "hello world", name: "Ali", deleted: false, replyTo: null });
    expect(fromB.message.id).toBe(id);
    expect(fromA.message.seq).toBe(fromB.message.seq);
  });

  it("[CHAT-04] a resend with the same id (after a reconnect) is stored and broadcast once, and acked to the sender", async () => {
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ali");
    const b = await join(body.roomId, "Bo");
    const id = send(a, "once");
    await a.nextOf("chat.msg");
    await b.nextOf("chat.msg");
    b.drain();
    send(a, "once", { id }); // the client could not tell whether the first attempt arrived
    const ack = await a.nextOf("chat.msg");
    expect(ack.message.id).toBe(id);
    await sleep(150);
    expect(b.drain().filter((m) => m.type === "chat.msg")).toHaveLength(0);
    const rows = await runInDurableObject(stubFor(body.roomId), (_i, st) => st.storage.sql.exec("SELECT id FROM chat").toArray());
    expect(rows).toHaveLength(1);
  });

  it("[CHAT-01] a joiner receives the newest 50 messages in the welcome; older pages load on request", async () => {
    const { body } = await createRoom();
    await runInDurableObject(stubFor(body.roomId), (_i, st) => {
      const store = new ChatStore(st.storage.sql);
      for (let i = 0; i < 60; i++) store.add({ userId: "u0", name: "Seed" }, `seed-msg-${i}`, `m${i}`, undefined, 1000 + i);
    });
    const c = await join(body.roomId, "Late");
    expect(c.welcome.chat).toHaveLength(50);
    expect(c.welcome.hasMoreChat).toBe(true);
    expect(c.welcome.chat[0]!.text).toBe("m10");
    expect(c.welcome.chat.at(-1)!.text).toBe("m59");
    // [CHAT-08] a reply to something older than the loaded window can fetch the older page
    c.ws!.send(JSON.stringify({ type: "chat.history", beforeSeq: c.welcome.chat[0]!.seq }));
    const older = await c.nextOf("chat.older");
    expect(older.messages.map((m) => m.text)).toEqual(Array.from({ length: 10 }, (_, i) => `m${i}`));
    expect(older.hasMore).toBe(false);
  });

  it("[CHAT-06] over 5 messages in 3 s: the 6th is rejected with a retryable rate-limit that names its id", async () => {
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ali");
    for (let i = 0; i < 5; i++) send(a, `m${i}`);
    const id6 = send(a, "too fast");
    const rej = await a.nextOf("chat.rejected");
    expect(rej).toMatchObject({ id: id6, code: "rate-limited", retryable: true });
    await sleep(3100);
    send(a, "retry", { id: id6 }); // same id: allowed again after the window
    expect((await a.nextOf("chat.msg")).message.id).toBe(id6);
  });

  it("[CHAT-06] too long, empty and storage failures are rejected per message and never close the socket", async () => {
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ali");
    const long = send(a, "x".repeat(1001));
    expect(await a.nextOf("chat.rejected")).toMatchObject({ id: long, code: "too-long", retryable: false });
    const empty = send(a, "   ");
    expect(await a.nextOf("chat.rejected")).toMatchObject({ id: empty, code: "empty" });
    await runInDurableObject(stubFor(body.roomId), (_i, st) => {
      st.storage.sql.exec("DROP TABLE chat");
    });
    const failing = send(a, "will not save");
    expect(await a.nextOf("chat.rejected")).toMatchObject({ id: failing, code: "storage-failed", retryable: true });
  });

  it("[CHAT-07] a reply carries a stored snapshot that survives deletion of the original", async () => {
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ali");
    const origId = send(a, "the original text");
    await a.nextOf("chat.msg");
    send(a, "a reply", { replyTo: origId });
    const reply = (await a.nextOf("chat.msg")).message;
    expect(reply.replyTo).toEqual({ id: origId, name: "Ali", snippet: "the original text" });
    a.ws!.send(JSON.stringify({ type: "chat.delete", messageId: origId }));
    await a.nextOf("chat.deleted");
    const late = await join(body.roomId, "Late");
    const orig = late.welcome.chat.find((m) => m.id === origId)!;
    const rep = late.welcome.chat.find((m) => m.id === reply.id)!;
    expect(orig).toMatchObject({ deleted: true, text: "" });
    expect(rep.replyTo?.snippet).toBe("the original text"); // snapshot kept
  });

  it("[CHAT-09] reactions are a server-owned set per (message, emoji, user): repeated toggles are idempotent", async () => {
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ali");
    const b = await join(body.roomId, "Bo");
    const id = send(a, "react to me");
    await a.nextOf("chat.msg");
    const react = (c: TestClient, on: boolean) => c.ws!.send(JSON.stringify({ type: "chat.react", messageId: id, emoji: "👍", on }));
    react(a, true);
    react(a, true); // double tap
    react(b, true);
    await a.nextOf("chat.reactions");
    await a.nextOf("chat.reactions");
    let last = await a.nextOf("chat.reactions");
    expect(last.reactions["👍"]).toHaveLength(2);
    expect(new Set(last.reactions["👍"]).size).toBe(2);
    react(a, false);
    react(a, false);
    await a.nextOf("chat.reactions");
    last = await a.nextOf("chat.reactions");
    expect(last.reactions["👍"]).toEqual([b.welcome.userId]);
    // arbitrary strings are not accepted as an emoji
    a.ws!.send(JSON.stringify({ type: "chat.react", messageId: id, emoji: "<script>", on: true }));
    expect(await a.nextOf("error")).toMatchObject({ code: "bad-message" });
  });

  it("[CHAT-10] author or owner may delete (soft); anyone else is forbidden; there is no edit", async () => {
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ali");
    const b = await join(body.roomId, "Bo");
    const owner = await ownerJoin(body.roomId, body.ownerToken);
    const id = send(a, "to be deleted");
    await b.nextOf("chat.msg");
    b.ws!.send(JSON.stringify({ type: "chat.delete", messageId: id }));
    expect(await b.nextOf("chat.rejected")).toMatchObject({ id, code: "forbidden" });
    a.ws!.send(JSON.stringify({ type: "chat.react", messageId: id, emoji: "🔥", on: true }));
    await b.nextOf("chat.reactions");
    owner.ws!.send(JSON.stringify({ type: "chat.delete", messageId: id })); // owner moderates
    expect((await b.nextOf("chat.deleted")).messageId).toBe(id);
    const row = await runInDurableObject(stubFor(body.roomId), (_i, st) =>
      st.storage.sql.exec<{ text: string; deleted: number; reactions: string }>("SELECT text, deleted, reactions FROM chat WHERE id = ?", id).toArray()[0],
    );
    expect(row).toEqual({ text: "", deleted: 1, reactions: "{}" });
    a.ws!.send(JSON.stringify({ type: "chat.edit", messageId: id, text: "new" }));
    expect(await a.nextOf("error")).toMatchObject({ code: "bad-message" });
  });

  it("[CHAT-11] typing is relayed to others only and throttled to one per 3 s", async () => {
    const { body } = await createRoom();
    const a = await join(body.roomId, "Ali");
    const b = await join(body.roomId, "Bo");
    a.ws!.send(JSON.stringify({ type: "typing" }));
    a.ws!.send(JSON.stringify({ type: "typing" }));
    a.ws!.send(JSON.stringify({ type: "typing" }));
    expect(await b.nextOf("typing")).toMatchObject({ name: "Ali" });
    await sleep(200);
    expect(b.drain().filter((m) => m.type === "typing")).toHaveLength(0);
    expect(a.drain().filter((m) => m.type === "typing")).toHaveLength(0);
  });

  it("[CHAT-12] only the newest 500 messages are kept; older ones are trimmed", async () => {
    const { body } = await createRoom();
    const kept = await runInDurableObject(stubFor(body.roomId), (_i, st) => {
      const store = new ChatStore(st.storage.sql);
      for (let i = 0; i < CHAT_KEEP + 25; i++) store.add({ userId: "u0", name: "Seed" }, `trim-msg-${i}`, `m${i}`, undefined, 1000 + i);
      return st.storage.sql.exec<{ c: number; first: string }>("SELECT COUNT(*) AS c, (SELECT text FROM chat ORDER BY seq LIMIT 1) AS first FROM chat").toArray()[0]!;
    });
    expect(kept.c).toBe(CHAT_KEEP);
    expect(kept.first).toBe("m25");
  });
});
