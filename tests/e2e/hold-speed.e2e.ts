import { expect, test } from "@playwright/test";
import { createRoom, openRoom, player } from "./helpers";

const VIEW = { width: 412, height: 800 };
// src/room/HoldSpeed.tsx starts 2x after this long; a tap shorter than it is a tap.
const TAP_MS = 450;
const OVERLAY = 'div[class~="group/player"] > div[class~="touch-none"]';

test("[UI-13] the hold-for-2x area lets vertical swipes scroll the page (touch-action includes pan-y)", async ({ page }) => {
  const room = await createRoom(page);
  await openRoom(page, room, VIEW);
  const overlay = page.locator(OVERLAY);
  await expect(overlay, "the hold-for-2x overlay must exist").toHaveCount(1);
  const touchAction = await overlay.evaluate((el) => getComputedStyle(el).touchAction);
  expect(touchAction, `touch-action on the hold area must include pan-y so a swipe that starts on the video still scrolls, computed "${touchAction}"`).toContain("pan-y");
});

// PRODUCT DECISION (delete this test if you disagree): the left two thirds of the video hand taps to YouTube, which only shows or hides its
// controls. A quick tap on the right third should behave the same and NOT play/pause the whole room. Today it sends play/pause to everyone.
test("[UI-14] PRODUCT DECISION: a quick tap on the hold area must not send play/pause to the room", async ({ page }) => {
  const sent: string[] = [];
  page.on("websocket", (ws) => ws.on("framesent", (f) => sent.push(String(f.payload))));
  const room = await createRoom(page);
  await openRoom(page, room, VIEW);
  await page.waitForTimeout(1500); // let the load settle so only the tap can add frames
  sent.length = 0;

  const overlay = page.locator(OVERLAY);
  await expect(overlay, "the hold-for-2x overlay must exist").toHaveCount(1);
  const b = await overlay.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.className ?? "", b);
  expect(String(hit), "precondition: the tap point must be on the hold area").toContain("touch-none");

  const t0 = Date.now();
  await page.touchscreen.tap(b.x, b.y);
  expect(Date.now() - t0, `the tap must be quick (< ${TAP_MS}ms) to count as a tap`).toBeLessThan(TAP_MS);
  await page.waitForTimeout(800);

  const cmds = sent.filter((f) => /"name"\s*:\s*"(play|pause)"/.test(f));
  expect(cmds, `a quick tap on the right third sent ${cmds.length} play/pause command(s) to the room: ${cmds.join(" ")}`).toHaveLength(0);
  await expect(player(page)).toBeVisible();
});
