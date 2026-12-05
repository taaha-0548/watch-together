import { env, exports } from "cloudflare:workers";
import { PROTOCOL_VERSION, type CmdBody, type ServerMsg } from "../../shared/protocol";

export const ORIGIN = "http://example.com";

export const sha256Hex = async (s: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");

export async function createRoom(name = "Test room") {
  const res = await exports.default.fetch(`${ORIGIN}/api/rooms`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }),
  });
  return { res, body: (await res.json()) as { roomId: string; ownerToken: string } };
}

export const stubFor = (roomId: string) => env.ROOM.get(env.ROOM.idFromName(roomId));

export interface TestClient {
  res: Response;
  ws: WebSocket | null;
  /** Next queued message (waits up to 2 s; null on timeout). */
  next(): Promise<ServerMsg | null>;
  /** Next message of a given type, skipping others. */
  nextOf<T extends ServerMsg["type"]>(type: T): Promise<Extract<ServerMsg, { type: T }>>;
  /** Everything received so far without waiting. */
  drain(): ServerMsg[];
  closed: Promise<number>;
}

/** Opens a client WebSocket through the real Worker route and queues messages. */
export async function connect(roomId: string, origin: string | null = ORIGIN): Promise<TestClient> {
  const headers: Record<string, string> = { Upgrade: "websocket" };
  if (origin) headers.Origin = origin;
  const res = await exports.default.fetch(`${ORIGIN}/ws/${roomId}`, { headers });
  const ws = res.webSocket;
  if (!ws) {
    return { res, ws: null, next: async () => null, nextOf: async () => { throw new Error("no socket"); }, drain: () => [], closed: Promise.resolve(0) };
  }
  const queue: ServerMsg[] = [];
  let wake: (() => void) | null = null;
  const closed = new Promise<number>((resolve) => ws.addEventListener("close", (e) => resolve(e.code)));
  ws.addEventListener("message", (e) => {
    queue.push(JSON.parse(e.data as string) as ServerMsg);
    wake?.();
  });
  ws.accept();
  const next = async (): Promise<ServerMsg | null> => {
    const deadline = Date.now() + 2000;
    while (!queue.length && Date.now() < deadline) {
      await new Promise<void>((r) => {
        wake = r;
        setTimeout(r, 50);
      });
    }
    return queue.shift() ?? null;
  };
  const nextOf = async <T extends ServerMsg["type"]>(type: T) => {
    for (;;) {
      const m = await next();
      if (!m) throw new Error(`timed out waiting for ${type}`);
      if (m.type === type) return m as Extract<ServerMsg, { type: T }>;
    }
  };
  return { res, ws, next, nextOf, drain: () => queue.splice(0), closed };
}

export const hello = (name: string, v = PROTOCOL_VERSION, clientId = `client-${name}-12345`) =>
  JSON.stringify({ type: "hello", v, name, clientId });

export const cmd = (c: CmdBody) => JSON.stringify({ type: "cmd", cmd: c });

/** Connect + hello + wait for welcome. */
export async function join(roomId: string, name: string, clientId?: string) {
  const c = await connect(roomId);
  c.ws!.send(hello(name, PROTOCOL_VERSION, clientId));
  const welcome = await c.nextOf("welcome");
  return { ...c, welcome };
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
