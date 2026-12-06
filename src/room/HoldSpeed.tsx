import { useEffect, useRef, useState } from "react";
import type { RoomSession } from "./session";
import { useRoom } from "./store";

const HOLD_MS = 450;
const BOOST = 2;

/**
 * Press and hold on the right side of the picture to play at 2x for the whole room, the way YouTube does; let go and the speed goes
 * back to what it was. The video is a cross-origin frame, so the page cannot see touches inside it: this transparent area sits over the
 * middle of the right edge. YouTube's title row (down to ~13%) and its seek bar (~80% down, with a touch area reaching up to ~72%) stay free, and a quick tap on it plays or pauses instead.
 * @state UI-13 — touch-action keeps pan-y, so a swipe that starts here still scrolls the page (the browser then cancels the press and the
 * speed goes back). @state UI-14 — a quick tap plays or pauses (decided: a phone cannot hand the tap to the frame).
 * Works with a finger or a mouse, like YouTube itself (a click on the picture plays or pauses there too).
 */
export function HoldSpeed({ session, tapToggles = true }: { session: RoomSession; /** false in fullscreen: a stray tap must not pause (UI-19) */ tapToggles?: boolean }) {
  const pb = useRoom((s) => s.playback);
  const pbRef = useRef(pb);
  pbRef.current = pb;
  const [boost, setBoost] = useState(false);
  const timer = useRef<number | null>(null);
  const prior = useRef<number | null>(null);

  const clear = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  const release = () => {
    clear();
    if (prior.current === null) return false;
    session.command({ name: "rate", r: prior.current });
    prior.current = null;
    setBoost(false);
    return true;
  };
  // never leave the room stuck at 2x if this goes away mid-press
  useEffect(
    () => () => {
      release();
    },
    [],
  );

  return (
    <>
      <div
        aria-hidden
        data-hold-speed
        className="absolute bottom-[30%] right-0 top-[22%] z-[5] w-[34%] touch-pan-y select-none"
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          clear();
          timer.current = window.setTimeout(() => {
            timer.current = null;
            const cur = pbRef.current;
            if (!cur?.videoId || Math.abs(cur.rate - BOOST) < 1e-6) return;
            prior.current = cur.rate;
            session.command({ name: "rate", r: BOOST });
            setBoost(true);
            navigator.vibrate?.(15);
          }, HOLD_MS);
        }}
        onPointerUp={() => {
          const wasTap = timer.current !== null; // let go before the hold fired
          if (release() || !wasTap || !tapToggles) return;
          const cur = pbRef.current;
          if (cur?.videoId) session.command({ name: cur.status === "playing" ? "pause" : "play" });
        }}
        onPointerCancel={release}
        onLostPointerCapture={release}
      />
      {boost && (
        <div className="pointer-events-none absolute left-1/2 top-3 z-[6] -translate-x-1/2 rounded-full bg-black/70 px-3 py-1 text-sm font-medium text-white" role="status">
          2× speed
        </div>
      )}
    </>
  );
}
