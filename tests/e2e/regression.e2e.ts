import { expect, test, type Page } from "@playwright/test";
import { createRoom, enterFullscreen, openKeyboard, openRoom } from "./helpers";

// These must keep passing: they are the behaviours the fixes must not break.
const PORTRAIT = { width: 412, height: 800 };
const LANDSCAPE = { width: 800, height: 412 };
const KEYBOARD = 340;

/** Tags the player iframe and its host element, so a remount (a new element) is visible afterwards. */
async function markPlayer(page: Page): Promise<void> {
  const n = await page.evaluate(() => {
    const frames = document.querySelectorAll("iframe.fake-yt");
    frames.forEach((f) => {
      f.setAttribute("data-e2e-mark", "kept");
      f.parentElement?.setAttribute("data-e2e-mark", "kept");
    });
    return frames.length;
  });
  expect(n, "precondition: exactly one player iframe").toBe(1);
}

async function expectSamePlayer(page: Page, after: string): Promise<void> {
  const r = await page.evaluate(() => ({
    frames: document.querySelectorAll("iframe.fake-yt").length,
    iframeKept: document.querySelector("iframe.fake-yt")?.getAttribute("data-e2e-mark") === "kept",
    hostKept: document.querySelector("iframe.fake-yt")?.parentElement?.getAttribute("data-e2e-mark") === "kept",
  }));
  expect(r, `after ${after}: the same single player iframe and host element must still be in the page (never remounted)`).toEqual({ frames: 1, iframeKept: true, hostKept: true });
}

test("[UI-03] entering fullscreen on Android sets document.fullscreenElement", async ({ page }) => {
  const room = await createRoom(page);
  await openRoom(page, room, PORTRAIT);
  await enterFullscreen(page);
  expect(await page.evaluate(() => document.fullscreenElement !== null)).toBe(true);
});

test("[UI-01] the player node survives rotating the phone", async ({ page }) => {
  const room = await createRoom(page);
  await openRoom(page, room, PORTRAIT);
  await markPlayer(page);
  await page.setViewportSize(LANDSCAPE);
  await page.waitForTimeout(500);
  await expectSamePlayer(page, "rotating to landscape");
  await page.setViewportSize(PORTRAIT);
  await page.waitForTimeout(500);
  await expectSamePlayer(page, "rotating back to portrait");
});

test("[UI-01] the player node survives opening and closing the keyboard", async ({ page }) => {
  const room = await createRoom(page);
  await openRoom(page, room, PORTRAIT);
  await markPlayer(page);
  await openKeyboard(page, KEYBOARD);
  await expectSamePlayer(page, "opening the keyboard");
  await page.locator("textarea[data-chat-input]").blur();
  await page.setViewportSize(PORTRAIT);
  await page.waitForTimeout(500);
  await expectSamePlayer(page, "closing the keyboard");
});

test("[UI-01] the player node survives entering and leaving fullscreen", async ({ page }) => {
  const room = await createRoom(page);
  await openRoom(page, room, PORTRAIT);
  await markPlayer(page);
  await enterFullscreen(page);
  await expectSamePlayer(page, "entering fullscreen");
  await page.evaluate(() => document.exitFullscreen());
  await page.waitForFunction(() => !document.fullscreenElement);
  await expectSamePlayer(page, "leaving fullscreen");
});
