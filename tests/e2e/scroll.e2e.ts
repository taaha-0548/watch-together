import { expect, test } from "@playwright/test";
import { addToQueue, createRoom, messageList, openRoom } from "./helpers";

const VIEW = { width: 412, height: 800 };
const OK = ["none", "contain"]; // either stops a swipe inside the list from pulling the whole page down to refresh

test("[UI-12] pull-to-refresh and scroll chaining are stopped on the page and on every scrolling list", async ({ page }) => {
  const room = await createRoom(page);
  await openRoom(page, room, VIEW);
  await addToQueue(page);

  const readOverscroll = (sel: string) =>
    page.locator(sel).first().evaluate((el) => getComputedStyle(el).overscrollBehaviorY);

  const seen: Record<string, string> = {};
  seen["html"] = await readOverscroll("html");
  seen["body"] = await readOverscroll("body");
  seen["chat list"] = await messageList(page).evaluate((el) => getComputedStyle(el).overscrollBehaviorY);
  await page.locator("#tab-queue").click();
  await page.locator('ol[aria-label="Up next"]').waitFor();
  seen["queue list"] = await readOverscroll('ol[aria-label="Up next"]');
  await page.locator("#tab-people").click();
  await page.locator("#panel-people ul").waitFor();
  seen["people list"] = await readOverscroll("#panel-people ul");

  for (const [name, value] of Object.entries(seen)) {
    expect.soft(OK, `${name}: overscroll-behavior-y must be one of ${OK.join("/")}, computed "${value}"`).toContain(value);
  }
});
