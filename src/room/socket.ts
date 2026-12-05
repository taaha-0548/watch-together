import type { SocketLike } from "./connector";

/** Thin adapter from the browser WebSocket to the connector's SocketLike. */
export function openRoomSocket(roomId: string): SocketLike {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${scheme}://${location.host}/ws/${roomId}`);
  const sock: SocketLike = {
    send: (data) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(data);
    },
    close: (code) => ws.close(code === 1000 || (code && code >= 3000) ? code : undefined),
    onopen: null,
    onmessage: null,
    onclose: null,
  };
  ws.onopen = () => sock.onopen?.();
  ws.onmessage = (e) => sock.onmessage?.({ data: e.data });
  ws.onclose = (e) => sock.onclose?.({ code: e.code, reason: e.reason });
  return sock;
}
