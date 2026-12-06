import { z } from "zod";

/** Bump when the wire format changes incompatibly. */
export const PROTOCOL_VERSION = 12;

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
  /** Wrong/missing passcode, or the room is locked (CONN-09). The close reason says which. */
  unauthorized: 4007,
  /** The owner removed this member (CONN-10). */
  kicked: 4008,
  /** The owner closed the room: everything on the server is already erased (ROOM-10). */
  closed: 4009,
  /** Same clientId connected elsewhere: this socket was replaced (CONN-13). */
  replaced: 4006,
  tooBig: 1009,
} as const;

/** Why a join was refused (the WebSocket close reason for CLOSE.unauthorized). */
export const UnauthorizedReason = z.enum(["passcode-required", "wrong-passcode", "locked", "throttled"]);
export type UnauthorizedReason = z.infer<typeof UnauthorizedReason>;
export const PasscodeSchema = z.string().min(1).max(64);
export const NameSchema = z.string().trim().min(1).max(32);
// ---- chat (section 5.6 / 11.9) ---------------------------------------------
export const CHAT_MAX_CHARS = 1000;
export const ChatIdSchema = z.string().min(8).max(64);
/** One emoji (incl. ZWJ sequences / skin tones / flags). Keeps arbitrary strings out of the reactions table. */
export const EmojiSchema = z
  .string()
  .max(16)
  // eslint-disable-next-line no-misleading-character-class -- ZWJ/skin-tone members are intentional here
  .regex(/^(?:\p{Extended_Pictographic}[\p{Extended_Pictographic}\u200d\ufe0f\u{1F3FB}-\u{1F3FF}]*|[\u{1F1E6}-\u{1F1FF}]{2})$/u);
export const ChatMessageSchema = z.object({
  id: ChatIdSchema,
  seq: z.number().int(),
  userId: z.string(),
  name: z.string(),
  /** Empty when deleted (CHAT-10). */
  text: z.string(),
  t: z.number(),
  /** Snapshot taken when the reply was sent, so it survives deletion/trimming of the original (CHAT-07/12). */
  replyTo: z.object({ id: z.string(), name: z.string(), snippet: z.string() }).nullable(),
  deleted: z.boolean(),
  /** emoji -> userIds */
  reactions: z.record(z.string(), z.array(z.string())),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;
export const ChatRejectCode = z.enum(["rate-limited", "too-long", "empty", "invalid", "storage-failed", "forbidden", "not-found"]);
export type ChatRejectCode = z.infer<typeof ChatRejectCode>;

export const VideoIdSchema = z.string().regex(/^[A-Za-z0-9_-]{11}$/);

// ---- queue (section 5.7 / 11.8) ----------------------------------------------
export const QueueItemSchema = z.object({
  id: ChatIdSchema,
  videoId: VideoIdSchema,
  /** The videoId until metadata arrives or when it cannot be fetched (QUEUE-04/06). */
  title: z.string(),
  addedBy: z.object({ userId: z.string(), name: z.string() }),
  startAt: z.number().finite().min(0).optional(),
  /** userIds who voted for it (vote mode, QUEUE-10). */
  votes: z.array(z.string()).default([]),
});
export type QueueItem = z.infer<typeof QueueItemSchema>;

// ---- settings (section 6) ---------------------------------------------------
export const SettingsSchema = z.object({
  /** Who may play, pause, seek, change speed, load, and edit the queue. */
  control: z.enum(["everyone", "owner"]),
  /** Who may add to the queue. */
  queueAdd: z.enum(["everyone", "owner"]),
  /** Load the next queued video when one ends (PB-06). */
  autoAdvance: z.boolean(),
  /** Manual: played in the order added. Vote: the most-voted item plays next, ties go to the earliest added (QUEUE-10). */
  queueMode: z.enum(["manual", "vote"]),
  /** Pause the room while anyone is loading or buffering (section 4.6). */
  waitForEveryone: z.boolean(),
});
export type Settings = z.infer<typeof SettingsSchema>;
export const DEFAULT_SETTINGS: Settings = { control: "everyone", queueAdd: "everyone", autoAdvance: true, queueMode: "manual", waitForEveryone: true };

// ---- unplayable current video (PLY-09 / QUEUE-09) -----------------------------
export const UnplayableSchema = z.object({
  videoId: z.string(),
  code: z.number().int(),
  reason: z.string(),
  /** Milliseconds until the room moves on by itself; null = staying (or nothing queued). */
  skipInMs: z.number().nullable(),
});
export type Unplayable = z.infer<typeof UnplayableSchema>;

// ---- ownership (PERM-04..06) -------------------------------------------------
export const OwnerStateSchema = z.object({
  /** The connected owner; null while the owner is away. */
  userId: z.string().nullable(),
  /** After 10 minutes of the owner being away: the one member who may claim ownership. */
  claimUserId: z.string().nullable(),
});
export type OwnerState = z.infer<typeof OwnerStateSchema>;

// ---- access (passcode, lock) ----------------------------------------------------
export const RoomFlagsSchema = z.object({ locked: z.boolean(), passcode: z.boolean() });
export type RoomFlags = z.infer<typeof RoomFlagsSchema>;

// ---- live detection (section 4.8 / 11.7) ---------------------------------------
export const VideoInfoSchema = z.object({
  videoId: z.string(),
  /** "failed": no API key / quota / network, so we behave as for a normal video (LIVE-02). */
  /** "no-key": the server has no YouTube API key at all, which is a setup choice and not worth telling the room about. */
  check: z.enum(["ok", "failed", "no-key"]),
  kind: z.enum(["vod", "live", "upcoming"]),
  startedAt: z.number().nullable(),
  scheduledAt: z.number().nullable(),
});
export type VideoInfo = z.infer<typeof VideoInfoSchema>;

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
  z.object({ name: z.literal("undoSeek") }),
  z.object({ name: z.literal("load"), videoId: VideoIdSchema, startAt: z.number().finite().min(0).optional() }),
]);
export type CmdBody = z.infer<typeof CmdBody>;

