// @vitest-environment happy-dom
import { createElement, createRef, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { describe, expect, it } from "vitest";
import { PlayerHost } from "../../src/room/PlayerHost";
import { LIVE_DVR_SYNC } from "../../shared/live";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function fakeSession() {
  const log = { attached: 0, detached: 0, targets: [] as HTMLElement[] };
  return {
    log,
    attachPlayer: (el: HTMLElement) => {
      log.attached++;
      log.targets.push(el);
      const frame = document.createElement("iframe");
      el.appendChild(frame); // what the YouTube IFrame API does
    },
    detachPlayer: () => {
      log.detached++;
    },
  };
}

describe("player host", () => {
  it("[UI-01] a layout change (new classes, new wrappers, re-renders) never detaches or recreates the player iframe", async () => {
    const session = fakeSession();
    const hostRef = createRef<HTMLDivElement>();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const layout = (mode: string, wide: boolean): ReactNode =>
      createElement("section", { className: `layout-${mode}`, "data-wide": wide }, createElement("div", { className: wide ? "aspect-video" : "max-h-24" }, createElement(PlayerHost, { session, hostRef })));

    await act(async () => root.render(layout("phone", false)));
    const frame = container.querySelector("iframe");
    expect(frame).not.toBeNull();
    for (const [mode, wide] of [["landscape", true], ["desktop", true], ["strip", false], ["theater", true], ["fullscreen", true], ["phone", false]] as const) {
      await act(async () => root.render(layout(mode, wide)));
      expect(container.querySelector("iframe")).toBe(frame); // the very same element
      expect(frame!.isConnected).toBe(true);
    }
    expect(session.log).toMatchObject({ attached: 1, detached: 0 });
    await act(async () => root.unmount());
    expect(session.log.detached).toBe(1); // only leaving the room detaches it
  });
});

describe("live DVR", () => {
  it("[LIVE-04] position sync for live streams stays off until the experiment has passed", () => {
    expect(LIVE_DVR_SYNC).toBe(false);
  });
});
