import { ClientMsg, ServerMsg } from "../../shared/protocol";

/**
 * Hand-written WebSocket wrapper instead of `partysocket`.
 * Why: partysocket buffers and replays outgoing messages across reconnects by
 * default, which CONN-07 forbids for playback commands. Phase 1 has no reconnect;
 * Phase 2 adds backoff + jitter here.
 */
export interface RoomSocket {
  send(msg: ClientMsg): void;
  close(): void;
}

export interface SocketHandlers {
  onOpen(): void;
  onMessage(msg: ServerMsg): void;
  onClose(code: number): void;
}

export function connectRoom(roomId: string, h: SocketHandlers): RoomSocket {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${scheme}://${location.host}/ws/${roomId}`);
  ws.onopen = () => h.onOpen();
  ws.onmessage = (e) => {
    if (typeof e.data !== "string") return;
    try {
      const parsed = ServerMsg.safeParse(JSON.parse(e.data));
      if (parsed.success) h.onMessage(parsed.data);
    } catch {
      /* ignore malformed frames */
    }
  };
  ws.onclose = (e) => h.onClose(e.code);
  return {
    send: (msg) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
    },
    close: () => ws.close(1000),
  };
}
