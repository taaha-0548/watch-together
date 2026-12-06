import { expect, type Browser, type Locator, type Page } from "@playwright/test";

/** Everything below drives the real app in Chrome with a stand-in for YouTube, so results do not depend on the network. */

export interface Room {
  roomId: string;
  ownerToken: string;
}

export interface Box {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}

/** Same call the Home screen makes (src/app/Home.tsx). */
export async function createRoom(page: Page, name = "e2e room"): Promise<Room> {
  const res = await page.request.post("/api/rooms", { data: { name } });
  expect(res.ok(), `POST /api/rooms answered ${res.status()}`).toBe(true);
  return (await res.json()) as Room;
}

/** A fake YT.Player with the surface src/player/youtube.ts uses; it swaps the host <div> for a real <iframe>, like the real API does. */
const FAKE_YOUTUBE_API = `(() => {
  const S = { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 };
  class Player {
    constructor(el, opts) {
      this.ev = (opts && opts.events) || {};
      this.state = S.UNSTARTED; this.t = 0; this.at = performance.now(); this.rate = 1;
      const f = document.createElement("iframe");
      f.srcdoc = '<!doctype html><body style="margin:0;background:#101820"></body>';
      f.className = "fake-yt";
      el.replaceWith(f);
      this.f = f;
      setTimeout(() => this.ev.onReady && this.ev.onReady({ target: this }), 0);
    }
    getIframe() { return this.f; }
    _now() { return this.state === S.PLAYING ? this.t + ((performance.now() - this.at) / 1000) * this.rate : this.t; }
    _set(s) {
      this.t = this._now(); this.at = performance.now();
      if (this.state === s) return;
      this.state = s;
      this.ev.onStateChange && this.ev.onStateChange({ data: s });
    }
    loadVideoById(o) {
      this.t = o.startSeconds || 0; this.at = performance.now();
      if (window.__e2eAutoplayBlocked) { this._set(S.CUED); this.ev.onAutoplayBlocked && this.ev.onAutoplayBlocked(); return; } // Chrome Android refuses autoplay without a tap
      this._set(S.BUFFERING); setTimeout(() => this._set(S.PLAYING), 50);
    }
    cueVideoById(o) { this.t = o.startSeconds || 0; this.at = performance.now(); this._set(S.CUED); }
    playVideo() { this._set(S.PLAYING); }
    pauseVideo() { this._set(S.PAUSED); }
    seekTo(s) { this.t = s; this.at = performance.now(); }
    getCurrentTime() { return this._now(); }
    getPlayerState() { return this.state; }
    getPlaybackRate() { return this.rate; }
    setPlaybackRate(r) {
      this.t = this._now(); this.at = performance.now();
      if (r === this.rate) return;
      this.rate = r;
      this.ev.onPlaybackRateChange && this.ev.onPlaybackRateChange({ data: r });
    }
    getAvailablePlaybackRates() { return [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]; }
    getDuration() { return 600; }
    destroy() { this.f.remove(); }
  }
  window.YT = { Player, PlayerState: S };
  setTimeout(() => window.onYouTubeIframeAPIReady && window.onYouTubeIframeAPIReady(), 0);
})();`;

export async function stubYouTube(page: Page): Promise<void> {
  await page.route("https://www.youtube.com/iframe_api", (route) =>
    route.fulfill({ status: 200, contentType: "application/javascript", body: FAKE_YOUTUBE_API }),
  );
}

/** Pre-fills what the app keeps in localStorage so the room opens without the name form (RoomPage reads wt.name and wt.joined.<id>). */
export async function joinAs(page: Page, room: Room, name: string, opts: { owner?: boolean } = {}): Promise<void> {
  await page.addInitScript(
    ([id, token, who, owner]) => {
      localStorage.setItem("wt.name", who as string);
      localStorage.setItem(`wt.joined.${id}`, who as string);
      if (owner) localStorage.setItem(`wt.owner.${id}`, token as string);
    },
    [room.roomId, room.ownerToken, name, opts.owner ?? true],
  );
}

export const VIDEO_URL = "https://www.youtube.com/watch?v=jNQXAC9IVRw";
export const VIDEO_URL_2 = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

