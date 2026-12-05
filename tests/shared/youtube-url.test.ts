import { describe, expect, it } from "vitest";
import { parseYouTubeUrl } from "../../shared/youtube-url";

const ID = "dQw4w9WgXcQ";

describe("YouTube URL parser", () => {
  it.each([
    [`https://www.youtube.com/watch?v=${ID}`, { videoId: ID }],
    [`https://youtube.com/watch?v=${ID}&list=PL123`, { videoId: ID }],
    [`https://m.youtube.com/watch?v=${ID}`, { videoId: ID }],
    [`https://music.youtube.com/watch?v=${ID}`, { videoId: ID }],
    [`https://youtu.be/${ID}`, { videoId: ID }],
    [`https://youtu.be/${ID}?t=90`, { videoId: ID, startAt: 90 }],
    [`https://www.youtube.com/watch?v=${ID}&t=1h2m3s`, { videoId: ID, startAt: 3723 }],
    [`https://www.youtube.com/watch?v=${ID}&t=2m`, { videoId: ID, startAt: 120 }],
    [`https://www.youtube.com/live/${ID}`, { videoId: ID }],
    [`https://www.youtube.com/shorts/${ID}`, { videoId: ID }],
    [`https://www.youtube.com/embed/${ID}?start=15`, { videoId: ID, startAt: 15 }],
    [`https://www.youtube-nocookie.com/embed/${ID}`, { videoId: ID }],
    [`youtube.com/watch?v=${ID}`, { videoId: ID }],
    [ID, { videoId: ID }],
    [`  https://youtu.be/${ID}  `, { videoId: ID }],
  ])("parses %s", (input, expected) => {
    expect(parseYouTubeUrl(input)).toEqual(expected);
  });

  it.each([
    "", "hello world", "https://example.com/watch?v=" + ID, "https://www.youtube.com/watch", "https://youtu.be/short",
    "https://www.youtube.com/watch?v=" + "x".repeat(12), "javascript:alert(1)",
  ])("rejects %s", (input) => {
    expect(parseYouTubeUrl(input)).toBeNull();
  });
});
