import { useEffect, useRef, useState } from "react";
import { PreviewSchema } from "../../shared/protocol";
import { parseYouTubeUrl } from "../../shared/youtube-url";
import { readLocal, writeLocal } from "../app/storage";
import { RoomSession } from "./session";
import { chipFor, playerNotice, useRoom } from "./store";

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];

export function RoomPage({ roomId }: { roomId: string }) {
  const conn = useRoom((s) => s.conn);
  const [name, setName] = useState(() => readLocal("wt.name") ?? "");
  const [preview, setPreview] = useState<string[] | null>(null);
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
        if (res.ok) setPreview(PreviewSchema.parse(await res.json()).members);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [roomId]);

  function join() {
    const trimmed = name.trim();
    if (!trimmed) return;
    writeLocal("wt.name", trimmed);
    session.current?.join(trimmed);
  }

  if (roomGone || conn.s === "gone") {
    return (
      <Screen title="Room no longer exists">
        <a className="mt-4 inline-block rounded bg-indigo-600 px-4 py-2" href="/">
          Create new room
        </a>
      </Screen>
    );
  }
  if (conn.s === "mismatch") {
    return (
      <Screen title="Update available — reload">
        <button className="mt-4 rounded bg-indigo-600 px-4 py-2" onClick={() => location.reload()}>
          Reload
        </button>
      </Screen>
    );
  }
  if (conn.s === "replaced") {
    return (
      <Screen title="Opened in another tab">
        <p className="mt-2 text-sm opacity-70">This room is open in another tab of this browser.</p>
        <button className="mt-4 rounded bg-indigo-600 px-4 py-2" onClick={() => session.current?.useHere()}>
          Use here
        </button>
      </Screen>
    );
  }
  if (conn.s === "gate") {
    return (
      <Screen title="Join room">
        <p className="mt-2 text-sm opacity-70">
          {preview === null ? "…" : preview.length ? `Here now: ${preview.join(", ")}` : "Nobody here yet."}
        </p>
        <label className="mt-4 block text-sm" htmlFor="display-name">
          Your name
        </label>
        <input
          id="display-name"
          className="mt-1 w-full rounded bg-white/10 px-3 py-2 text-base"
          value={name}
          maxLength={32}
          onChange={(e) => setName(e.target.value)}
        />
        <button
          className="mt-4 w-full rounded bg-indigo-600 px-4 py-3 text-lg font-medium disabled:opacity-50"
          disabled={!name.trim()}
          onClick={join}
        >
          Join
        </button>
      </Screen>
    );
  }
  if (!everConnected) return <main className="p-6">Connecting…</main>;
  // From here on the room view stays mounted through reconnects (UI-01: the player is never recreated).
  return <RoomView session={session.current!} />;
}

function Screen({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-md p-6">
      <h1 className="text-xl font-semibold">{title}</h1>
      {children}
    </main>
  );
}

