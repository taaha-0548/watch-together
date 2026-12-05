/** localStorage wrapped in try/catch (private mode / blocked storage must not crash). */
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
