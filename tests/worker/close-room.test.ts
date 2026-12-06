import { exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { CLOSE, PROTOCOL_VERSION } from "../../shared/protocol";
import { ORIGIN, connect, createRoom, join, sleep, stubFor, type TestClient } from "./helpers";

const send = (c: TestClient, msg: object) => c.ws!.send(JSON.stringify(msg));
const closeInfo = (c: TestClient) => new Promise<{ code: number; reason: string }>((resolve) => c.ws!.addEventListener("close", (e) => resolve({ code: e.code, reason: e.reason })));

async function ownerJoin(room: { roomId: string; ownerToken: string }) {
  const c = await connect(room.roomId);
  send(c, { type: "hello", v: PROTOCOL_VERSION, name: "Owner", clientId: "client-Owner-12345", ownerToken: room.ownerToken });
  await c.nextOf("welcome");
  return c;
}

const tables = (roomId: string) =>
  runInDurableObject(stubFor(roomId), (_i, state) => ({
    meta: state.storage.sql.exec("SELECT key FROM meta").toArray().length,
    deadlines: state.storage.sql.exec("SELECT kind FROM deadlines").toArray().length,
    chat: state.storage.sql.exec("SELECT id FROM chat").toArray().length,
  }));

describe("closing a room", () => {
  it("[ROOM-10] the owner closes the room: every socket gets 4009, all stored data and the alarm are erased, and the link answers 'gone'", async () => {
    const room = await createRoom();
    const owner = await ownerJoin(room.body);
    const bo = await join(room.body.roomId, "Bo");
    send(bo, { type: "chat.send", id: "msg-close-0001", text: "hello" });
    await bo.nextOf("chat.msg");
    send(owner, { type: "queue.add", id: "queue-close-0001", videoId: "dQw4w9WgXcQ" });
    await owner.nextOf("queue");
    expect((await tables(room.body.roomId)).chat).toBeGreaterThan(0);

    const ownerClosed = closeInfo(owner);
    const boClosed = closeInfo(bo);
    send(owner, { type: "room.close" });
    expect(await ownerClosed).toEqual({ code: CLOSE.closed, reason: "closed" });
    expect(await boClosed).toEqual({ code: CLOSE.closed, reason: "closed" });

    await sleep(100); // let the close handlers run: they must not write anything back
    expect(await tables(room.body.roomId)).toEqual({ meta: 0, deadlines: 0, chat: 0 });
    const alarm = await runInDurableObject(stubFor(room.body.roomId), (_i, state) => state.storage.getAlarm());
    expect(alarm).toBeNull();
    expect((await exports.default.fetch(`${ORIGIN}/api/rooms/${room.body.roomId}/preview`)).status).toBe(404);
    expect(await (await connect(room.body.roomId)).closed).toBe(CLOSE.roomGone);
  });

  it("[ROOM-10] only the owner can close the room; a member's attempt is refused and the room stays", async () => {
    const room = await createRoom();
    const owner = await ownerJoin(room.body);
    const bo = await join(room.body.roomId, "Bo");
    send(bo, { type: "room.close" });
    expect((await bo.nextOf("error")).code).toBe("forbidden");
    expect((await exports.default.fetch(`${ORIGIN}/api/rooms/${room.body.roomId}/preview`)).status).toBe(200);
    owner.ws!.close(1000);
    bo.ws!.close(1000);
  });

  it("[ROOM-07] an empty room is scheduled to expire one day after it was last used", async () => {
    const room = await createRoom();
    const rows = await runInDurableObject(stubFor(room.body.roomId), (_i, state) => state.storage.sql.exec<{ at: number }>("SELECT at FROM deadlines WHERE kind = 'expire'").toArray());
    const ms = rows[0]!.at - Date.now();
    expect(ms).toBeGreaterThan(23 * 3600_000);
    expect(ms).toBeLessThanOrEqual(24 * 3600_000);
  });
});
