import { describe, expect, it } from "vitest";
import { parseRoute } from "../../src/app/route";

const VALID = "A".repeat(22);

describe("routing", () => {
  it("[CONN-01] no room id in the URL => home screen", () => {
    expect(parseRoute("/")).toEqual({ kind: "home" });
    expect(parseRoute("/anything-else")).toEqual({ kind: "home" });
  });

  it("[CONN-02] malformed room ids are invalid links (no socket will be opened)", () => {
    for (const bad of ["/r/", "/r/abc", `/r/${"A".repeat(21)}`, `/r/${"A".repeat(23)}`, `/r/${"!".repeat(22)}`]) {
      expect(parseRoute(bad)).toEqual({ kind: "invalid-room" });
    }
  });

  it("[CONN-02] a well-formed 22-char url-safe id is a room route", () => {
    expect(parseRoute(`/r/${VALID}`)).toEqual({ kind: "room", roomId: VALID });
    expect(parseRoute(`/r/${VALID}/`)).toEqual({ kind: "room", roomId: VALID });
  });
});
