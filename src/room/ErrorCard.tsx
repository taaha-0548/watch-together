import { useEffect, useState } from "react";
import type { RoomSession } from "./session";
import type { useRoom } from "./store";

type U = NonNullable<ReturnType<typeof useRoom.getState>["unplayable"]>;

/** Shown over the player when the current video cannot play (PLY-09). Counts down to the automatic skip (QUEUE-09). */
export function ErrorCard({ session, u, hasQueue }: { session: RoomSession; u: U; hasQueue: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (u.skipAt === null) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [u.skipAt]);
  const secs = u.skipAt === null ? null : Math.max(0, Math.ceil((u.skipAt - now) / 1000));
  return (
    <div role="alert" className="absolute inset-0 z-10 grid place-items-center bg-black p-4 text-center text-[#e9e6df]">
      <div className="max-w-sm">
        <p className="font-medium">This video can’t play</p>
        <p className="mt-1 text-sm text-[#a8b0bb]">{u.reason}</p>
        {secs !== null ? (
          <>
            <p className="mt-3 text-sm" aria-live="off">
              Skipping to the next video in {secs}s
            </p>
            <button className="mt-3 min-h-10 rounded-md bg-[#ffb000] px-5 text-sm font-medium text-[#14181d]" onClick={() => session.stay()}>
              Stay here
            </button>
          </>
        ) : (
          <p className="mt-3 text-sm text-[#a8b0bb]">{hasQueue ? "Choose something from the queue to keep watching." : "Paste another link to keep watching."}</p>
        )}
      </div>
    </div>
  );
}
