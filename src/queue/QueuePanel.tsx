import { orderedQueue } from "../../shared/queue";
import { useRoom } from "../room/store";
import type { RoomSession } from "../room/session";
import { Icon } from "../ui/icons";

/** Upcoming videos. Reorder with the arrow buttons (keyboard-friendly); everything is by item id (QUEUE-07). */
export function QueuePanel({ session }: { session: RoomSession }) {
  const mode = useRoom((s) => s.settings.queueMode);
  const userId = useRoom((s) => s.userId);
  const queue = orderedQueue(useRoom((s) => s.queue), mode);
  const btn = "grid h-9 w-9 place-items-center rounded-md text-muted hover:bg-hover hover:text-fg disabled:opacity-30 disabled:hover:bg-transparent";
  // @state QUEUE-01 — empty queue shows how to fill it
  if (queue.length === 0) {
    return (
      <div className="p-6 text-center text-sm text-muted">
        <p className="font-medium text-fg">Nothing up next</p>
        <p className="mt-1">Paste a YouTube link above and choose Add to queue.</p>
      </div>
    );
  }
  return (
    <ol className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-y-contain p-2" aria-label="Up next">
      {queue.map((item, i) => (
        <li key={item.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-raised">
          <img
            src={`https://i.ytimg.com/vi/${item.videoId}/default.jpg`}
            alt=""
            width={64}
            height={36}
            loading="lazy"
            className="h-9 w-16 shrink-0 rounded bg-raised object-cover"
          />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm">{item.title}</p>
            <p className="truncate text-xs text-muted">Added by {item.addedBy.name}</p>
          </div>
          {mode === "vote" && (
            <button
              className={`${btn} w-auto min-w-9 px-2 text-sm ${userId && item.votes.includes(userId) ? "bg-raised text-fg" : ""}`}
              aria-pressed={!!userId && item.votes.includes(userId)}
              aria-label={`Vote for ${item.title}, ${item.votes.length} so far`}
              title="Vote for this"
              onClick={() => userId && session.queueVote(item.id, !item.votes.includes(userId))}
            >
              <span aria-hidden>▲</span> {item.votes.length}
            </button>
          )}
          <button className={btn} aria-label={`Play ${item.title} now`} title="Play now" onClick={() => session.queuePlayNow(item.id)}>
            <Icon name="play" size={16} />
          </button>
          <button
            className={btn}
            aria-label={`Move ${item.title} up`}
            title="Move up"
            hidden={mode === "vote"}
            disabled={i === 0}
            onClick={() => session.queueMove(item.id, queue[i - 1]!.id)}
          >
            <span aria-hidden>↑</span>
          </button>
          <button
            className={btn}
            aria-label={`Move ${item.title} down`}
            title="Move down"
            hidden={mode === "vote"}
            disabled={i === queue.length - 1}
            onClick={() => session.queueMove(item.id, queue[i + 2]?.id ?? null)}
          >
            <span aria-hidden>↓</span>
          </button>
          <button className={btn} aria-label={`Remove ${item.title}`} title="Remove" onClick={() => session.queueRemove(item.id)}>
            <Icon name="close" size={16} />
          </button>
        </li>
      ))}
    </ol>
  );
}
