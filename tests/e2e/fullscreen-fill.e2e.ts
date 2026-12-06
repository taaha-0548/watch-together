import { expect, test } from "@playwright/test";
import { createRoom, enterFullscreen, fmt, openKeyboard, openRoom, player, rect, viewport } from "./helpers";

// [UI-18] Fullscreen means the video fills the screen, with or without the keyboard. The compact-layout sizing rules (small screens, landscape)
// must never narrow it: that made the picture a small box, and a thin strip once the keyboard shortened the page.
for (const c of [
  { name: "landscape phone", size: { width: 915, height: 380 }, kb: 0 },
  { name: "small landscape phone", size: { width: 640, height: 330 }, kb: 0 },
  { name: "landscape phone with the keyboard open", size: { width: 915, height: 380 }, kb: 200 },
  { name: "upright phone", size: { width: 412, height: 800 }, kb: 0 },
]) {
  test(`[UI-18] fullscreen video fills the screen width (${c.name})`, async ({ page }) => {
    const room = await createRoom(page);
    await openRoom(page, room, c.size);
    await enterFullscreen(page);
    if (c.kb) {
      await page.locator("textarea[data-chat-input]").focus();
      await openKeyboard(page, c.kb, "textarea[data-chat-input]");
    }
    const [b, vp] = await Promise.all([rect(player(page)), viewport(page)]);
    expect(b.width, `the video must span the ${vp.width}px wide screen, measured ${fmt(b)}`).toBeGreaterThanOrEqual(vp.width - 2);
  });
}
