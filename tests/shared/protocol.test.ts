import { describe, expect, it } from "vitest";
import { ClientMsg, isValidRoomId } from "../../shared/protocol";

describe("protocol", () => {
  it("[CONN-02] room id format: exactly 22 url-safe chars", () => {
    expect(isValidRoomId("A".repeat(22))).toBe(true);
    expect(isValidRoomId("a-_9".repeat(5) + "AB")).toBe(true);
    expect(isValidRoomId("A".repeat(21))).toBe(false);
    expect(isValidRoomId("A".repeat(21) + "+")).toBe(false);
  });

  it("validates client messages with zod", () => {
    expect(ClientMsg.safeParse({ type: "hello", v: 1, name: "  Sam ", clientId: "12345678" }).success).toBe(true);
    expect(ClientMsg.safeParse({ type: "hello", v: 1, name: "", clientId: "12345678" }).success).toBe(false);
    expect(ClientMsg.safeParse({ type: "nope" }).success).toBe(false);
  });
});
