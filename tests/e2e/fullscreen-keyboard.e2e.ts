import { expect, test } from "@playwright/test";
import { composerForm, createRoom, enterFullscreen, expectFullyInside, fmt, openKeyboard, openRoom, rect, viewport } from "./helpers";

// A phone held sideways shows only what is left above the keyboard; sizes are the VISIBLE area, Chrome's own bars included.
const CASES = [
  { width: 640, height: 330, keyboard: 175 }, // a small phone: where the box slid above the top edge (y = -3)
  { width: 915, height: 380, keyboard: 200 }, // a large phone
];
// The box belongs just above the keyboard, not floating somewhere in the picture.
const BOTTOM_GAP_MAX = 16;

for (const c of CASES) {
  test(`[UI-09] fullscreen chat stays fully on screen above the keyboard (${c.width}x${c.height}, keyboard ${c.keyboard}px)`, async ({ page }) => {
    const room = await createRoom(page);
    await openRoom(page, room, { width: c.width, height: c.height });
    await enterFullscreen(page);
    await openKeyboard(page, c.keyboard);

    const form = composerForm(page);
    await expect(form).toBeVisible();
    await expectFullyInside(page, form, "the fullscreen composer");
    const [b, vp] = await Promise.all([rect(form), viewport(page)]);
    const gap = vp.height - b.bottom;
    expect(gap, `composer should sit within ${BOTTOM_GAP_MAX}px of the bottom edge (just above the keyboard), measured ${fmt(b)} in a ${vp.width}x${vp.height} viewport, gap ${gap.toFixed(1)}px`).toBeLessThanOrEqual(BOTTOM_GAP_MAX);
  });
}
