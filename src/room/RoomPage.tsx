import { useEffect, useReducer, useRef, useState } from "react";
import { PROTOCOL_VERSION, PreviewSchema } from "../../shared/protocol";
import { readLocal, writeLocal } from "../app/storage";
import { HANDSHAKE_TIMEOUT_MS, canSendCommands, connReducer, initialConn } from "./connection";
import { connectRoom, type RoomSocket } from "./socket";

interface Line {
  id: number;
  who: string;
  text: string;
}

export function RoomPage({ roomId }: { roomId: string }) {
  const [conn, dispatch] = useReducer(connReducer, initialConn);
  const [name, setName] = useState(() => readLocal("wt.name") ?? "");
  const [preview, setPreview] = useState<string[] | null>(null);
  const [roomGone, setRoomGone] = useState(false);
  const [lines, setLines] = useState<Line[]>([]);
  const [draft, setDraft] = useState("");
  const sock = useRef<RoomSocket | null>(null);
  const lineId = useRef(0);
  const clientId = useRef(crypto.randomUUID());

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

  useEffect(() => () => sock.current?.close(), []);

  function join() {
    const trimmed = name.trim();
    if (!trimmed) return;
    writeLocal("wt.name", trimmed);
    dispatch({ t: "join" });
    let timer: ReturnType<typeof setTimeout> | undefined;
    sock.current = connectRoom(roomId, {
      onOpen() {
        dispatch({ t: "open" });
        sock.current?.send({ type: "hello", v: PROTOCOL_VERSION, name: trimmed, clientId: clientId.current });
        timer = setTimeout(() => dispatch({ t: "handshake-timeout" }), HANDSHAKE_TIMEOUT_MS);
      },
      onMessage(msg) {
        if (msg.type === "welcome") {
          clearTimeout(timer);
          dispatch({ t: "welcome", userId: msg.userId, roomName: msg.roomName, members: msg.members });
        } else if (msg.type === "members") {
          dispatch({ t: "members", members: msg.members });
        } else if (msg.type === "echo") {
          setLines((l) => [...l, { id: lineId.current++, who: msg.from.name, text: msg.text }]);
        }
      },
      onClose(code) {
        clearTimeout(timer);
        dispatch({ t: "close", code });
      },
    });
  }

  function sendDraft() {
    const text = draft.trim();
    if (!text || !canSendCommands(conn)) return;
    sock.current?.send({ type: "echo", text });
    setDraft("");
  }

  if (roomGone || conn.s === "gone") {
    return (
      <main className="mx-auto max-w-md p-6">
        <h1 className="text-xl font-semibold">Room no longer exists</h1>
        <a className="mt-4 inline-block rounded bg-indigo-600 px-4 py-2" href="/">
          Create new room
        </a>
      </main>
    );
  }
  if (conn.s === "mismatch") {
    return (
      <main className="mx-auto max-w-md p-6">
        <h1 className="text-xl font-semibold">Update available — reload</h1>
        <button className="mt-4 rounded bg-indigo-600 px-4 py-2" onClick={() => location.reload()}>
          Reload
        </button>
      </main>
    );
  }
  if (conn.s === "gate") {
    return (
      <main className="mx-auto max-w-md p-6">
        <h1 className="text-xl font-semibold">Join room</h1>
        <p className="mt-2 text-sm opacity-70">
          {preview === null ? "…" : preview.length ? `Here now: ${preview.join(", ")}` : "Nobody here yet."}
        </p>
        <label className="mt-4 block text-sm" htmlFor="display-name">Your name</label>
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
      </main>
    );
  }
  if (conn.s === "disconnected") {
    return (
      <main className="mx-auto max-w-md p-6">
        <h1 className="text-xl font-semibold">Disconnected</h1>
        <button className="mt-4 rounded bg-indigo-600 px-4 py-2" onClick={() => location.reload()}>
          Reload
        </button>
      </main>
    );
  }
  if (conn.s !== "connected") {
    return <main className="p-6">Connecting…</main>;
  }
  return (
    <main className="mx-auto flex h-full max-w-xl flex-col p-4">
      <h1 className="text-lg font-semibold">{conn.roomName}</h1>
      <p className="text-sm opacity-70">In room: {conn.members.map((m) => m.name).join(", ")}</p>
      <ul role="log" aria-live="polite" className="my-3 flex-1 space-y-1 overflow-y-auto">
        {lines.map((l) => (
          <li key={l.id}>
            <b>{l.who}:</b> {l.text}
          </li>
        ))}
      </ul>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          sendDraft();
        }}
      >
        <input
          className="flex-1 rounded bg-white/10 px-3 py-2 text-base"
          value={draft}
          maxLength={1000}
          onChange={(e) => setDraft(e.target.value)}
          aria-label="Message"
        />
        <button className="rounded bg-indigo-600 px-4 py-2">Send</button>
      </form>
    </main>
  );
}
