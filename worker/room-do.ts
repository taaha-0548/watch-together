import { DurableObject } from "cloudflare:workers";
import {
  CLOSE,
  ClientMsg,
  MAX_FRAME_CHARS,
  PROTOCOL_VERSION,
  type Member,
  type Preview,
  type ServerMsg,
} from "../shared/protocol";


/** Per-socket data kept via serializeAttachment (limit 16,384 bytes; we use ~100). */
interface Attachment {
  userId: string;
  name: string;
  clientId: string;
}

const send = (ws: WebSocket, msg: ServerMsg) => ws.send(JSON.stringify(msg));

export class RoomDO extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Minimal constructor work: it re-runs after every hibernation wake-up.
    // All state lives in SQLite + socket attachments, never only in memory.
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(
        "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
      );
    });
  }

  private getMeta(key: string): string | null {
    const rows = this.ctx.storage.sql
      .exec<{ value: string }>("SELECT value FROM meta WHERE key = ?", key)
      .toArray();
    return rows[0]?.value ?? null;
  }

  // @state ROOM-01
  private isCreated(): boolean {
    return this.getMeta("owner_hash") !== null;
  }

  /**
   * RPC, called only by POST /api/rooms.
   * @state ROOM-02 — everything is persisted before the caller can return 201.
   */
  async init(roomName: string, ownerHash: string): Promise<boolean> {
    if (this.isCreated()) return false; // never overwrite an existing room
    this.ctx.storage.transactionSync(() => {
      const put = (k: string, v: string) =>
        this.ctx.storage.sql.exec(
          "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)",
          k,
          v,
        );
      put("room_name", roomName);
      put("owner_hash", ownerHash);
      put("created_at", String(Date.now()));
    });
    return true;
  }

  /** RPC for the join gate. Returns null when the room does not exist. */
  async preview(): Promise<Preview | null> {
    if (!this.isCreated()) return null;
    return {
      roomName: this.getMeta("room_name") ?? "",
      passcodeRequired: false, // passcodes land in Phase 4
      members: this.members().map((m) => m.name),
    };
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected WebSocket", { status: 426 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];

    if (!this.isCreated()) {
      // @state ROOM-01 — an unknown id must never create a room. Accept only to
      // deliver a typed close reason; this socket is not hibernatable and is
      // closed immediately.
      server.accept();
      server.close(CLOSE.roomGone, "room-gone");
      return new Response(null, { status: 101, webSocket: client });
    }

    // Hibernation API: NOT server.accept() + addEventListener.
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  private attachment(ws: WebSocket): Attachment | null {
    return (ws.deserializeAttachment() as Attachment | null) ?? null;
  }

  /** @state ROOM-05 — rebuilt from live sockets + attachments, never from fields. */
  private members(exclude?: WebSocket): Member[] {
    const out: Member[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      const a = this.attachment(ws);
      if (a) out.push({ userId: a.userId, name: a.name });
    }
    return out;
  }

  private broadcast(msg: ServerMsg, exclude?: WebSocket) {
    const data = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws !== exclude && this.attachment(ws)) ws.send(data);
    }
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    if (typeof raw !== "string" || raw.length > MAX_FRAME_CHARS) {
      send(ws, { type: "error", code: "too-big", message: "Message too large" });
      ws.close(CLOSE.tooBig, "too-big");
      return;
    }
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      send(ws, { type: "error", code: "bad-message", message: "Invalid JSON" });
      return;
    }
    const parsed = ClientMsg.safeParse(json);
    if (!parsed.success) {
      send(ws, { type: "error", code: "bad-message", message: "Invalid message" });
      return;
    }
    const msg = parsed.data;
    const att = this.attachment(ws);

    if (msg.type === "hello") {
      // @state CONN-12 — protocol version gate; no partial operation.
      if (msg.v !== PROTOCOL_VERSION) {
        send(ws, {
          type: "error",
          code: "version-mismatch",
          message: "Update available — reload",
        });
        ws.close(CLOSE.versionMismatch, "version-mismatch");
        return;
      }
      const userId = att?.userId ?? crypto.randomUUID();
      ws.serializeAttachment({
        userId,
        name: msg.name,
        clientId: msg.clientId,
      } satisfies Attachment);
      send(ws, {
        type: "welcome",
        v: PROTOCOL_VERSION,
        userId,
        roomName: this.getMeta("room_name") ?? "",
        members: this.members(),
      });
      this.broadcast({ type: "members", members: this.members() }, ws);
      return;
    }

    if (!att) {
      send(ws, { type: "error", code: "no-hello", message: "Send hello first" });
      return;
    }
    // msg.type === "echo"
    this.broadcast({
      type: "echo",
      from: { userId: att.userId, name: att.name },
      text: msg.text,
      t: Date.now(),
    });
  }

  async webSocketClose(ws: WebSocket, code: number) {
    // Reply to complete the closing handshake (doc: skip reserved codes).
    if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) {
      ws.close(code);
    } else {
      ws.close();
    }
    this.broadcast({ type: "members", members: this.members(ws) }, ws);
  }

  async webSocketError(ws: WebSocket) {
    ws.close();
    this.broadcast({ type: "members", members: this.members(ws) }, ws);
  }
}
