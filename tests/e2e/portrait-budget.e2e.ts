import { expect, test } from "@playwright/test";
import { composerForm, createRoom, fmt, messageList, openRoom, player, rect, seedChat, viewport } from "./helpers";

// Upright phones with no keyboard: everything has to fit without scrolling the page.
const CASES = [
  { width: 360, height: 600, listMin: 120, autoplayBlocked: false }, // a small Android phone with Chrome's bars showing
  { width: 412, height: 800, listMin: 200, autoplayBlocked: false }, // a Pixel-sized phone
  // Chrome on Android refuses autoplay until a tap, so a real phone often shows the "blocked autoplay" banner under the player too.
  { width: 360, height: 600, listMin: 120, autoplayBlocked: true },
];

for (const c of CASES) {
  test(`[UI-10] upright phone layout fits without scrolling (${c.width}x${c.height}${c.autoplayBlocked ? ", autoplay-blocked banner showing" : ""})`, async ({ page, browser }) => {
    const room = await createRoom(page);
    await seedChat(browser, room, 3);
    await openRoom(page, room, { width: c.width, height: c.height }, { autoplayBlocked: c.autoplayBlocked });
    await expect(messageList(page)).toContainText("seed message 3");

    const main = await page.locator("main").evaluate((m) => ({ scrollHeight: m.scrollHeight, clientHeight: m.clientHeight }));
    expect.soft(main.scrollHeight, `<main> must not overflow in portrait: scrollHeight ${main.scrollHeight} vs clientHeight ${main.clientHeight}`).toBeLessThanOrEqual(main.clientHeight + 1);

    await page.evaluate(() => document.querySelector("main")?.scrollTo(0, 0));
    const form = composerForm(page);
    const [headerBox, playerBox, listBox, vp] = await Promise.all([rect(page.locator("header")), rect(player(page)), rect(messageList(page)), viewport(page)]);
    const composer = await rect(form);
    expect.soft(composer.bottom <= vp.height && composer.top >= 0, `composer must be fully inside the ${vp.width}x${vp.height} viewport without scrolling, measured ${fmt(composer)}`).toBe(true);
    expect.soft(playerBox.top >= headerBox.bottom && playerBox.bottom <= vp.height, `player must be fully visible below the header (header bottom ${headerBox.bottom.toFixed(1)}), measured ${fmt(playerBox)}`).toBe(true);
    expect.soft(listBox.height, `message list needs at least ${c.listMin}px to be readable, measured ${listBox.height.toFixed(1)}px`).toBeGreaterThanOrEqual(c.listMin);
  });
}
