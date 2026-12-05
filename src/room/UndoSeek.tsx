import { useEffect, useState } from "react";
import { UNDO_WINDOW_MS } from "../../shared/playback";
import { formatTime } from "../../shared/sync-math";
import type { RoomSession } from "./session";
import { useRoom } from "./store";

/** "Ann jumped to 3:20. Undo": offered for 10 s, and only while that seek is still the latest change (PB-09). */
export function UndoSeek({ session }: { session: RoomSession }) {
  const pb = useRoom((s) => s.playback);
  const canControl = useRoom((s) => s.settings.control === "everyone" || s.isOwner);
  const [, tick] = useState(0);
  const ls = pb?.lastSeek ?? null;
  const live = !!pb && !!ls && pb.seq === ls.seq && session.serverNow() - ls.at < UNDO_WINDOW_MS;
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(t);
  }, [live, ls?.seq]);
  if (!live || !pb || !ls) return null;
  return (
    <p role="status" className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-raised p-3 text-sm">
      {pb.setBy?.name ?? "Someone"} jumped to {formatTime(pb.posAtRef)}.
      {canControl && (
        <button className="min-h-10 rounded-md border border-line px-4 font-medium hover:bg-hover" onClick={() => session.command({ name: "undoSeek" })}>
          Undo
        </button>
      )}
    </p>
  );
}
