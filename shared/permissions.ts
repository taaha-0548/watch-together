import type { Settings } from "./protocol";

export type Action = "playback" | "queue.add" | "queue.edit" | "settings" | "moderate" | "close";

/**
 * @state PERM-01 — an allowed action passes.
 * @state PERM-02 — a denied action is refused with a reason (the server turns it into PB-12: state unchanged, sender resynced).
 * The owner can always do everything.
 */
export function check(settings: Settings, action: Action, isOwner: boolean): { ok: true } | { ok: false; reason: string } {
  if (isOwner) return { ok: true };
  switch (action) {
    case "playback":
    case "queue.edit":
      return settings.control === "everyone" ? { ok: true } : { ok: false, reason: "Only the room owner can control playback." };
    case "queue.add":
      return settings.queueAdd === "everyone" ? { ok: true } : { ok: false, reason: "Only the room owner can add to the queue." };
    case "settings":
      return { ok: false, reason: "Only the room owner can change room settings." };
    case "moderate":
      return { ok: false, reason: "Only the room owner can remove people." };
    case "close":
      return { ok: false, reason: "Only the room owner can close the room." };
  }
}
