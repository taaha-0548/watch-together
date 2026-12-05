import { describe, expect, it } from "vitest";
import type { ConnState } from "../../src/room/connection";
import { chipFor, playerNotice } from "../../src/room/store";

const pbWith = (videoId: string | null) => ({ videoId });

describe("player notices and sync chip", () => {
  it("[PLY-03] a room without a video shows the 'Paste a YouTube link' empty state", () => {
    expect(playerNotice("ready", pbWith(null))).toBe("empty");
    expect(playerNotice("loading-api", null)).toBe("empty");
    expect(playerNotice("ready", pbWith("dQw4w9WgXcQ"))).toBeNull();
  });

  it("[PLY-02] a blocked player API shows the blocker banner regardless of the room", () => {
    expect(playerNotice("blocked", pbWith("dQw4w9WgXcQ"))).toBe("blocked");
    expect(playerNotice("blocked", null)).toBe("blocked");
  });

  it("[SYNC-01][SYNC-02][CONN-07] chip: red when disconnected, amber while calibrating/syncing, green in sync", () => {
    const connected: ConnState = { s: "connected", userId: "u", roomName: "r", members: [] };
    const pb = { videoId: "dQw4w9WgXcQ" } as never;
    expect(chipFor({ conn: { s: "reconnecting", attempt: 1 }, calibrated: true, engineSyncing: false, playback: pb }).tone).toBe("red");
    expect(chipFor({ conn: { s: "offline" }, calibrated: true, engineSyncing: false, playback: pb }).tone).toBe("red");
    expect(chipFor({ conn: connected, calibrated: false, engineSyncing: false, playback: pb }).label).toBe("Syncing…");
    expect(chipFor({ conn: connected, calibrated: true, engineSyncing: true, playback: pb }).tone).toBe("amber");
    expect(chipFor({ conn: connected, calibrated: true, engineSyncing: false, playback: pb })).toEqual({ tone: "green", label: "In sync" });
  });
});

describe("waiting chip", () => {
  it("[SYNC-10] the chip is grey and names who the room is waiting for", () => {
    const connected = { s: "connected" } as never;
    const pb = { videoId: "dQw4w9WgXcQ" } as never;
    expect(chipFor({ conn: connected, calibrated: true, engineSyncing: false, playback: pb, waiting: ["Bo", "Cy"] })).toEqual({ tone: "grey", label: "Waiting for Bo, Cy" });
  });
});