function RoomView({ session }: { session: RoomSession }) {
  const state = useRoom();
  const playerEl = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const logEnd = useRef<HTMLLIElement>(null);
  const chip = chipFor(state);
  const notice = playerNotice(state.playerStatus, state.playback);
  const pb = state.playback;
  const toneClass = { green: "bg-emerald-600", amber: "bg-amber-600", grey: "bg-zinc-600", red: "bg-red-600" }[chip.tone];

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

  useEffect(() => logEnd.current?.scrollIntoView({ block: "end" }), [state.lines.length]);

  function loadUrl(e: React.FormEvent) {
    e.preventDefault();
    const parsed = parseYouTubeUrl(url);
    if (!parsed) return setUrlError("That doesn’t look like a YouTube link.");
    setUrlError(null);
    session.command({ name: "load", videoId: parsed.videoId, ...(parsed.startAt !== undefined ? { startAt: parsed.startAt } : {}) });
    setUrl("");
  }

  const seekBy = (d: number) => session.command({ name: "seek", pos: Math.max(0, session.expectedNow() + d) });

  return (
    <main className="mx-auto grid h-full max-w-6xl grid-cols-1 gap-3 p-3 lg:grid-cols-[1fr_22rem]">
      <section className="min-w-0">
        <header className="mb-2 flex items-center justify-between gap-2">
          <h1 className="truncate text-lg font-semibold">{state.roomName}</h1>
          <span role="status" aria-live="polite" className={`rounded-full px-3 py-1 text-sm ${toneClass}`}>
            {chip.label}
          </span>
        </header>

        <div className="relative aspect-video w-full overflow-hidden rounded bg-black">
          <div ref={playerEl} className="absolute inset-0 [&>iframe]:h-full [&>iframe]:w-full" />
          {notice === "empty" && (
            <div className="absolute inset-0 grid place-items-center text-center text-sm opacity-80">
              Paste a YouTube link to start
            </div>
          )}
        </div>
        {notice === "blocked" && (
          <p role="alert" className="mt-2 rounded bg-amber-900/60 p-2 text-sm">
            YouTube player blocked — disable your blocker for this site.{" "}
            <button className="underline" onClick={() => playerEl.current && session.retryPlayer(playerEl.current)}>
              Retry
            </button>
          </p>
        )}

        {/* Our controls sit below the player, never on top of it. */}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button
            className="rounded bg-indigo-600 px-3 py-2 disabled:opacity-50"
            disabled={!pb?.videoId}
            onClick={() => session.command({ name: pb?.status === "playing" ? "pause" : "play" })}
          >
            {pb?.status === "playing" ? "Pause" : "Play"}
          </button>
          <button className="rounded bg-white/10 px-3 py-2" disabled={!pb?.videoId} onClick={() => seekBy(-10)}>
            −10 s
          </button>
          <button className="rounded bg-white/10 px-3 py-2" disabled={!pb?.videoId} onClick={() => seekBy(10)}>
            +10 s
          </button>
          <button className="rounded bg-white/10 px-3 py-2" disabled={!pb?.videoId} onClick={() => session.resync()}>
            Resync me
          </button>
          <label className="ml-auto text-sm">
            Speed{" "}
            <select
              className="rounded bg-white/10 px-2 py-1"
              value={pb?.rate ?? 1}
              onChange={(e) => session.command({ name: "rate", r: Number(e.target.value) })}
            >
              {RATES.map((r) => (
                <option key={r} value={r} className="text-black">
                  {r}×
                </option>
              ))}
            </select>
          </label>
        </div>

        <form className="mt-3 flex gap-2" onSubmit={loadUrl}>
          <input
            className="min-w-0 flex-1 rounded bg-white/10 px-3 py-2 text-base"
            placeholder="Paste a YouTube link"
            aria-label="YouTube link"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <button className="rounded bg-indigo-600 px-4 py-2">Play now</button>
        </form>
        {urlError && <p role="alert" className="mt-1 text-sm text-red-400">{urlError}</p>}
      </section>

      <aside className="flex min-h-0 flex-col">
        <p className="text-sm opacity-70">In room: {state.members.map((m) => m.name).join(", ")}</p>
        <ul role="log" aria-live="polite" className="my-2 flex-1 space-y-1 overflow-y-auto text-sm">
          {state.lines.map((l) => (
            <li key={l.id} className={l.kind === "system" ? "opacity-60" : undefined}>
              {l.kind === "chat" ? <b>{l.who}: </b> : null}
              {l.text}
            </li>
          ))}
          <li ref={logEnd} />
        </ul>
        {state.toast && (
          <p role="alert" className="mb-2 rounded bg-red-900/60 p-2 text-sm" onClick={() => state.set({ toast: null })}>
            {state.toast}
          </p>
        )}
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const text = draft.trim();
            if (text) session.send({ type: "echo", text });
            setDraft("");
          }}
        >
          <input
            className="min-w-0 flex-1 rounded bg-white/10 px-3 py-2 text-base"
            value={draft}
            maxLength={1000}
            onChange={(e) => setDraft(e.target.value)}
            aria-label="Message"
          />
          <button className="rounded bg-indigo-600 px-4 py-2">Send</button>
        </form>
      </aside>
    </main>
  );
}
