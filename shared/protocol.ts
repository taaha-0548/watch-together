import { z } from "zod";

/** Bump when the wire format changes incompatibly. */
export const PROTOCOL_VERSION = 2;

/** 128-bit random id, base64url, no padding => exactly 22 chars. */
export const ROOM_ID_RE = /^[A-Za-z0-9_-]{22}$/;
export const isValidRoomId = (s: string): boolean => ROOM_ID_RE.test(s);

/** Hard cap on a single inbound WebSocket frame (chars). */
export const MAX_FRAME_CHARS = 4096;

/** App-level heartbeat answered by setWebSocketAutoResponse (does not wake the DO). */
export const HEARTBEAT_PING = "hb";
export const HEARTBEAT_PONG = "hb-ack";
export const HEARTBEAT_INTERVAL_MS = 15_000;

/** Custom WebSocket close codes (4000-4999 is the app range). */
export const CLOSE = {
  roomGone: 4004,
  versionMismatch: 4005,
  badOrigin: 4003,
  /** Same clientId connected elsewhere: this socket was replaced (CONN-13). */
  replaced: 4006,
  tooBig: 1009,
} as const;

export const NameSchema = z.string().trim().min(1).max(32);
export const VideoIdSchema = z.string().regex(/^[A-Za-z0-9_-]{11}$/);

// ---- playback (server-authoritative, section 4.1) -------------------------
export const PlaybackSchema = z.object({
  videoId: z.string().nullable(),
  kind: z.enum(["vod", "live", "live-dvr"]),
  status: z.enum(["playing", "paused"]),
  posAtRef: z.number(),
  refServerTime: z.number(),
  rate: z.number(),
  seq: z.number().int(),
  setBy: z.object({ userId: z.string(), name: z.string() }).nullable(),
  cause: z.enum(["play", "pause", "seek", "load", "rate", "auto-wait", "ended"]),
  /** Reported by clients once the player knows it; used to clamp seeks (PB-03). */
  duration: z.number().nullable(),
  /** For Undo (PB-03/PB-09): where we were before the last seek. */
  lastSeek: z.object({ fromPos: z.number(), seq: z.number().int(), at: z.number() }).nullable(),
});
export type Playback = z.infer<typeof PlaybackSchema>;

export const CmdBody = z.discriminatedUnion("name", [
  z.object({ name: z.literal("play") }),
  z.object({ name: z.literal("pause") }),
  z.object({ name: z.literal("seek"), pos: z.number().finite() }),
  z.object({ name: z.literal("rate"), r: z.number().finite() }),
  z.object({ name: z.literal("load"), videoId: VideoIdSchema, startAt: z.number().finite().min(0).optional() }),
]);
export type CmdBody = z.infer<typeof CmdBody>;

export const ClientMsg = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("hello"),
    v: z.number().int(),
    name: NameSchema,
    clientId: z.string().min(8).max(64),
  }),
  z.object({ type: z.literal("ping"), t0: z.number() }),
  z.object({ type: z.literal("cmd"), cmd: CmdBody }),
  z.object({
    type: z.literal("player"),
    state: z.enum(["ready", "loading", "buffering", "playing"]),
    videoId: z.string().optional(),
    duration: z.number().finite().positive().optional(),
  }),
  // Phase 1 only: plain text broadcast. Replaced by chat.* in Phase 3.
  z.object({ type: z.literal("echo"), text: z.string().min(1).max(1000) }),
]);
export type ClientMsg = z.infer<typeof ClientMsg>;

export const MemberSchema = z.object({
  userId: z.string(),
  name: z.string(),
});
export type Member = z.infer<typeof MemberSchema>;

export const ServerMsg = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("welcome"),
    v: z.number().int(),
    userId: z.string(),
    roomName: z.string(),
    members: z.array(MemberSchema),
    playback: PlaybackSchema,
    serverNow: z.number(),
  }),
  z.object({ type: z.literal("pong"), t0: z.number(), serverTime: z.number() }),
  z.object({ type: z.literal("playback"), playback: PlaybackSchema, serverNow: z.number() }),
  z.object({ type: z.literal("system"), text: z.string(), t: z.number() }),
  z.object({ type: z.literal("members"), members: z.array(MemberSchema) }),
  z.object({
    type: z.literal("echo"),
    from: MemberSchema,
    text: z.string(),
    t: z.number(),
  }),
  z.object({
    type: z.literal("error"),
    code: z.enum(["bad-message", "no-hello", "version-mismatch", "too-big", "rejected", "storage-failed"]),
    message: z.string(),
    retryable: z.boolean().optional(),
  }),
]);
export type ServerMsg = z.infer<typeof ServerMsg>;

/** Response of GET /api/rooms/:id/preview (join gate, CONN-03). */
export const PreviewSchema = z.object({
  roomName: z.string(),
  passcodeRequired: z.boolean(),
  /** Names only, and only when no passcode is required (nothing leaks pre-auth). */
  members: z.array(z.string()),
});
export type Preview = z.infer<typeof PreviewSchema>;

export const CreateRoomBody = z.object({
  name: z.string().trim().max(60).optional(),
});
export const CreateRoomResponse = z.object({
  roomId: z.string(),
  ownerToken: z.string(),
});
export type CreateRoomResponse = z.infer<typeof CreateRoomResponse>;
