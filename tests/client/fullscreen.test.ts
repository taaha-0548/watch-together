import { describe, expect, it, vi } from "vitest";
import { toggleFullscreen, type FsDeps } from "../../src/room/fullscreen";

const el = {} as Element;
function deps(over: Partial<FsDeps> = {}): FsDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    enabled: true,
    current: () => null,
    request: async () => void calls.push("request"),
    exit: async () => void calls.push("exit"),
    lockLandscape: async () => void calls.push("lock"),
    ...over,
  };
}

describe("fullscreen", () => {
  it("[UI-03] our button requests fullscreen on the room container (not the iframe) and locks landscape", async () => {
    const request = vi.fn(async () => undefined);
    const d = deps({ request });
    expect(await toggleFullscreen(el, d)).toBe("entered");
    expect(request).toHaveBeenCalledWith(el);
    expect(d.calls).toContain("lock");
  });

  it("[UI-03] pressing it again while fullscreen exits", async () => {
    const d = deps({ current: () => el });
    expect(await toggleFullscreen(el, d)).toBe("exited");
    expect(d.calls).toEqual(["exit"]);
  });

  it("[UI-04] unsupported fullscreen falls back to theater mode without trying to request", async () => {
    const d = deps({ enabled: false });
    expect(await toggleFullscreen(el, d)).toBe("theater");
    expect(d.calls).toEqual([]);
  });

  it("[UI-04] a rejected request (denied by the browser) also falls back to theater mode", async () => {
    const d = deps({ request: async () => Promise.reject(new Error("denied")) });
    expect(await toggleFullscreen(el, d)).toBe("theater");
  });

  it("[UI-06] leaving fullscreen gives rotation back to the phone", async () => {
    const unlock = vi.fn();
    const d = deps({ current: () => ({}) as Element, unlockOrientation: unlock });
    expect(await toggleFullscreen({} as Element, d)).toBe("exited");
    expect(unlock).toHaveBeenCalledOnce();
  });

  it("[UI-06] a failing orientation lock is ignored and fullscreen still succeeds", async () => {
    const d = deps({ lockLandscape: async () => Promise.reject(new Error("NotSupportedError")) });
    expect(await toggleFullscreen(el, d)).toBe("entered");
  });

  it("[UI-05] the UI follows fullscreenchange (Esc / Back), not our own toggle", async () => {
    const listeners: Record<string, () => void> = {};
    const doc = {
      fullscreenElement: {} as Element | null,
      addEventListener: (n: string, f: () => void) => (listeners[n] = f),
      removeEventListener: () => undefined,
    };
    vi.stubGlobal("document", doc);
    const { watchFullscreen } = await import("../../src/room/fullscreen");
    const seen: boolean[] = [];
    watchFullscreen((v) => seen.push(v));
    listeners.fullscreenchange!();
    doc.fullscreenElement = null; // user pressed Esc
    listeners.fullscreenchange!();
    expect(seen).toEqual([true, false]);
    vi.unstubAllGlobals();
  });
});
