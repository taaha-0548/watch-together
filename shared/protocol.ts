import { z } from "zod";

/** Bump when the wire format changes incompatibly. */
export const PROTOCOL_VERSION = 1;

/** 128-bit random id, base64url, no padding => exactly 22 chars. */
export const ROOM_ID_RE = /^[A-Za-z0-9_-]{22}$/;
export const isValidRoomId = (s: string): boolean => ROOM_ID_RE.test(s);

/** Hard cap on a single inbound WebSocket frame (bytes of UTF-16 code units). */
export const MAX_FRAME_CHARS = 4096;

/** Custom WebSocket close codes (4000-4999 is the app range). */
export const CLOSE = {
  roomGone: 4004,
  versionMismatch: 4005,
  badOrigin: 4003,
  tooBig: 1009,
} as const;

export const NameSchema = z.string().trim().min(1).max(32);

export const ClientMsg = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("hello"),
    v: z.number().int(),
    name: NameSchema,
    clientId: z.string().min(8).max(64),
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
  }),
  z.object({ type: z.literal("members"), members: z.array(MemberSchema) }),
  z.object({
    type: z.literal("echo"),
    from: MemberSchema,
    text: z.string(),
    t: z.number(),
  }),
  z.object({
    type: z.literal("error"),
    code: z.enum(["bad-message", "no-hello", "version-mismatch", "too-big"]),
    message: z.string(),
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
