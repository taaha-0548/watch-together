import { Hono } from "hono";
import { isQuotaError, nextQuotaReset } from "../shared/quota";
import { CreateRoomBody, isValidRoomId } from "../shared/protocol";

import { sha256Hex } from "./hash";

export { RoomDO } from "./room-do";

const b64url = (bytes: Uint8Array): string => {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

const app = new Hono<{ Bindings: Env }>();

app.post("/api/rooms", async (c) => {
  const body = CreateRoomBody.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: "bad-request" }, 400);
  const roomId = b64url(crypto.getRandomValues(new Uint8Array(16))); // 128-bit
  const ownerToken = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const stub = c.env.ROOM.get(c.env.ROOM.idFromName(roomId));
  const ok = await stub.init(body.data.name || "Watch party", await sha256Hex(ownerToken), body.data.passcode);
  if (!ok) return c.json({ error: "collision" }, 500);
  return c.json({ roomId, ownerToken }, 201);
});

// @state CONN-03 — the join gate reads members over HTTP; no socket exists before the Join click.
app.get("/api/rooms/:id/preview", async (c) => {
  const id = c.req.param("id");
  if (!isValidRoomId(id)) return c.json({ error: "invalid-room" }, 400);
  let preview;
  try {
    preview = await c.env.ROOM.get(c.env.ROOM.idFromName(id)).preview();
  } catch (e) {
    if (isQuotaError(e)) return c.json({ error: "quota", resetsAt: nextQuotaReset(Date.now()) }, 503);
    throw e;
  }
  if (!preview) return c.json({ error: "room-gone" }, 404);
  return c.json(preview);
});

app.get("/ws/:id", async (c) => {
  if (c.req.header("Upgrade") !== "websocket") return c.text("Expected WebSocket", 426);
  // Same-origin only: this is a private app served from the same Worker.
  const origin = c.req.header("Origin");
  if (origin !== new URL(c.req.url).origin) return c.text("Bad origin", 403);
  const id = c.req.param("id");
  if (!isValidRoomId(id)) return c.text("Invalid room", 400);
  try {
    return await c.env.ROOM.get(c.env.ROOM.idFromName(id)).fetch(c.req.raw);
  } catch (e) {
    if (isQuotaError(e)) return c.json({ error: "quota", resetsAt: nextQuotaReset(Date.now()) }, 503);
    throw e;
  }
});

app.all("/api/*", (c) => c.json({ error: "not-found" }, 404));

export default app;
