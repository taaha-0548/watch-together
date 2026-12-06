/**
 * localStorage wrapped in try/catch (private mode / blocked storage must not crash).
 * @state UI-08 — storage unavailable: reads give null, writes are dropped, the client id lives in memory; the app keeps working, session-only.
 */
export function readLocal(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
export function writeLocal(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* session-only fallback: ignore */
  }
}

export function removeLocal(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* nothing to remove */
  }
}

/**
 * @state ROOM-10 — everything this browser kept about a room that no longer exists: the name it joined with, the owner token and the passcode.
 * (The name and the shortcut setting are the person's, not the room's, and stay.)
 */
export function eraseRoomLocal(roomId: string): void {
  for (const k of ["joined", "owner", "pass"]) removeLocal(`wt.${k}.${roomId}`);
}

let memoryClientId: string | null = null;
/** Stable per browser profile (CONN-13): two tabs share it, two devices don't. */
export function getClientId(): string {
  const existing = readLocal("wt.clientId");
  if (existing && existing.length >= 8) return existing;
  const id = memoryClientId ?? crypto.randomUUID();
  memoryClientId = id;
  writeLocal("wt.clientId", id);
  return id;
}
