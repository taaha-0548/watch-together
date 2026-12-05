import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The loader touches window/document only; stub the few bits it needs (no jsdom dependency). */
function stubDom() {
  const scripts: { id: string; src: string; onerror: (() => void) | null; remove(): void }[] = [];
  const win: Record<string, unknown> = {};
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", {
    getElementById: (id: string) => scripts.find((s) => s.id === id) ?? null,
    createElement: () => {
      const el = { id: "", src: "", onerror: null as (() => void) | null, remove() { scripts.splice(scripts.indexOf(el), 1); } };
      return el;
    },
    head: { appendChild: (el: (typeof scripts)[number]) => scripts.push(el) },
  });
  return { scripts, win };
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("YouTube API loader", () => {
  it("[PLY-01] loads the script once and resolves only when onYouTubeIframeAPIReady fires", async () => {
    const { scripts, win } = stubDom();
    const { loadYouTubeApi } = await import("../../src/player/youtube");
    const a = loadYouTubeApi();
    const b = loadYouTubeApi();
    expect(scripts).toHaveLength(1);
    expect(scripts[0]!.src).toBe("https://www.youtube.com/iframe_api");
    let done = false;
    void a.then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false); // not ready => no player calls are possible yet
    (win.onYouTubeIframeAPIReady as () => void)();
    await Promise.all([a, b]);
    expect(done).toBe(true);
  });

  it("[PLY-02] a blocked script rejects and allows Retry", async () => {
    const { scripts } = stubDom();
    const { loadYouTubeApi } = await import("../../src/player/youtube");
    const p = loadYouTubeApi();
    const assertion = expect(p).rejects.toThrow("blocked");
    scripts[0]!.onerror?.();
    await assertion;
    const retry = loadYouTubeApi(); // a fresh attempt is possible
    expect(scripts).toHaveLength(1);
    void retry.catch(() => undefined);
  });

  it("[PLY-02] a 15 s timeout rejects", async () => {
    stubDom();
    const { loadYouTubeApi } = await import("../../src/player/youtube");
    const p = loadYouTubeApi();
    const assertion = expect(p).rejects.toThrow("timeout");
    await vi.advanceTimersByTimeAsync(15_001);
    await assertion;
  });
});
