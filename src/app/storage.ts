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
