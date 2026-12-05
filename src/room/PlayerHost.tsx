import { useEffect, type RefObject } from "react";

/** What the player host needs from a room session (kept tiny so it can be tested with a stand-in). */
export interface PlayerSession {
  attachPlayer(target: HTMLElement): Promise<void> | void;
  detachPlayer(): void;
}

/**
 * The one element that holds the YouTube player, for every layout.
 * @state UI-01 — layouts (phone, landscape, desktop, theater, fullscreen) change only the CSS around this element. The
 * effect depends on \`session\` alone, so a re-render or a layout change never detaches or recreates the player iframe.
 */
export function PlayerHost({ session, hostRef }: { session: PlayerSession; hostRef: RefObject<HTMLDivElement | null> }) {
  useEffect(() => {
    // The player lives inside a child <div> that React never re-renders (the IFrame API replaces it).
    const host = hostRef.current;
    if (!host) return;
    const target = document.createElement("div");
    host.appendChild(target);
    void session.attachPlayer(target);
    return () => {
      session.detachPlayer();
      target.remove();
    };
  }, [session, hostRef]);
  return <div ref={hostRef} className="absolute inset-0 [&>iframe]:h-full [&>iframe]:w-full" />;
}
