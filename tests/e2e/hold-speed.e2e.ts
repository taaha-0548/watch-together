import { expect, test } from "@playwright/test";
import { createRoom, openRoom, player } from "./helpers";

const VIEW = { width: 412, height: 800 };
// src/room/HoldSpeed.tsx starts 2x after this long; a tap shorter than it is a tap.
const TAP_MS = 450;
const OVERLAY = "[data-hold-speed]";

test("[UI-13] the hold-for-2x area lets vertical swipes scroll the page (touch-action includes pan-y)", async ({ page }) => {
  const room = await createRoom(page);
  await openRoom(page, room, VIEW);
  const overlay = page.locator(OVERLAY);
  await expect(overlay, "the hold-for-2x overlay must exist").toHaveCount(1);
  const touchAction = await overlay.evaluate((el) => getComputedStyle(el).touchAction);
  expect(touchAction, `touch-action on the hold area must include pan-y so a swipe that starts on the video still scrolls, computed "${touchAction}"`).toContain("pan-y");
});

// DECIDED (kept from before): a phone cannot hand a tap to YouTube's frame, so on the right third a quick tap plays or pauses the room. This
// guards that choice; the long press (2x) and the vertical swipe (scrolling) are the parts that changed.
test("[UI-14] a quick tap on the hold area plays or pauses the room (decided behaviour)", async ({ page }) => {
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
  const onOverlay = await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest("[data-hold-speed]"), b);
  expect(onOverlay, "precondition: the tap point must be on the hold area").toBe(true);

  const t0 = Date.now();
  await page.touchscreen.tap(b.x, b.y);
  expect(Date.now() - t0, `the tap must be quick (< ${TAP_MS}ms) to count as a tap`).toBeLessThan(TAP_MS);
  await page.waitForTimeout(800);

  const cmds = sent.filter((f) => /"name"s*:s*"(play|pause)"/.test(f));
  expect(cmds, `a quick tap should send exactly one play/pause command, sent ${cmds.length}: ${cmds.join(" ")}`).toHaveLength(1);
  await expect(player(page)).toBeVisible();
});
