import { isValidRoomId } from "../../shared/protocol";

export type Route =
  | { kind: "home" }
  | { kind: "room"; roomId: string }
  | { kind: "invalid-room" };

/**
 * @state CONN-01 — no room id in the URL => home screen, no socket, no player.
 * @state CONN-02 — a room id that fails the format check => invalid-link screen,
 *   no socket is ever opened for it.
 */
export function parseRoute(pathname: string): Route {
  const m = /^\/r\/([^/]*)\/?$/.exec(pathname);
  if (!m) return { kind: "home" };
  const id = m[1] ?? "";
  return isValidRoomId(id) ? { kind: "room", roomId: id } : { kind: "invalid-room" };
}
