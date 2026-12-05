import { env, exports } from "cloudflare:workers";
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { CLOSE, PROTOCOL_VERSION, type ServerMsg } from "../../shared/protocol";

const ORIGIN = "http://example.com";
const sha256Hex = async (s: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");

async function createRoom(name = "Test room") {
  const res = await exports.default.fetch(`${ORIGIN}/api/rooms`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }),
  });
  return { res, body: (await res.json()) as { roomId: string; ownerToken: string } };
}

const stubFor = (roomId: string) => env.ROOM.get(env.ROOM.idFromName(roomId));

/** Opens a client WebSocket through the real Worker route and queues messages. */
async function connect(roomId: string, origin: string | null = ORIGIN) {
  const headers: Record<string, string> = { Upgrade: "websocket" };
  if (origin) headers.Origin = origin;
  const res = await exports.default.fetch(`${ORIGIN}/ws/${roomId}`, { headers });
  const ws = res.webSocket;
  if (!ws) return { res, ws: null, next: async () => null as ServerMsg | null, closed: Promise.resolve(0) };
  const queue: ServerMsg[] = [];
  let wake: (() => void) | null = null;
  const closed = new Promise<number>((resolve) =>
    ws.addEventListener("close", (e) => resolve(e.code)),
  );
  ws.addEventListener("message", (e) => {
    queue.push(JSON.parse(e.data as string) as ServerMsg);
    wake?.();
  });
  ws.accept();
  const next = async (): Promise<ServerMsg> => {
    while (!queue.length) await new Promise<void>((r) => ((wake = r), setTimeout(r, 2000)));
    return queue.shift()!;
  };
  return { res, ws, next, closed };
}

const hello = (name: string, v = PROTOCOL_VERSION) =>
  JSON.stringify({ type: "hello", v, name, clientId: `client-${name}-12345` });

describe("RoomDO", () => {
  it("[ROOM-02] POST /api/rooms persists settings + hashed owner token before returning 201", async () => {
    const { res, body } = await createRoom("Movie night");
    expect(res.status).toBe(201);
    expect(body.roomId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const rows = await runInDurableObject(stubFor(body.roomId), (_i, state) =>
      Object.fromEntries(
        state.storage.sql.exec<{ key: string; value: string }>("SELECT key, value FROM meta").toArray().map((r) => [r.key, r.value]),
      ),
    );
    expect(rows.room_name).toBe("Movie night");
    expect(rows.owner_hash).toBe(await sha256Hex(body.ownerToken));
    expect(rows.owner_hash).not.toBe(body.ownerToken); // only the hash is stored
  });

  it("[ROOM-01] connecting to an uncreated id never creates it; client gets a typed close", async () => {
    const roomId = "B".repeat(22);
    const { closed } = await connect(roomId);
    expect(await closed).toBe(CLOSE.roomGone);
    const meta = await runInDurableObject(stubFor(roomId), (_i, state) =>
      state.storage.sql.exec("SELECT key FROM meta").toArray(),
    );
    expect(meta).toHaveLength(0);
    const prev = await exports.default.fetch(`${ORIGIN}/api/rooms/${roomId}/preview`);
    expect(prev.status).toBe(404);
  });

  it("[CONN-12] hello with a different protocol version is rejected with a typed close", async () => {
    const { body } = await createRoom();
    const c = await connect(body.roomId);
    c.ws!.send(hello("Sam", PROTOCOL_VERSION + 1));
    expect(await c.next()).toMatchObject({ type: "error", code: "version-mismatch" });
    expect(await c.closed).toBe(CLOSE.versionMismatch);
  });

  it("[ROOM-05] after eviction (hibernation) the room still works from storage + socket attachments", async () => {
    const { body } = await createRoom("Hibernate me");
    const a = await connect(body.roomId);
    a.ws!.send(hello("Ali"));
    expect(await a.next()).toMatchObject({ type: "welcome", roomName: "Hibernate me" });
    const b = await connect(body.roomId);
    b.ws!.send(hello("Bo"));
    expect(await b.next()).toMatchObject({ type: "welcome" });
    expect(await a.next()).toMatchObject({ type: "members" });

    // Evict: in-memory state is dropped, sockets are kept hibernated.
    await evictDurableObject(stubFor(body.roomId));

    // A message to the woken object is delivered to BOTH sockets, with names
    // recovered from the serialized attachments (constructor re-ran).
    a.ws!.send(JSON.stringify({ type: "echo", text: "still here?" }));
    expect(await a.next()).toMatchObject({ type: "echo", text: "still here?", from: { name: "Ali" } });
    expect(await b.next()).toMatchObject({ type: "echo", text: "still here?", from: { name: "Ali" } });
    const prev = await exports.default.fetch(`${ORIGIN}/api/rooms/${body.roomId}/preview`);
    expect((await prev.json()) as { members: string[] }).toMatchObject({ members: expect.arrayContaining(["Ali", "Bo"]) });
  });

  it("rejects WebSocket upgrades from a foreign Origin and with no hello", async () => {
    const { body } = await createRoom();
    const bad = await connect(body.roomId, "http://evil.example");
    expect(bad.res.status).toBe(403);
    const c = await connect(body.roomId);
    c.ws!.send(JSON.stringify({ type: "echo", text: "hi" }));
    expect(await c.next()).toMatchObject({ type: "error", code: "no-hello" });
  });
});
