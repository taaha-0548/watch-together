import { useEffect, useState } from "react";
import { CreateRoomResponse } from "../../shared/protocol";
import { formatTime } from "../../shared/sync-math";
import { Brand } from "../ui/Logo";
import { writeLocal } from "./storage";

export function Home() {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [passcode, setPasscode] = useState("");

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/rooms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, ...(passcode.trim() ? { passcode: passcode.trim() } : {}) }),
      });
      if (!res.ok) throw new Error(String(res.status));
      const { roomId, ownerToken } = CreateRoomResponse.parse(await res.json());
      writeLocal(`wt.owner.${roomId}`, ownerToken);
      location.assign(`/r/${roomId}`);
    } catch {
      setError("Couldn’t create the room. Check your connection and try again.");
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-full flex-col">
      <header className="flex h-14 items-center border-b border-line px-4">
        <Brand />
      </header>

      <main className="mx-auto grid w-full max-w-5xl flex-1 content-center gap-12 px-4 py-12 md:grid-cols-[1.1fr_1fr] md:items-center">
        <section>
          <h1 className="text-4xl font-semibold leading-[1.05] sm:text-5xl">Same second on every screen.</h1>
          <p className="mt-5 max-w-md text-base leading-relaxed text-muted">
            Make a room, send the link, paste a YouTube video. Play, pause and seek happen for everyone at once, with chat beside it.
          </p>

          <form onSubmit={create} className="mt-8 max-w-md">
            <label htmlFor="room-name" className="text-sm text-muted">
              Room name, if you want one
            </label>
            <div className="mt-1.5 flex gap-2">
              <input
                id="room-name"
                className="min-w-0 flex-1 rounded-md border border-line bg-surface px-3 py-2.5 text-base outline-none placeholder:text-muted/60 focus:border-signal"
                placeholder="Friday film club"
                value={name}
                maxLength={60}
                onChange={(e) => setName(e.target.value)}
              />
              <button className="rounded-md bg-signal px-5 py-2.5 font-semibold text-on-signal transition hover:brightness-110 disabled:opacity-50" disabled={busy}>
                {busy ? "Creating…" : "Create room"}
              </button>
            </div>
            <label htmlFor="room-passcode" className="mt-4 block text-sm text-muted">
              Passcode, if you want people to need one
            </label>
            <input
              id="room-passcode"
              type="password"
              autoComplete="new-password"
              className="mt-1.5 w-full rounded-md border border-line bg-surface px-3 py-2.5 text-base outline-none focus:border-signal"
              value={passcode}
              maxLength={64}
              onChange={(e) => setPasscode(e.target.value)}
            />
            {error && (
              <p role="alert" className="mt-3 text-sm text-danger">
                {error}
              </p>
            )}
            <p className="mt-4 text-sm text-muted">No accounts. A room is deleted after a day with nobody in it, or when its owner closes it.</p>
          </form>
        </section>

        <SyncPair />
      </main>
    </div>
  );
}

/** Two "screens" reading the same timecode. It is the product in one picture, and it really ticks. */
function SyncPair() {
  const [t, setT] = useState(724);
  useEffect(() => {
    const id = setInterval(() => setT((v) => v + 1), 1000);
    return () => clearInterval(id);
  }, []);
  const screens = [
    { who: "Laptop", cls: "" },
    { who: "Phone", cls: "md:translate-x-10" },
  ];
  return (
    <figure aria-label="Two screens showing the same time" className="space-y-3">
      {screens.map((s) => (
        <div key={s.who} className={`rounded-lg border border-line bg-surface p-3 ${s.cls}`}>
          <div className="grid aspect-[16/7] place-items-center rounded-md bg-bg">
            <span className="font-mono text-4xl font-medium tabular-nums tracking-tight sm:text-5xl">{formatTime(t)}</span>
          </div>
          <div className="mt-2.5 flex items-center justify-between font-mono text-xs uppercase tracking-wider text-muted">
            <span>{s.who}</span>
            <span className="flex items-center gap-2">
              <span className="lamp-breathe inline-block h-2 w-2 rounded-full bg-live" /> In sync
            </span>
          </div>
        </div>
      ))}
    </figure>
  );
}
