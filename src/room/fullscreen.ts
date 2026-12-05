export interface FsDeps {
  /** document.fullscreenEnabled */
  enabled: boolean;
  current(): Element | null;
  request(el: Element): Promise<void>;
  exit(): Promise<void>;
  /** Android Chrome: best effort, may reject or not exist. */
  lockLandscape(): Promise<void>;
  /** Give rotation back to the phone when we leave fullscreen. */
  unlockOrientation?(): void;
}

export type FsResult = "entered" | "exited" | "theater";

/**
 * Fullscreen of the whole room container (video + chat), never the bare iframe.
 * @state UI-03 — our button makes the container the fullscreen element.
 * @state UI-04 — unsupported or denied: fall back to theater mode (the caller shows a toast).
 * @state UI-06 — a failed orientation lock is ignored silently.
 */
export async function toggleFullscreen(container: Element, d: FsDeps): Promise<FsResult> {
  if (d.current()) {
    d.unlockOrientation?.();
    await d.exit().catch(() => undefined);
    return "exited";
  }
  if (!d.enabled) return "theater";
  try {
    await d.request(container);
  } catch {
    return "theater";
  }
  await d.lockLandscape().catch(() => undefined);
  return "entered";
}

export function browserFsDeps(): FsDeps {
  return {
    enabled: document.fullscreenEnabled === true,
    current: () => document.fullscreenElement,
    request: (el) => el.requestFullscreen({ navigationUI: "hide" }),
    exit: () => document.exitFullscreen(),
    lockLandscape: async () => {
      const o = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
      if (o.lock) await o.lock("landscape");
    },
    unlockOrientation: () => {
      try {
        screen.orientation.unlock();
      } catch {
        /* not supported: nothing to release */
      }
    },
  };
}

/**
 * @state UI-05 — leaving fullscreen with Esc/Back is only visible through `fullscreenchange`, so the UI
 * state is derived from the event, never from our own toggle.
 */
export function watchFullscreen(on: (isFullscreen: boolean) => void): () => void {
  const handler = () => on(document.fullscreenElement !== null);
  document.addEventListener("fullscreenchange", handler);
  return () => document.removeEventListener("fullscreenchange", handler);
}

/** Keyboard shortcuts must not fire while typing. */
export function isTypingTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  return t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName);
}
