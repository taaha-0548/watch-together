import { expect, test } from "@playwright/test";
import { createRoom, joinAs, openRoom, stubYouTube } from "./helpers";

// [ROOM-10] [CONN-15] the owner closes the room from Settings; everyone is told, and every browser forgets the room.
test("[ROOM-10] closing the room shows the closed screen to everyone and erases what each browser kept", async ({ page, browser }) => {
  const room = await createRoom(page);
  await openRoom(page, room, { width: 900, height: 700 });

  const guestCtx = await browser.newContext({ viewport: { width: 900, height: 700 } });
  const guest = await guestCtx.newPage();
  await stubYouTube(guest);
  await joinAs(guest, room, "Guest", { owner: false });
  await guest.goto(`/r/${room.roomId}`);
  await guest.locator("main").waitFor();
  await expect(page.getByText("2 watching")).toBeVisible();

  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Close room…" }).click();
  await expect(page.getByRole("button", { name: "Yes, close and erase" })).toBeVisible();
  await page.getByRole("button", { name: "Yes, close and erase" }).click();

  for (const p of [page, guest]) {
    await expect(p.getByRole("heading", { name: "The owner closed this room" })).toBeVisible();
    const kept = await p.evaluate((id) => Object.keys(localStorage).filter((k) => k.endsWith(`.${id}`)), room.roomId);
    expect(kept, "this browser must forget the room").toEqual([]);
  }
  expect((await page.request.get(`/api/rooms/${room.roomId}/preview`)).status()).toBe(404);
  await guestCtx.close();
});

test("[ROOM-10] a member does not get the Close room button", async ({ page }) => {
  const room = await createRoom(page);
  await stubYouTube(page);
  await joinAs(page, room, "Guest", { owner: false });
  await page.goto(`/r/${room.roomId}`);
  await page.locator("main").waitFor();
  await expect(page.getByRole("button", { name: "Settings" })).toHaveCount(0);
});
