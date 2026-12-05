import { useState } from "react";
import { CreateRoomResponse } from "../../shared/protocol";
import { AvatarStack } from "../ui/Avatar";
import { Icon } from "../ui/icons";
import { Brand } from "../ui/Logo";
import { writeLocal } from "./storage";

export function Home() {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/rooms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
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

      <main className="mx-auto grid w-full max-w-5xl flex-1 items-center gap-10 px-4 py-10 md:grid-cols-2">
        <section>
          <h1 className="text-4xl font-bold leading-tight tracking-tight sm:text-5xl">Watch YouTube together, in sync.</h1>
          <p className="mt-4 max-w-md text-lg text-muted">
            Make a private room, share the link, and everyone’s video plays, pauses and seeks together. Chat sits right beside it.
          </p>

          <form onSubmit={create} className="mt-8 max-w-md">
            <label htmlFor="room-name" className="text-sm text-muted">
              Room name <span className="opacity-70">(optional)</span>
            </label>
            <div className="mt-1 flex gap-2">
              <input
                id="room-name"
                className="min-w-0 flex-1 rounded-full border border-line bg-bg px-4 py-2.5 text-base outline-none focus:border-link"
                placeholder="Friday movie night"
                value={name}
                maxLength={60}
                onChange={(e) => setName(e.target.value)}
              />
              <button
                className="rounded-full bg-fg px-5 py-2.5 font-medium text-bg transition hover:bg-white disabled:opacity-50"
                disabled={busy}
              >
                {busy ? "Creating…" : "Create room"}
              </button>
            </div>
            {error && (
              <p role="alert" className="mt-3 text-sm text-danger">
                {error}
              </p>
            )}
          </form>

          <ul className="mt-10 space-y-3 text-sm text-muted">
            <li className="flex items-center gap-3">
              <Icon name="resync" className="text-fg" /> Playback stays within a fraction of a second, even after a reconnect.
            </li>
            <li className="flex items-center gap-3">
              <Icon name="chat" className="text-fg" /> Replies, reactions and emoji in a live chat.
            </li>
            <li className="flex items-center gap-3">
              <Icon name="link" className="text-fg" /> No accounts. Anyone with the link can join.
            </li>
          </ul>
        </section>

        {/* A static preview of the room, so the page shows what you get. */}
        <section aria-hidden="true" className="rounded-2xl border border-line bg-surface p-3 shadow-2xl">
          <div className="grid aspect-video place-items-center rounded-xl bg-black">
            <span className="grid h-16 w-16 place-items-center rounded-full bg-white/10">
              <Icon name="play" size={34} />
            </span>
          </div>
          <div className="mt-3 flex items-center justify-between px-1">
            <div>
              <p className="font-medium">Friday movie night</p>
              <p className="flex items-center gap-1.5 text-sm text-muted">
                <span className="pulse-dot inline-block h-2 w-2 rounded-full bg-live" /> In sync
              </p>
            </div>
            <AvatarStack names={["Sam Rivera", "Priya N", "Jo", "Alex Kim"]} />
          </div>
        </section>
      </main>
    </div>
  );
}
