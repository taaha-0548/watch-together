import { expect, test } from "@playwright/test";
import { createRoom, enterFullscreen, openRoom, player, rect } from "./helpers";

// [UI-19] In fullscreen a tap on the picture must not pause the room; play/pause is a button.
test("[UI-19] fullscreen: tapping the picture sends nothing, the Pause button pauses and Play resumes", async ({ page }) => {
  const sent: string[] = [];
  page.on("websocket", (ws) => ws.on("framesent", (f) => sent.push(String(f.payload))));
  const room = await createRoom(page);
  await openRoom(page, room, { width: 915, height: 380 });
  await enterFullscreen(page);
  await page.waitForTimeout(1500);
  sent.length = 0;

  const b = await rect(player(page));
  for (const [fx, fy] of [[0.3, 0.5], [0.5, 0.5], [0.9, 0.5]] as [number, number][]) await page.touchscreen.tap(b.left + b.width * fx, b.top + b.height * fy); // middle, and the right-hand hold area
  await page.waitForTimeout(800);
  const taps = sent.filter((f) => /"name"\s*:\s*"(play|pause)"/.test(f));
  expect(taps, `taps on the picture must not play/pause, sent: ${taps.join(" ")}`).toHaveLength(0);

  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
});
