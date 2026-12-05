import { create } from "zustand";
import { DEFAULT_SETTINGS, type OwnerState, type RoomFlags, type Member, type Playback, type QueueItem, type Settings, type VideoInfo } from "../../shared/protocol";
import { initialChat, type ChatState } from "../chat/chat-state";
import type { ConnState } from "./connection";

export interface LogLine {
  id: number;
  /** ms epoch, used to interleave system lines with chat. */
  t: number;
  text: string;
}

export type PlayerStatus = "loading-api" | "ready" | "blocked";

interface RoomStore {
  conn: ConnState;
  roomName: string;
  members: Member[];
  playback: Playback | null;
  queue: QueueItem[];
  settings: Settings;
  /** The current video cannot play (PLY-09); skipAt is a local Date.now() deadline. */
  /** The browser blocked autoplay (PLY-10): show the Tap to start banner. */
  autoplayBlocked: boolean;
  /** Who owns the room now, and who may claim it after 10 minutes away (PERM-05). */
  owner: OwnerState;
  /** Passcode set / room locked (owner dialog). */
  room: RoomFlags;
  /** Live/upcoming detection result for the current video (section 4.8). */
  videoInfo: VideoInfo | null;
  /** Our own player looks like it is showing an ad (PLY-11). */
  adSuspected: boolean;
  /** Who the room is waiting for (SYNC-10); empty = not waiting. */
  waiting: string[];
  unplayable: { videoId: string; code: number; reason: string; skipAt: number | null } | null;
  /** System lines (joins, play/pause...). Chat itself lives in `chat`. */
  lines: LogLine[];
  chat: ChatState;
  userId: string | null;
  /** Holder of the owner token (the server re-checks every owner action). */
  isOwner: boolean;
  replyTo: string | null;
  playerStatus: PlayerStatus;
  calibrated: boolean;
  engineSyncing: boolean;
  toast: string | null;
  set(p: Partial<Omit<RoomStore, "set" | "addLine" | "updateChat">>): void;
  addLine(l: Omit<LogLine, "id" | "t">): void;
  updateChat(fn: (c: ChatState) => ChatState): void;
}

let nextId = 0;
export const useRoom = create<RoomStore>((set) => ({
  conn: { s: "gate" },
  roomName: "",
  members: [],
  playback: null,
  queue: [],
  settings: DEFAULT_SETTINGS,
  unplayable: null,
  autoplayBlocked: false,
  adSuspected: false,
  videoInfo: null,
  room: { locked: false, passcode: false },
  owner: { userId: null, claimUserId: null },
  waiting: [],
  lines: [],
  chat: initialChat(),
  userId: null,
  isOwner: false,
  replyTo: null,
  playerStatus: "loading-api",
  calibrated: false,
  engineSyncing: true,
  toast: null,
  set: (p) => set(p),
  addLine: (l) => set((s) => ({ lines: [...s.lines, { ...l, id: nextId++, t: Date.now() }].slice(-200) })),
  updateChat: (fn) => set((s) => ({ chat: fn(s.chat) })),
}));

export type Chip = { tone: "green" | "amber" | "grey" | "red"; label: string };

/** Sync chip (spec 5.5). "Waiting for X" (grey) arrives with Wait-for-everyone in Phase 4. */
export function chipFor(s: Pick<RoomStore, "conn" | "calibrated" | "engineSyncing" | "playback"> & { waiting?: string[] }): Chip {
  if (s.conn.s === "reconnecting" || s.conn.s === "offline" || s.conn.s === "connecting" || s.conn.s === "handshaking") {
    return { tone: "red", label: "Disconnected — reconnecting" };
  }
  if (s.playback?.kind === "live") return { tone: "grey", label: "Live, not synced" };
  if (s.waiting && s.waiting.length > 0) return { tone: "grey", label: `Waiting for ${s.waiting.join(", ")}` };
  if (!s.calibrated || (s.playback?.videoId && s.engineSyncing)) return { tone: "amber", label: "Syncing…" };
  return { tone: "green", label: "In sync" };
}

/**
 * What to show over/under the player area (spec PLY-02/03).
 * @state PLY-03 — room has no video yet: the "Paste a YouTube link" card.
 * @state PLY-02 — the YouTube script was blocked / timed out: banner with Retry (chat keeps working).
 */
export function playerNotice(playerStatus: PlayerStatus, pb: Pick<Playback, "videoId"> | null): "blocked" | "empty" | null {
  if (playerStatus === "blocked") return "blocked";
  return pb?.videoId ? null : "empty";
}
