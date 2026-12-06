import { expect, test } from "@playwright/test";
import { createRoom, fmt, messageList, openRoom, player, rect } from "./helpers";

// A small phone held sideways, no keyboard.
const SMALL = { width: 640, height: 330 };
const SMALL_MIN = { header: 56, player: 200, list: 90, textarea: 44 }; // header max (one row), then the minimums that keep video and chat usable
// A large phone held sideways.
const LARGE = { width: 915, height: 380 };
const LARGE_MIN = { player: 220, list: 140 };

test("[UI-15] small landscape phone: one-row header, a usable player and chat, a one-line empty composer", async ({ page }) => {
  const room = await createRoom(page);
  await openRoom(page, room, SMALL);
  const [header, p, list, ta] = await Promise.all([
    rect(page.locator("header")),
    rect(player(page)),
    rect(messageList(page)),
    rect(page.locator("textarea[data-chat-input]")),
  ]);
  expect.soft(header.height, `header must be one row (<= ${SMALL_MIN.header}px), measured ${header.height.toFixed(1)}px`).toBeLessThanOrEqual(SMALL_MIN.header);
  expect.soft(p.height, `player needs >= ${SMALL_MIN.player}px of height, measured ${fmt(p)}`).toBeGreaterThanOrEqual(SMALL_MIN.player);
  expect.soft(list.height, `message list needs >= ${SMALL_MIN.list}px, measured ${fmt(list)}`).toBeGreaterThanOrEqual(SMALL_MIN.list);
  expect.soft(ta.height, `an empty composer must be one line (<= ${SMALL_MIN.textarea}px), measured ${ta.height.toFixed(1)}px`).toBeLessThanOrEqual(SMALL_MIN.textarea);
});

test("[UI-15] guard: large landscape phone keeps a roomy player and chat (must keep passing)", async ({ page }) => {
  const room = await createRoom(page);
  await openRoom(page, room, LARGE);
  const [p, list] = await Promise.all([rect(player(page)), rect(messageList(page))]);
  expect.soft(p.height, `player needs >= ${LARGE_MIN.player}px of height, measured ${fmt(p)}`).toBeGreaterThanOrEqual(LARGE_MIN.player);
  expect.soft(list.height, `message list needs >= ${LARGE_MIN.list}px, measured ${fmt(list)}`).toBeGreaterThanOrEqual(LARGE_MIN.list);
});
