import { expect, test } from "@playwright/test";
import { createRoom, expectFullyInside, fmt, messageList, openKeyboard, openRoom, player, rect, seedChat } from "./helpers";

const VIEW = { width: 412, height: 800 };
const KEYBOARD = 340;
// YouTube's embed rules: the player must be at least 200x200 CSS px to be allowed to play; we keep 200 wide and its 16:9 height, 112.
const PLAYER_MIN = { width: 200, height: 112 };
const LIST_MIN = 280; // the chat must still be roomy with the keyboard up

// DECIDED (kept from before): while the keyboard is open the video is hidden from view and the chat takes the screen, like w2g. The player is
// not removed: it stays in the page at YouTube's minimum embed size and keeps rendering, so playback and sound carry on.
test("[UI-11] with the keyboard open the video is hidden from view but the player stays mounted at the embed minimum size (portrait)", async ({ page, browser }) => {
  const room = await createRoom(page);
  await seedChat(browser, room, 3);
  await openRoom(page, room, VIEW);
  await openKeyboard(page, KEYBOARD);

  const p = player(page);
  const box = await rect(p);
  const css = await p.evaluate((el) => {
    const s = getComputedStyle(el);
    return { display: s.display, visibility: s.visibility, pointerEvents: s.pointerEvents };
  });
  expect.soft(box.width >= PLAYER_MIN.width && box.height >= PLAYER_MIN.height, `player must keep at least ${PLAYER_MIN.width}x${PLAYER_MIN.height}, measured ${fmt(box)}`).toBe(true);
  expect.soft(css.display, `player must keep rendering, computed display ${css.display}`).not.toBe("none");
  expect.soft(css.visibility, `player must keep rendering, computed visibility ${css.visibility}`).not.toBe("hidden");
  expect.soft(css.pointerEvents, `the hidden player must not take touches meant for the chat, computed pointer-events ${css.pointerEvents}`).toBe("none");
  await expect(page.locator("iframe.fake-yt")).toHaveCount(1);
});

test("[UI-11] guard: the chat list stays tall with the keyboard open (must keep passing)", async ({ page }) => {
  const room = await createRoom(page);
  await openRoom(page, room, VIEW);
  await openKeyboard(page, KEYBOARD);
  const list = await rect(messageList(page));
  expect(list.height, `chat list should be at least ${LIST_MIN}px tall with the keyboard open, measured ${fmt(list)}`).toBeGreaterThanOrEqual(LIST_MIN);
});

// [UI-17] Tapping the link box opens the keyboard; the header holding it must stay, or the box loses focus and the keyboard closes at once.
test("[UI-17] focusing the link box with the keyboard open keeps the box on screen and focused", async ({ page }) => {
  const room = await createRoom(page);
  await openRoom(page, room, VIEW);
  const link = page.getByLabel("YouTube link");
  await link.focus();
  await page.setViewportSize({ width: VIEW.width, height: VIEW.height - KEYBOARD });
  await page.waitForTimeout(800);
  await expect(link, "the link box must still be focused").toBeFocused();
  await expectFullyInside(page, link, "the link box");
});

// [UI-16] On a phone the first tap on Send must send, not just close the keyboard.
test("[UI-16] tapping Send with the keyboard open sends at once and keeps the message box focused", async ({ page }) => {
  const room = await createRoom(page);
  await openRoom(page, room, VIEW);
  const box = page.locator("textarea[data-chat-input]");
  await box.fill("sent on the first tap");
  await openKeyboard(page, KEYBOARD);
  await expect(box).toBeFocused();
  const send = page.getByRole("button", { name: "Send", exact: true });
  const b = await rect(send);
  await page.touchscreen.tap(b.left + b.width / 2, b.top + b.height / 2);
  await expect(messageList(page)).toContainText("sent on the first tap");
  await expect(box, "the keyboard must stay open").toBeFocused();
});