export const ClientMsg = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("hello"),
    v: z.number().int(),
    name: NameSchema,
    clientId: z.string().min(8).max(64),
    /** Room creator's secret (kept in localStorage); lets the server recognise the owner (hash compare). */
    ownerToken: z.string().min(8).max(128).optional(),
    passcode: PasscodeSchema.optional(),
  }),
  z.object({ type: z.literal("ping"), t0: z.number() }),
  z.object({ type: z.literal("cmd"), cmd: CmdBody }),
  z.object({
    type: z.literal("player"),
    state: z.enum(["ready", "loading", "buffering", "playing", "ended", "error", "ad-suspected"]),
    /** YouTube onError code, with state "error". */
    code: z.number().int().optional(),
    videoId: z.string().optional(),
    duration: z.number().finite().positive().optional(),
  }),
  // text is length-checked by the server per message so a rejection can name the message id (CHAT-06)
  z.object({ type: z.literal("chat.send"), id: ChatIdSchema, text: z.string().max(3000), replyTo: z.string().max(64).optional() }),
  z.object({ type: z.literal("chat.react"), messageId: ChatIdSchema, emoji: EmojiSchema, on: z.boolean() }),
  z.object({ type: z.literal("chat.delete"), messageId: ChatIdSchema }),
  z.object({ type: z.literal("chat.history"), beforeSeq: z.number().int() }),
  z.object({ type: z.literal("typing") }),
  z.object({ type: z.literal("rename"), name: NameSchema }),
  /** "Stay" on the error card: cancel the automatic skip. */
  z.object({ type: z.literal("stay") }),
  /** Owner: set (string) or remove (null) the room passcode (PERM-07). */
  z.object({ type: z.literal("room.setPasscode"), passcode: PasscodeSchema.nullable() }),
  z.object({ type: z.literal("room.lock"), locked: z.boolean() }),
  z.object({ type: z.literal("owner.transfer"), userId: z.string().min(1).max(64) }),
  z.object({ type: z.literal("owner.claim") }),
  z.object({ type: z.literal("queue.vote"), itemId: ChatIdSchema, on: z.boolean() }),
  z.object({ type: z.literal("kick"), userId: z.string().min(1).max(64) }),
  /** Owner: close the room and erase everything in it (ROOM-10). */
  z.object({ type: z.literal("room.close") }),
  z.object({ type: z.literal("settings.update"), settings: SettingsSchema.partial() }),
  z.object({ type: z.literal("queue.add"), id: ChatIdSchema, videoId: VideoIdSchema, startAt: z.number().finite().min(0).optional() }),
  z.object({ type: z.literal("queue.remove"), itemId: ChatIdSchema }),
  z.object({ type: z.literal("queue.move"), itemId: ChatIdSchema, beforeId: ChatIdSchema.nullable() }),
  z.object({ type: z.literal("queue.playNow"), itemId: ChatIdSchema }),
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
    queue: z.array(QueueItemSchema),
    settings: SettingsSchema,
    unplayable: UnplayableSchema.nullable(),
    videoInfo: VideoInfoSchema.nullable(),
    room: RoomFlagsSchema,
    owner: OwnerStateSchema,
    /** Names the room is waiting for (empty when not waiting). */
    waiting: z.array(z.string()),
    isOwner: z.boolean(),
    serverNow: z.number(),
    chat: z.array(ChatMessageSchema),
    hasMoreChat: z.boolean(),
  }),
  z.object({ type: z.literal("pong"), t0: z.number(), serverTime: z.number() }),
  z.object({ type: z.literal("playback"), playback: PlaybackSchema, serverNow: z.number() }),
  z.object({ type: z.literal("system"), text: z.string(), t: z.number() }),
  z.object({ type: z.literal("members"), members: z.array(MemberSchema) }),
  /** Whole list, replaced on every change (QUEUE-07). */
  z.object({ type: z.literal("queue"), queue: z.array(QueueItemSchema) }),
  z.object({ type: z.literal("settings"), settings: SettingsSchema }),
  z.object({ type: z.literal("unplayable"), unplayable: UnplayableSchema.nullable() }),
  z.object({ type: z.literal("roomFlags"), room: RoomFlagsSchema }),
  z.object({ type: z.literal("owner"), owner: OwnerStateSchema }),
  /** Sent only to the new owner: store it, it replaces the old one (which stops working). */
  z.object({ type: z.literal("ownerToken"), token: z.string() }),
  z.object({ type: z.literal("waiting"), names: z.array(z.string()) }),
  z.object({ type: z.literal("videoInfo"), info: VideoInfoSchema.nullable() }),
  /** A plain message for the person who acted (not an error), e.g. QUEUE-03. */
  z.object({ type: z.literal("notice"), text: z.string() }),
  z.object({ type: z.literal("chat.msg"), message: ChatMessageSchema }),
  z.object({ type: z.literal("chat.reactions"), messageId: z.string(), reactions: z.record(z.string(), z.array(z.string())) }),
  z.object({ type: z.literal("chat.deleted"), messageId: z.string() }),
  z.object({ type: z.literal("chat.older"), messages: z.array(ChatMessageSchema), hasMore: z.boolean() }),
  z.object({ type: z.literal("chat.rejected"), id: z.string(), code: ChatRejectCode, message: z.string(), retryable: z.boolean() }),
  z.object({ type: z.literal("typing"), userId: z.string(), name: z.string() }),
  z.object({
    type: z.literal("error"),
    code: z.enum(["bad-message", "no-hello", "version-mismatch", "too-big", "rejected", "storage-failed", "forbidden"]),
    message: z.string(),
    retryable: z.boolean().optional(),
  }),
]);
export type ServerMsg = z.infer<typeof ServerMsg>;

/** Response of GET /api/rooms/:id/preview (join gate, CONN-03). */
export const PreviewSchema = z.object({
  roomName: z.string(),
  passcodeRequired: z.boolean(),
  locked: z.boolean(),
  /** Names only, and only when no passcode is required (nothing leaks pre-auth). */
  members: z.array(z.string()),
});
export type Preview = z.infer<typeof PreviewSchema>;

export const CreateRoomBody = z.object({
  name: z.string().trim().max(60).optional(),
  passcode: PasscodeSchema.optional(),
});
export const CreateRoomResponse = z.object({
  roomId: z.string(),
  ownerToken: z.string(),
});
export type CreateRoomResponse = z.infer<typeof CreateRoomResponse>;
