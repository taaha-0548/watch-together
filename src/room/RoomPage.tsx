import { useEffect, useRef, useState } from "react";
import { PreviewSchema } from "../../shared/protocol";
import { parseYouTubeUrl } from "../../shared/youtube-url";
import { readLocal, writeLocal } from "../app/storage";
import { ChatPanel } from "../chat/ChatPanel";
import { Avatar, AvatarStack } from "../ui/Avatar";
import { Icon } from "../ui/icons";
import { Brand } from "../ui/Logo";
import { RoomSession } from "./session";
import { chipFor, playerNotice, useRoom } from "./store";

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];

export function RoomPage({ roomId }: { roomId: string }) {
  const conn = useRoom((s) => s.conn);
  const [name, setName] = useState(() => readLocal("wt.name") ?? "");
  const [preview, setPreview] = useState<string[] | null>(null);
  const [roomTitle, setRoomTitle] = useState("");
  const [roomGone, setRoomGone] = useState(false);
  const [everConnected, setEverConnected] = useState(false);
  const session = useRef<RoomSession | null>(null);

  useEffect(() => {
    const s = new RoomSession(roomId);
    session.current = s;
    return () => {
      s.dispose();
      session.current = null;
    };
  }, [roomId]);

  useEffect(() => {
    if (conn.s === "connected") setEverConnected(true);
  }, [conn.s]);

  // CONN-03: member preview via HTTP (no socket opened before Join).
  useEffect(() => {
    let alive = true;
    fetch(`/api/rooms/${roomId}/preview`)
      .then(async (res) => {
        if (!alive) return;
        if (res.status === 404) return setRoomGone(true);
        if (res.ok) {
          const p = PreviewSchema.parse(await res.json());
          setPreview(p.members);
          setRoomTitle(p.roomName);
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [roomId]);

  function join(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    writeLocal("wt.name", trimmed);
    session.current?.join(trimmed);
  }

  if (roomGone || conn.s === "gone") {
    return (
      <Screen title="This room no longer exists" body="Rooms are deleted after 30 days without anyone in them.">
        <a className="mt-6 inline-block rounded-full bg-fg px-5 py-2.5 font-medium text-bg" href="/">
          Create a new room
        </a>
      </Screen>
    );
  }
  if (conn.s === "mismatch") {
    return (
      <Screen title="Update available" body="The app was updated while this tab was open. Reload to keep watching.">
        <button className="mt-6 rounded-full bg-fg px-5 py-2.5 font-medium text-bg" onClick={() => location.reload()}>
          Reload
        </button>
      </Screen>
    );
  }
  if (conn.s === "replaced") {
    return (
      <Screen title="Opened in another tab" body="This room is open in another tab of this browser. Only one tab can be in the room at a time.">
        <button className="mt-6 rounded-full bg-fg px-5 py-2.5 font-medium text-bg" onClick={() => session.current?.useHere()}>
          Use here
        </button>
      </Screen>
    );
  }
  if (conn.s === "gate") {
    return (
      <Screen title={roomTitle || "Join room"} body={preview === null ? "" : preview.length ? "Here now" : "Nobody is here yet — you’ll be first."}>
        {preview && preview.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
            {preview.map((n, i) => (
              <span key={`${n}-${i}`} className="flex items-center gap-2 rounded-full bg-raised py-1 pl-1 pr-3 text-sm">
                <Avatar name={n} size={24} /> {n}
              </span>
            ))}
          </div>
        )}
        <form onSubmit={join} className="mt-6 text-left">
          <label className="text-sm text-muted" htmlFor="display-name">
            Your name
          </label>
          <div className="mt-1 flex items-center gap-3">
            <Avatar name={name || "?"} size={40} />
            <input
              id="display-name"
              className="min-w-0 flex-1 rounded-full border border-line bg-bg px-4 py-2.5 text-base outline-none focus:border-link"
              value={name}
              maxLength={32}
              autoFocus
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <button className="mt-4 w-full rounded-full bg-fg px-5 py-3 text-base font-medium text-bg disabled:opacity-40" disabled={!name.trim()}>
            Join room
          </button>
        </form>
      </Screen>
    );
  }
  if (!everConnected) {
    return (
      <Screen title="Joining…" body="">
        <div className="mx-auto mt-4 h-1 w-40 animate-pulse rounded bg-raised" />
      </Screen>
    );
  }
  // From here on the room view stays mounted through reconnects (UI-01: the player is never recreated).
  return <RoomView session={session.current!} roomId={roomId} />;
}

function Screen({ title, body, children }: { title: string; body?: string; children?: React.ReactNode }) {
  return (
    <div className="flex min-h-full flex-col">
      <header className="flex h-14 items-center border-b border-line px-4">
        <Brand />
      </header>
      <main className="grid flex-1 place-items-center px-4 py-10">
        <div className="w-full max-w-sm rounded-2xl border border-line bg-surface p-6 text-center">
          <h1 className="text-xl font-semibold">{title}</h1>
          {body && <p className="mt-2 text-sm text-muted">{body}</p>}
          {children}
        </div>
      </main>
    </div>
  );
}

const pill = "inline-flex items-center gap-2 rounded-full bg-raised px-4 py-2 text-sm font-medium transition hover:bg-hover disabled:opacity-40 disabled:hover:bg-raised";

function RoomView({ session, roomId }: { session: RoomSession; roomId: string }) {
  const state = useRoom();
  const playerEl = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const chip = chipFor(state);
  const notice = playerNotice(state.playerStatus, state.playback);
  const pb = state.playback;
  const dot = { green: "bg-live pulse-dot", amber: "bg-warn pulse-dot", grey: "bg-muted", red: "bg-danger" }[chip.tone];

  useEffect(() => {
    // The player lives inside a child <div> that React never re-renders (the IFrame API replaces it).
    const host = playerEl.current;
    if (!host) return;
    const target = document.createElement("div");
    host.appendChild(target);
    void session.attachPlayer(target);
    return () => {
      session.detachPlayer();
      target.remove();
    };
  }, [session]);

  function loadUrl(e: React.FormEvent) {
    e.preventDefault();
    const parsed = parseYouTubeUrl(url);
    if (!parsed) return setUrlError("That doesn’t look like a YouTube link.");
    setUrlError(null);
    session.command({ name: "load", videoId: parsed.videoId, ...(parsed.startAt !== undefined ? { startAt: parsed.startAt } : {}) });
    setUrl("");
  }

  async function share() {
    try {
      await navigator.clipboard.writeText(`${location.origin}/r/${roomId}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setUrlError("Couldn’t copy. Copy the address from your browser instead.");
    }
  }

  const seekBy = (d: number) => session.command({ name: "seek", pos: Math.max(0, session.expectedNow() + d) });
  const names = state.members.map((m) => m.name);

  return (
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-3 py-2 sm:px-4">
        <Brand />
        {/* search-style bar, the way video sites take a link or query */}
        <form onSubmit={loadUrl} className="order-last flex min-w-0 basis-full md:order-none md:mx-auto md:max-w-xl md:flex-1 md:basis-auto">
          <input
            className="min-w-0 flex-1 rounded-l-full border border-line bg-bg px-4 py-2 text-sm outline-none focus:border-link"
            placeholder="Paste a YouTube link to play it for everyone"
            aria-label="YouTube link"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <button className="rounded-r-full border border-l-0 border-line bg-raised px-5 text-sm font-medium hover:bg-hover">Play</button>
        </form>
        <div className="ml-auto flex items-center gap-3 md:ml-0">
          <AvatarStack names={names} />
          <button className={pill} onClick={share}>
            <Icon name={copied ? "check" : "link"} size={18} />
            {copied ? "Link copied" : "Share"}
          </button>
        </div>
      </header>

      <div className="grid min-h-0 flex-1 gap-4 overflow-y-auto p-3 sm:p-4 lg:grid-cols-[minmax(0,1fr)_380px] lg:overflow-hidden">
        <section className="min-w-0 lg:overflow-y-auto lg:pr-1">
          <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-black">
            <div ref={playerEl} className="absolute inset-0 [&>iframe]:h-full [&>iframe]:w-full" />
            {notice === "empty" && (
              <div className="absolute inset-0 z-10 grid place-items-center bg-black p-4 text-center">
                <div>
                  <span className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-white/10">
                    <Icon name="play" size={30} />
                  </span>
                  <p className="mt-3 font-medium">Nothing playing yet</p>
                  <p className="text-sm text-muted">Paste a YouTube link above to start watching together.</p>
                </div>
              </div>
            )}
          </div>
          {notice === "blocked" && (
            <p role="alert" className="mt-3 rounded-lg border border-warn/40 bg-warn/10 p-3 text-sm">
              The YouTube player is blocked. Turn off your ad blocker for this site, then{" "}
              <button className="font-medium text-link underline" onClick={() => playerEl.current && session.retryPlayer(playerEl.current)}>
                try again
              </button>
              . Chat still works.
            </p>
          )}

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <h1 className="truncate text-xl font-semibold">{state.roomName}</h1>
              <p role="status" aria-live="polite" className="mt-0.5 flex items-center gap-2 text-sm text-muted">
                <span className={`inline-block h-2 w-2 rounded-full ${dot}`} />
                {chip.label}
                <span aria-hidden="true">·</span>
                {names.length} watching
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                className="inline-flex items-center gap-2 rounded-full bg-fg px-5 py-2 text-sm font-medium text-bg transition hover:bg-white disabled:opacity-40"
                disabled={!pb?.videoId}
                onClick={() => session.command({ name: pb?.status === "playing" ? "pause" : "play" })}
              >
                <Icon name={pb?.status === "playing" ? "pause" : "play"} size={18} />
                {pb?.status === "playing" ? "Pause" : "Play"}
              </button>
              <button className={pill} disabled={!pb?.videoId} onClick={() => seekBy(-10)} aria-label="Back 10 seconds">
                −10s
              </button>
              <button className={pill} disabled={!pb?.videoId} onClick={() => seekBy(10)} aria-label="Forward 10 seconds">
                +10s
              </button>
              <button className={pill} disabled={!pb?.videoId} onClick={() => session.resync()} title="Jump back to where everyone is">
                <Icon name="resync" size={18} /> Resync me
              </button>
              <label className={`${pill} cursor-pointer`}>
                <span className="text-muted">Speed</span>
                <select
                  className="cursor-pointer bg-transparent outline-none"
                  value={pb?.rate ?? 1}
                  onChange={(e) => session.command({ name: "rate", r: Number(e.target.value) })}
                >
                  {RATES.map((r) => (
                    <option key={r} value={r} className="bg-raised">
                      {r}×
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>

          {urlError && (
            <p role="alert" className="mt-3 text-sm text-danger">
              {urlError}
            </p>
          )}
          {state.toast && (
            <p role="alert" className="mt-3 flex items-start justify-between gap-3 rounded-lg border border-danger/40 bg-danger/10 p-3 text-sm">
              {state.toast}
              <button aria-label="Dismiss" onClick={() => state.set({ toast: null })}>
                <Icon name="close" size={16} />
              </button>
            </p>
          )}
        </section>

        <ChatPanel session={session} />
      </div>
    </div>
  );
}
