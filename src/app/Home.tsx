import { useState } from "react";
import { CreateRoomResponse } from "../../shared/protocol";
import { writeLocal } from "./storage";

export function Home() {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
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
      setError("Couldn’t create the room. Try again.");
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-md p-6">
      <h1 className="text-2xl font-semibold">Watch Together</h1>
      <label className="mt-6 block text-sm" htmlFor="room-name">
        Room name (optional)
      </label>
      <input
        id="room-name"
        className="mt-1 w-full rounded bg-white/10 px-3 py-2 text-base"
        value={name}
        maxLength={60}
        onChange={(e) => setName(e.target.value)}
      />
      <button
        className="mt-4 rounded bg-indigo-600 px-4 py-2 font-medium disabled:opacity-50"
        disabled={busy}
        onClick={create}
      >
        Create room
      </button>
      {error && <p role="alert" className="mt-3 text-sm text-red-400">{error}</p>}
    </main>
  );
}
