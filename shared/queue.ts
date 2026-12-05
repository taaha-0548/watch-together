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

/**
 * What plays next. Manual: the first item. Vote: the most votes; equal votes go to whichever was added first.
 * @state QUEUE-10 — a tie is decided by position in the added order, so it is the same for everyone and every time.
 */
export function nextIndex(queue: QueueItem[], mode: "manual" | "vote"): number {
  if (queue.length === 0 || mode === "manual") return queue.length ? 0 : -1;
  let best = 0;
  for (let i = 1; i < queue.length; i++) if (queue[i]!.votes.length > queue[best]!.votes.length) best = i;
  return best;
}

/** The order people see: manual as added; vote mode by votes (stable, so ties keep the added order). */
export function orderedQueue(queue: QueueItem[], mode: "manual" | "vote"): QueueItem[] {
  if (mode === "manual") return queue;
  return queue.map((item, i) => ({ item, i })).sort((a, b) => b.item.votes.length - a.item.votes.length || a.i - b.i).map((x) => x.item);
}

/** Add or remove one person's vote (one vote per person per item). Unknown items change nothing. */
export function setVote(queue: QueueItem[], itemId: string, userId: string, on: boolean): QueueItem[] {
  const item = queue.find((q) => q.id === itemId);
  if (!item || item.votes.includes(userId) === on) return queue;
  return queue.map((q) => (q.id === itemId ? { ...q, votes: on ? [...q.votes, userId] : q.votes.filter((v) => v !== userId) } : q));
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

/** The item that plays next under the room's queue mode, and the rest (auto-advance, PB-06). */
export function takeNext(queue: QueueItem[], mode: "manual" | "vote"): { item: QueueItem; rest: QueueItem[] } | null {
  const at = nextIndex(queue, mode);
  return at < 0 ? null : takeItem(queue, queue[at]!.id);
}

/** A specific item ("Play now"), or the first, and the rest. */
export function takeItem(queue: QueueItem[], id?: string): { item: QueueItem; rest: QueueItem[] } | null {
  const item = id ? queue.find((q) => q.id === id) : queue[0];
  if (!item) return null;
  return { item, rest: removeItem(queue, item.id) };
}
