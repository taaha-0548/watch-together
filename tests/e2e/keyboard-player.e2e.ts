import { expect, test } from "@playwright/test";
import { createRoom, fmt, messageList, openKeyboard, openRoom, player, rect, seedChat } from "./helpers";

const VIEW = { width: 412, height: 800 };
const KEYBOARD = 340;
// YouTube's embed rules: the player must be at least 200x200 CSS px to be allowed to play. 112 is its 16:9 height at 200 wide.
const PLAYER_MIN = { width: 200, height: 112 };
const LIST_MIN = 280; // the chat must still be roomy with the keyboard up

test("[UI-11] the player stays visible and playable while the keyboard is open (portrait)", async ({ page, browser }) => {
  const room = await createRoom(page);
  await seedChat(browser, room, 3);
  await openRoom(page, room, VIEW);
  await openKeyboard(page, KEYBOARD);

  const p = player(page);
  const box = await rect(p);
  const css = await p.evaluate((el) => {
    const s = getComputedStyle(el);
    return { opacity: s.opacity, pointerEvents: s.pointerEvents };
  });
  expect.soft(box.width >= PLAYER_MIN.width && box.height >= PLAYER_MIN.height, `player must be at least ${PLAYER_MIN.width}x${PLAYER_MIN.height}, measured ${fmt(box)}`).toBe(true);
  expect.soft(css.opacity, `player must not be transparent, computed opacity ${css.opacity}`).not.toBe("0");
  expect.soft(css.pointerEvents, `player must take touches, computed pointer-events ${css.pointerEvents}`).not.toBe("none");
});

test("[UI-11] guard: the chat list stays tall with the keyboard open (must keep passing)", async ({ page }) => {
  const room = await createRoom(page);
  await openRoom(page, room, VIEW);
  await openKeyboard(page, KEYBOARD);
  const list = await rect(messageList(page));
  expect(list.height, `chat list should be at least ${LIST_MIN}px tall with the keyboard open, measured ${fmt(list)}`).toBeGreaterThanOrEqual(LIST_MIN);
});
