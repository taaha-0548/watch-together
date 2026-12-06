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

// [UI-19] Covering too much broke scrubbing (measured on the real mobile player at 915x380: seek bar ~80% down, full width, touch area up to ~72%;
// title row to ~13%; big play/pause button dead centre; a tap on the picture only shows or hides these, it never pauses).
test("[UI-19] fullscreen: the seek bar, the title row and the sides are never covered, so YouTube's controls can be shown and dragged", async ({ page }) => {
  const room = await createRoom(page);
  await openRoom(page, room, { width: 915, height: 380 });
  await enterFullscreen(page);
  const b = await rect(player(page));
  const covered = (fx: number, fy: number) =>
    page.evaluate(([x, y]) => !!document.elementFromPoint(x!, y!)?.closest("[data-fs-shield],[data-hold-speed]"), [b.left + b.width * fx, b.top + b.height * fy]);
  for (const [fx, fy, what] of [
    [0.5, 0.82, "the seek bar (about 82% down)"],
    [0.2, 0.82, "the left of the seek bar"],
    [0.85, 0.8, "the right end of the seek bar (under the hold-for-2x area)"],
    [0.85, 0.74, "the top of the seek bar's touch area on the right"],
    [0.5, 0.74, "the top of the seek bar's touch area"],
    [0.5, 0.08, "the title row"],
    [0.15, 0.5, "the left side of the picture (tap to show controls)"],
  ] as [number, number, string][]) {
    expect(await covered(fx, fy), `${what} must stay with YouTube`).toBe(false);
  }
  expect(await covered(0.5, 0.5), "the middle (YouTube's big play/pause button) is the covered part").toBe(true);
});
