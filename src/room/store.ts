import { create } from "zustand";
import type { Member, Playback } from "../../shared/protocol";
import type { ConnState } from "./connection";

export interface LogLine {
  id: number;
  kind: "system" | "chat";
  who?: string;
  text: string;
}

export type PlayerStatus = "loading-api" | "ready" | "blocked";

interface RoomStore {
  conn: ConnState;
  roomName: string;
  members: Member[];
  playback: Playback | null;
  lines: LogLine[];
  playerStatus: PlayerStatus;
  calibrated: boolean;
  engineSyncing: boolean;
  toast: string | null;
  set(p: Partial<Omit<RoomStore, "set" | "addLine">>): void;
  addLine(l: Omit<LogLine, "id">): void;
}

let nextId = 0;
export const useRoom = create<RoomStore>((set) => ({
  conn: { s: "gate" },
  roomName: "",
  members: [],
  playback: null,
  lines: [],
  playerStatus: "loading-api",
  calibrated: false,
  engineSyncing: true,
  toast: null,
  set: (p) => set(p),
  addLine: (l) => set((s) => ({ lines: [...s.lines, { ...l, id: nextId++ }].slice(-200) })),
}));

export type Chip = { tone: "green" | "amber" | "grey" | "red"; label: string };

/** Sync chip (spec 5.5). "Waiting for X" (grey) arrives with Wait-for-everyone in Phase 4. */
export function chipFor(s: Pick<RoomStore, "conn" | "calibrated" | "engineSyncing" | "playback">): Chip {
  if (s.conn.s === "reconnecting" || s.conn.s === "offline" || s.conn.s === "connecting" || s.conn.s === "handshaking") {
    return { tone: "red", label: "Disconnected — reconnecting" };
  }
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
