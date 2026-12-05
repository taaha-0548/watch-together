/**
 * Cloudflare's free-plan daily limits fail operations with errors that mention the limit; they reset at 00:00 UTC.
 * @state ROOM-09 — a quota failure is told apart from a real outage so the client can say so instead of looping.
 */
export function isQuotaError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /exceeded.*(limit|quota)|(limit|quota).*exceeded|daily .*limit|free tier limit/i.test(msg);
}

/** The next 00:00 UTC after `now` (ms). */
export function nextQuotaReset(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}
