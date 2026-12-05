import type { QueueItem } from "./protocol";

/** QUEUE-11 */
export const QUEUE_LIMIT = 200;

/** @state QUEUE-01 — a room starts with no items (the client shows the empty state with how to add one). */
export const EMPTY_QUEUE: QueueItem[] = [];

export type QueueResult = { ok: true; queue: QueueItem[]; duplicate?: boolean } | { ok: false; reason: string };

/**
 * @state QUEUE-11 — more than 200 items is rejected with a message.
 * @state QUEUE-03 — the same video may be queued again; every add is its own item, and the adder is told.
 */
export function addItem(queue: QueueItem[], item: QueueItem): QueueResult {
  if (queue.length >= QUEUE_LIMIT) return { ok: false, reason: `The queue is full (${QUEUE_LIMIT} videos). Remove one to add another.` };
  if (queue.some((q) => q.id === item.id)) return { ok: true, queue }; // retried send: idempotent
  const duplicate = queue.some((q) => q.videoId === item.videoId);
  return { ok: true, queue: [...queue, item], duplicate };
}

export function removeItem(queue: QueueItem[], id: string): QueueItem[] {
  return queue.filter((q) => q.id !== id);
}

/**
 * @state QUEUE-07 — moves use item ids, never indexes, and are applied in arrival order, so two people
 * reordering at once cannot move the wrong item. `beforeId: null` means "to the end"; an unknown id is a no-op.
 */
export function moveItem(queue: QueueItem[], id: string, beforeId: string | null): QueueItem[] {
  const item = queue.find((q) => q.id === id);
  if (!item || id === beforeId) return queue;
  const rest = queue.filter((q) => q.id !== id);
  if (beforeId === null) return [...rest, item];
  const at = rest.findIndex((q) => q.id === beforeId);
  if (at < 0) return queue; // the item it was dropped before is gone: keep the order as it is
  return [...rest.slice(0, at), item, ...rest.slice(at)];
}

/** First item and the rest, for auto-advance (PB-06 → PB-04) and "Play now". */
export function takeItem(queue: QueueItem[], id?: string): { item: QueueItem; rest: QueueItem[] } | null {
  const item = id ? queue.find((q) => q.id === id) : queue[0];
  if (!item) return null;
  return { item, rest: removeItem(queue, item.id) };
}