/** Opens a room as the owner at the given visible size, with the fake player attached and one video loaded. */
export async function openRoom(
  page: Page,
  room: Room,
  size: { width: number; height: number },
  opts: { loadVideo?: boolean; name?: string; autoplayBlocked?: boolean } = {},
): Promise<void> {
  await stubYouTube(page);
  if (opts.autoplayBlocked) await page.addInitScript(() => ((window as unknown as { __e2eAutoplayBlocked: boolean }).__e2eAutoplayBlocked = true));
  await joinAs(page, room, opts.name ?? "Tester");
  await page.setViewportSize(size);
  await page.goto(`/r/${room.roomId}`);
  await page.locator("main").waitFor();
  await page.locator("iframe.fake-yt").waitFor({ state: "attached" });
  if (opts.loadVideo !== false) await loadVideo(page);
}

export async function loadVideo(page: Page, url = VIDEO_URL): Promise<void> {
  await page.getByLabel("YouTube link").fill(url);
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.locator("iframe.fake-yt")).toBeAttached();
  await page.waitForFunction(() => /loaded a new video/i.test(document.body.innerText));
}

export async function addToQueue(page: Page, url = VIDEO_URL_2): Promise<void> {
  await page.getByLabel("YouTube link").fill(url);
  await page.getByRole("button", { name: "Add to queue" }).click();
}

/**
 * Puts n messages in the room's history from a second visitor, then leaves. History is delivered on join, so the page under test
 * starts with these messages without ever having to scroll or type. Sends are 1.3 s apart: the server rejects bursts ("sending too fast"),
 * and a red failed-message row would change every measurement.
 */
export async function seedChat(browser: Browser, room: Room, n = 3): Promise<void> {
  const context = await browser.newContext({ viewport: { width: 900, height: 800 } });
  const page = await context.newPage();
  try {
    await page.addInitScript(
      ([id, who]) => {
        localStorage.setItem("wt.name", who as string);
        localStorage.setItem(`wt.joined.${id}`, who as string);
      },
      [room.roomId, "Seeder"],
    );
    await stubYouTube(page);
    await page.goto(`/r/${room.roomId}`);
    const box = page.locator("textarea[data-chat-input]");
    await box.waitFor();
    for (let i = 1; i <= n; i++) {
      await box.fill(`seed message ${i}`);
      await box.press("Enter");
      await expect(page.locator('[role="log"]')).toContainText(`seed message ${i}`);
      await page.waitForTimeout(1300);
    }
  } finally {
    await context.close();
  }
}

/**
 * Simulates the Android Chrome soft keyboard with `interactive-widget=resizes-content` (set in index.html): the page itself shrinks, so
 * window.innerHeight and visualViewport.height both lose the keyboard's height. The text box is focused first, like a real tap.
 */
export async function openKeyboard(page: Page, px: number, input = "textarea[data-chat-input]"): Promise<void> {
  await page.locator(input).focus();
  const size = page.viewportSize();
  if (!size) throw new Error("no viewport to shrink");
  await page.setViewportSize({ width: size.width, height: size.height - px });
  await page.waitForTimeout(600); // let the keyboard detection and the layout settle
}

export async function rect(loc: Locator): Promise<Box> {
  return loc.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
  });
}

export const fmt = (b: Box) => `top=${b.top.toFixed(1)} bottom=${b.bottom.toFixed(1)} left=${b.left.toFixed(1)} right=${b.right.toFixed(1)} (${b.width.toFixed(1)}x${b.height.toFixed(1)})`;

export async function viewport(page: Page): Promise<{ width: number; height: number }> {
  return page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
}

/** Fails with the measured numbers when the element is not completely inside the visible area. */
export async function expectFullyInside(page: Page, loc: Locator, label: string): Promise<void> {
  const [b, vp] = await Promise.all([rect(loc), viewport(page)]);
  const inside = b.top >= 0 && b.bottom <= vp.height && b.left >= 0 && b.right <= vp.width;
  expect(inside, `${label} must be fully inside the ${vp.width}x${vp.height} viewport, measured ${fmt(b)}`).toBe(true);
}

/** The composer form of whichever chat is on screen (the docked panel or the floating fullscreen box). */
export const composerForm = (page: Page) => page.locator("form:has(textarea[data-chat-input])");
export const player = (page: Page) => page.locator('div[class~="group/player"]');
export const messageList = (page: Page) => page.locator('[role="log"]');

export async function enterFullscreen(page: Page): Promise<void> {
  await page.locator('button[aria-label="Fullscreen with chat"]').click();
  await page.waitForFunction(() => !!document.fullscreenElement, undefined, { timeout: 5000 }).catch(() => {
    throw new Error("precondition failed: fullscreen did not start, so the app fell back to theater mode (the test would not be about the fullscreen chat)");
  });
  await page.locator("textarea[data-chat-input]").waitFor();
}
