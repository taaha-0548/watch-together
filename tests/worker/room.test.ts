import { exports } from "cloudflare:workers";
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { CLOSE, PROTOCOL_VERSION } from "../../shared/protocol";
import { ORIGIN, connect, createRoom, hello, sha256Hex, stubFor } from "./helpers";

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
    await a.nextOf("members");

    // Evict: in-memory state is dropped, sockets are kept hibernated.
    await evictDurableObject(stubFor(body.roomId));

    // A message to the woken object is delivered to BOTH sockets, with names
    // recovered from the serialized attachments (constructor re-ran).
    a.ws!.send(JSON.stringify({ type: "chat.send", id: "msg-after-evict-1", text: "still here?" }));
    expect((await a.nextOf("chat.msg")).message).toMatchObject({ text: "still here?", name: "Ali" });
    expect((await b.nextOf("chat.msg")).message).toMatchObject({ text: "still here?", name: "Ali" });
    const prev = await exports.default.fetch(`${ORIGIN}/api/rooms/${body.roomId}/preview`);
    expect((await prev.json()) as { members: string[] }).toMatchObject({ members: expect.arrayContaining(["Ali", "Bo"]) });
  });

  it("rejects WebSocket upgrades from a foreign Origin and with no hello", async () => {
    const { body } = await createRoom();
    const bad = await connect(body.roomId, "http://evil.example");
    expect(bad.res.status).toBe(403);
    const c = await connect(body.roomId);
    c.ws!.send(JSON.stringify({ type: "chat.send", id: "msg-before-hello", text: "hi" }));
    expect(await c.next()).toMatchObject({ type: "error", code: "no-hello" });
  });
});
