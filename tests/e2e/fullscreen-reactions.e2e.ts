import { expect, test, type Page } from "@playwright/test";
import { createRoom, enterFullscreen, expectFullyInside, joinAs, messageList, openRoom, stubYouTube } from "./helpers";

// UI-20: reactions in fullscreen chat. A tap on a floating line opens a reaction bar under it; chips show the counts;
// a reaction on a line that already faded brings it back.

async function friend(browser: import("@playwright/test").Browser, room: Awaited<ReturnType<typeof createRoom>>): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 900, height: 800 } });
  const page = await context.newPage();
  await stubYouTube(page);
  await joinAs(page, room, "Friend", { owner: false });
  await page.goto(`/r/${room.roomId}`);
  await page.locator("textarea[data-chat-input]").waitFor();
  return page;
}

test("[UI-20] fullscreen: tap a line, react, see chips; a late reaction brings a faded line back", async ({ browser, page }) => {
  const room = await createRoom(page);
  await openRoom(page, room, { width: 915, height: 380 });
  await enterFullscreen(page);
  const other = await friend(browser, room);
  try {
    const box = other.locator("textarea[data-chat-input]");
    await box.fill("what a scene");
    await box.press("Enter");

    const line = page.getByRole("button", { name: /Friend: what a scene/ });
    await expect(line).toBeVisible();

    // tap -> the bar opens under the line, every button big enough for a thumb, all on screen
    await line.click();
    const bar = page.getByRole("toolbar", { name: "React or reply" });
    await expect(bar).toBeVisible();
    await expectFullyInside(page, bar, "the reaction bar");
    for (const b of await bar.getByRole("button").all()) {
      const r = await b.boundingBox();
      expect(r!.width, "touch target width").toBeGreaterThanOrEqual(40);
      expect(r!.height, "touch target height").toBeGreaterThanOrEqual(40);
    }

    // the keyboard must not open: nothing in the bar takes focus
    await bar.getByRole("button", { name: "React 🔥" }).click();
    await expect(page.getByRole("button", { name: "🔥 1" })).toBeVisible();
    await expect(bar, "the bar closes after a reaction").toHaveCount(0);
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("TEXTAREA");

    // tapping the chip takes the reaction back
    await page.getByRole("button", { name: "🔥 1" }).click();
    await expect(page.getByRole("button", { name: "🔥 1" })).toHaveCount(0);

    // Reply still works, from the bar
    await line.click();
    await bar.getByRole("button", { name: "Reply" }).click();
    await expect(page.getByText(/Replying to/)).toBeVisible();
    await page.keyboard.press("Escape");

    // the line fades; a reaction from the other phone brings it back with its chip
    await expect(line).toHaveCount(0, { timeout: 20_000 });
    const row = messageList(other).getByText("what a scene");
    await row.click(); // a tap selects the message and shows its bar
    await other.getByRole("button", { name: "React ❤️" }).click();
    await expect(other.getByRole("button", { name: "React ❤️" }), "the docked bar closes after a reaction").toBeHidden();
    await expect(page.getByRole("button", { name: "❤️ 1" })).toBeVisible();
    await expect(line).toBeVisible();
  } finally {
    await other.context().close();
  }
});
