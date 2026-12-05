import { useEffect, useRef, useState } from "react";
import { useKeyboardHeight } from "./keyboard";
import { PreviewSchema } from "../../shared/protocol";
import { parseYouTubeUrl } from "../../shared/youtube-url";
import { readLocal, writeLocal } from "../app/storage";
import { ChatPanel } from "../chat/ChatPanel";
import { Avatar, AvatarStack } from "../ui/Avatar";
import { Icon } from "../ui/icons";
import { Brand } from "../ui/Logo";
import { browserFsDeps, isTypingTarget, toggleFullscreen, watchFullscreen } from "./fullscreen";
import { RoomSession } from "./session";
import { SettingsDialog } from "./SettingsDialog";
import { isInteractiveTarget, shortcutFor } from "./shortcuts";
import { ErrorCard } from "./ErrorCard";
import { UndoSeek } from "./UndoSeek";
import { chipFor, playerNotice, useRoom } from "./store";

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];

export function RoomPage({ roomId }: { roomId: string }) {
  const conn = useRoom((s) => s.conn);
  const [name, setName] = useState(() => readLocal("wt.name") ?? "");
  const [preview, setPreview] = useState<string[] | null>(null);
  const [access, setAccess] = useState({ passcodeRequired: false, locked: false });
  const [passcode, setPasscode] = useState("");
  const [roomTitle, setRoomTitle] = useState("");
  const [roomGone, setRoomGone] = useState(false);
  const [everConnected, setEverConnected] = useState(false);
  const session = useRef<RoomSession | null>(null);
  // A refresh puts you straight back in with the name you joined with (no gate); "Leave" forgets it.
  const [autoName] = useState(() => readLocal(`wt.joined.${roomId}`));

  useEffect(() => {
    const s = new RoomSession(roomId);
    session.current = s;
    if (autoName) s.join(autoName);
    return () => {
      s.dispose();
      session.current = null;
    };
  }, [roomId, autoName]);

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
          setAccess({ passcodeRequired: p.passcodeRequired, locked: p.locked });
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
    writeLocal(`wt.joined.${roomId}`, trimmed);
    session.current?.join(trimmed, passcode.trim() || undefined);
  }

  function retry(e: React.FormEvent) {
    e.preventDefault();
    if (passcode.trim()) session.current?.retryWithPasscode(passcode.trim());
  }

  if (roomGone || conn.s === "gone") {
    return (
      <Screen title="This room no longer exists" body="Rooms are deleted after 30 days without anyone in them.">
        <a className="mt-6 inline-block rounded-md bg-signal px-5 py-2.5 font-medium text-on-signal" href="/">
          Create a new room
        </a>
      </Screen>
    );
  }
  if (conn.s === "mismatch") {
    return (
      <Screen title="Update available" body="The app was updated while this tab was open. Reload to keep watching.">
        <button className="mt-6 rounded-md bg-signal px-5 py-2.5 font-medium text-on-signal" onClick={() => location.reload()}>
          Reload
        </button>
      </Screen>
    );
  }
  if (conn.s === "replaced") {
    return (
      <Screen title="Opened in another tab" body="This room is open in another tab of this browser. Only one tab can be in the room at a time.">
        <button className="mt-6 rounded-md bg-signal px-5 py-2.5 font-medium text-on-signal" onClick={() => session.current?.useHere()}>
          Use here
        </button>
      </Screen>
    );
  }
  if (conn.s === "quota") {
    const reset = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() + 1));
    return (
      <Screen
        title="Service limit reached"
        body={`This free service has used its daily allowance. It resets at ${reset.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} your time, and this page will reconnect on its own.`}
      />
    );
  }
  if (conn.s === "kicked") {
    return (
      <Screen title="You were removed from this room" body="The owner removed you. You can ask them for a new link if this was a mistake.">
        <a className="mt-6 inline-block rounded-md bg-signal px-5 py-2.5 font-medium text-on-signal" href="/">
          Back to the start
        </a>
      </Screen>
    );
  }
  if (conn.s === "unauthorized") {
    if (conn.reason === "locked") {
      return <Screen title="This room is locked" body="The owner has stopped new people from joining. Ask them to unlock it." />;
    }
    if (conn.reason === "throttled") {
      return <Screen title="Too many wrong passcodes" body="Wait a minute, then try again." />;
    }
    return (
      <Screen title="This room needs a passcode" body={conn.reason === "wrong-passcode" ? "That passcode didn’t work. Try again." : "Ask whoever invited you for the passcode."}>
        <form onSubmit={retry} className="mt-6 text-left">
          <label className="text-sm text-muted" htmlFor="room-pass">
            Passcode
          </label>
          <input
            id="room-pass"
            type="password"
            autoComplete="off"
            autoFocus
            className="mt-1 w-full rounded-md border border-line bg-bg px-4 py-2.5 text-base outline-none focus:border-link"
            value={passcode}
            maxLength={64}
            onChange={(e) => setPasscode(e.target.value)}
          />
          <button className="mt-4 w-full rounded-md bg-signal px-5 py-3 text-base font-medium text-on-signal disabled:opacity-40" disabled={!passcode.trim()}>
            Join room
          </button>
        </form>
      </Screen>
    );
  }
  if (conn.s === "gate" && access.locked && !autoName) {
    return <Screen title={roomTitle || "This room is locked"} body="The owner has stopped new people from joining. Ask them to unlock it." />;
  }
  if (conn.s === "gate" && !autoName) {
    return (
      <Screen title={roomTitle || "Join room"} body={preview === null ? "" : preview.length ? "Here now" : "Nobody is here yet — you’ll be first."}>
        {preview && preview.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
            {preview.map((n, i) => (
              <span key={`${n}-${i}`} className="flex items-center gap-2 rounded-md bg-raised py-1 pl-1 pr-3 text-sm">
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
              autoComplete="nickname"
              className="min-w-0 flex-1 rounded-md border border-line bg-bg px-4 py-2.5 text-base outline-none focus:border-link"
              value={name}
              maxLength={32}
              autoFocus
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          {access.passcodeRequired && (
            <>
              <label className="mt-4 block text-sm text-muted" htmlFor="gate-pass">
                Room passcode
              </label>
              <input
                id="gate-pass"
                type="password"
                autoComplete="off"
                className="mt-1 w-full rounded-md border border-line bg-bg px-4 py-2.5 text-base outline-none focus:border-link"
                value={passcode}
                maxLength={64}
                onChange={(e) => setPasscode(e.target.value)}
              />
            </>
          )}
          <button className="mt-4 w-full rounded-md bg-signal px-5 py-3 text-base font-medium text-on-signal disabled:opacity-40" disabled={!name.trim() || (access.passcodeRequired && !passcode.trim())}>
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
        <div className="w-full max-w-sm rounded-lg border border-line bg-surface p-6 text-center">
          <h1 className="text-xl font-semibold">{title}</h1>
          {body && <p className="mt-2 text-sm text-muted">{body}</p>}
          {children}
        </div>
      </main>
    </div>
  );
}

const pill = "inline-flex min-h-10 shrink-0 items-center gap-2 rounded-md border border-line bg-raised px-3.5 py-2 text-sm font-medium whitespace-nowrap transition hover:bg-hover disabled:opacity-40 disabled:hover:bg-raised";

function RoomView({ session, roomId }: { session: RoomSession; roomId: string }) {
  const state = useRoom();
  const playerEl = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [fsOn, setFsOn] = useState(false);
  const kbHeight = useKeyboardHeight();
  const strip = kbHeight !== null && !fsOn;
  const [theater, setTheater] = useState(false);
  const roomEl = useRef<HTMLDivElement>(null);
  const wide = fsOn || theater;
  // Fullscreen: video fills the screen, chat floats over it, controls fade out when idle.
  const [chatOpen, setChatOpen] = useState(true);
  const [ctlShown, setCtlShown] = useState(true);
  const ctlTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const poke = () => {
    setCtlShown(true);
    clearTimeout(ctlTimer.current);
    ctlTimer.current = setTimeout(() => setCtlShown(false), 3000);
  };
  useEffect(() => {
    if (fsOn) poke();
    else clearTimeout(ctlTimer.current);
    return () => clearTimeout(ctlTimer.current);
  }, [fsOn]);
  const showCtl = !fsOn || ctlShown;
  // After a reload the page has had no click yet, so the browser may refuse to start sound: ask for one.
  const [armed, setArmed] = useState(() => !navigator.userActivation?.hasBeenActive);
  useEffect(() => {
    if (!armed) return;
    const off = () => setArmed(false);
    window.addEventListener("click", off);
    window.addEventListener("keydown", off);
    return () => {
      window.removeEventListener("click", off);
      window.removeEventListener("keydown", off);
    };
  }, [armed]);
  const chip = chipFor(state);
  const notice = playerNotice(state.playerStatus, state.playback);
  const pb = state.playback;
  const needsTap = armed && pb?.status === "playing" && !!pb.videoId;
  const dot = { green: "bg-live", amber: "bg-signal lamp-breathe", grey: "bg-muted", red: "bg-danger" }[chip.tone];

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

  // UI-05: fullscreen state comes from the browser event (Esc / Back also arrive here).
  useEffect(() => watchFullscreen(setFsOn), []);

  useEffect(() => {
    document.title = `${state.roomName || "Room"} · Watch Together`;
    return () => {
      document.title = "Watch Together";
    };
  }, [state.roomName]);

  async function goFullscreen() {
    if (!roomEl.current) return;
    const r = await toggleFullscreen(roomEl.current, browserFsDeps());
    if (r === "theater") {
      setTheater(true);
      const phone = matchMedia("(pointer: coarse) and (orientation: portrait)").matches;
      state.set({ toast: `Fullscreen isn’t available here, so theater mode is on instead.${phone ? " Rotate your phone for a bigger picture." : ""}` });
    }
  }

  // f = fullscreen, t = theater (never while typing, never with modifiers)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return;
      if (readLocal("wt.shortcuts") === "off") return; // WCAG 2.1.4: single-key shortcuts can be turned off
      const action = shortcutFor(e.key, isInteractiveTarget(e.target));
      if (action === null) return;
      if (action !== "fullscreen") e.preventDefault(); // Space would scroll the page, "/" would open quick-find
      const st = useRoom.getState().playback;
      if (action === "fullscreen") void goFullscreen();
      else if (action === "theater") setTheater((v) => !v);
      else if (action === "chat") setChatOpen((v) => !v);
      else if (action === "resync") session.resync();
      else if (action === "playpause" && st?.videoId) session.command({ name: st.status === "playing" ? "pause" : "play" });
      else if (action === "back" && st?.videoId) session.command({ name: "seek", pos: Math.max(0, session.expectedNow() - 10) });
      else if (action === "forward" && st?.videoId) session.command({ name: "seek", pos: Math.max(0, session.expectedNow() + 10) });
      else if (action === "focus-chat") {
        setChatOpen(true);
        requestAnimationFrame(() => document.querySelector<HTMLInputElement>('input[aria-label="Message"]')?.focus());
      }
      poke();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // goFullscreen only reads refs and the stable store setter
  }, []);

  function addToQueue() {
    const parsed = parseYouTubeUrl(url);
    if (!parsed) return setUrlError("That doesn’t look like a YouTube link.");
    setUrlError(null);
    session.queueAdd(parsed.videoId, parsed.startAt);
    setUrl("");
  }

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
    <div ref={roomEl} className="flex h-full flex-col bg-bg" style={strip ? { height: kbHeight } : undefined}>
      <header className={`${fsOn ? "hidden" : "flex"} shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-3 py-2 sm:px-4`}>
        <Brand />
        {/* search-style bar, the way video sites take a link or query */}
        <form onSubmit={loadUrl} className="order-last flex min-w-0 basis-full md:order-none md:mx-auto md:max-w-xl md:flex-1 md:basis-auto">
          <input
            className="min-w-0 flex-1 min-h-10 rounded-l-md border border-line bg-bg px-4 py-2 text-sm outline-none focus:border-link"
            placeholder="Paste a YouTube link to play it for everyone"
            aria-label="YouTube link"
            autoComplete="off"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <button className="min-h-10 border border-l-0 border-line bg-raised px-4 text-sm font-medium hover:bg-hover">Play</button>
          <button type="button" onClick={addToQueue} className="min-h-10 rounded-r-md border border-l-0 border-line bg-raised px-4 text-sm font-medium hover:bg-hover">
            Add to queue
          </button>
        </form>
        <div className="ml-auto flex items-center gap-3 md:ml-0">
          <AvatarStack names={names} />
          {state.isOwner && <SettingsDialog session={session} pillClass={pill} />}
          <button className={pill} onClick={share}>
            <Icon name={copied ? "check" : "link"} size={18} />
            <span className="sr-only sm:not-sr-only">{copied ? "Link copied" : "Share"}</span>
          </button>
          <button
            className={pill}
            title="Leave this room"
            onClick={() => {
              writeLocal(`wt.joined.${roomId}`, "");
              location.assign("/");
            }}
          >
            Leave
          </button>
        </div>
      </header>

      <main className={`${fsOn ? "relative block overflow-hidden p-0" : "flex flex-col gap-3 overflow-y-auto p-3 sm:p-4 lg:grid lg:gap-4 lg:overflow-hidden land:grid land:grid-cols-[minmax(0,1fr)_300px] land:gap-3 land:overflow-hidden land:p-2"} min-h-0 flex-1 ${wide ? "lg:grid-cols-[minmax(0,1fr)_320px]" : "lg:grid-cols-[minmax(0,1fr)_380px]"}`}>
        <section className={fsOn ? "absolute inset-0" : "min-w-0 shrink-0 lg:overflow-y-auto lg:pr-1 land:overflow-y-auto"}>
          <div className={`relative mx-auto aspect-video w-full overflow-hidden rounded-lg bg-black [color-scheme:dark] ${strip ? "max-lg:!max-h-24" : ""} ${fsOn ? "!aspect-auto h-full !max-h-none !rounded-none portrait:!aspect-video portrait:!h-auto portrait:mt-14" : wide ? "lg:max-h-[calc(100dvh-8.5rem)]" : "lg:max-h-[calc(100dvh-13.5rem)]"} land:max-h-[calc(100dvh-9.5rem)]`}>
            {/* @state UI-01 — this one element holds the player for every layout (phone, landscape, desktop, theater, fullscreen); layouts change by CSS only, so the iframe is never destroyed or recreated */}
            <div ref={playerEl} className="absolute inset-0 [&>iframe]:h-full [&>iframe]:w-full" />
            {needsTap && (
              <button
                className="absolute inset-0 z-10 grid place-items-center bg-black/70 text-center"
                onClick={() => session.resync()}
              >
                <span>
                  <span className="mx-auto grid h-14 w-14 place-items-center rounded-md bg-signal text-on-signal">
                    <Icon name="play" size={30} />
                  </span>
                  <span className="mt-3 block font-medium">Resume playback</span>
                  <span className="block text-sm text-muted">Your browser needs one click before it plays sound.</span>
                </span>
              </button>
            )}
            {state.videoInfo?.kind === "upcoming" && state.videoInfo.videoId === state.playback?.videoId && (
              <div className="absolute inset-0 z-10 grid place-items-center bg-black p-4 text-center text-[#e9e6df]">
                <div className="max-w-sm">
                  <p className="font-medium">This live stream hasn’t started yet</p>
                  {state.videoInfo.scheduledAt && (
                    <p className="mt-1 text-sm text-[#a8b0bb]">Scheduled for {new Date(state.videoInfo.scheduledAt).toLocaleString()}. It starts for everyone when it goes live.</p>
                  )}
                </div>
              </div>
            )}
            {state.unplayable && state.unplayable.videoId === state.playback?.videoId && (
              <ErrorCard session={session} u={state.unplayable} hasQueue={state.queue.length > 0} />
            )}
            {notice === "empty" && (
              <div className="absolute inset-0 z-10 grid place-items-center bg-black p-4 text-center">
                <div>
                  <span className="mx-auto grid h-14 w-14 place-items-center rounded-md bg-white/10">
                    <Icon name="play" size={30} />
                  </span>
                  <p className="mt-3 font-medium">Nothing is playing</p>
                  <p className="text-sm text-muted">Paste a YouTube link in the bar above and it starts for everyone.</p>
                </div>
              </div>
            )}
          </div>
          {state.autoplayBlocked && (
            // @state PLY-10 — autoplay blocked: a banner outside the player; the tap starts playback and resyncs
            <p role="status" className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warn/40 bg-warn/10 p-3 text-sm">
              Your browser blocked autoplay.
              <button className="min-h-10 rounded-md bg-signal px-4 font-medium text-on-signal" onClick={() => session.startAfterBlock()}>
                Tap to start
              </button>
            </p>
          )}
          {state.playback?.kind === "live" && state.videoInfo?.kind === "live" && (
            <p className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-raised p-3 text-sm">
              <span>
                <span className="mr-2 inline-flex items-center gap-1.5 rounded bg-danger px-1.5 py-0.5 font-mono text-xs font-medium text-white">
                  <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-white" />
                  LIVE
                </span>
                Everyone watches the same stream. Viewers may be a few seconds apart, and pause and play are only yours.
              </span>
              <button className="min-h-10 rounded-md border border-line px-4 font-medium hover:bg-hover" onClick={() => session.jumpToLive()}>
                Jump to live
              </button>
            </p>
          )}
          {state.videoInfo?.check === "failed" && state.playback?.videoId === state.videoInfo.videoId && (
            <p className="mt-2 text-xs text-muted">Couldn’t check whether this is a live stream, so it’s being treated as a normal video.</p>
          )}
          {state.adSuspected && (
            <p role="status" className="mt-3 rounded-lg border border-line bg-raised p-3 text-sm">
              An ad may be playing for you. Everyone else will wait until it ends.
            </p>
          )}
          <UndoSeek session={session} />
          {state.owner.claimUserId !== null && state.owner.claimUserId === state.userId && (
            <p role="status" className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-raised p-3 text-sm">
              The owner has been away for over 10 minutes. You’re the person who has been here longest.
              <button className="min-h-10 rounded-md bg-signal px-4 font-medium text-on-signal" onClick={() => session.claimOwnership()}>
                Claim ownership
              </button>
            </p>
          )}
          {state.waiting.length > 0 && (
            <p role="status" className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-raised p-3 text-sm">
              Waiting for {state.waiting.join(", ")}…
              {(state.settings.control === "everyone" || state.isOwner) && (
                <button className="min-h-10 rounded-md border border-line px-4 font-medium hover:bg-hover" onClick={() => session.command({ name: "play" })}>
                  Play anyway
                </button>
              )}
            </p>
          )}
          {notice === "blocked" && (
            <p role="alert" className="mt-3 rounded-lg border border-warn/40 bg-warn/10 p-3 text-sm">
              The YouTube player is blocked. Turn off your ad blocker for this site, then{" "}
              <button className="font-medium text-link underline" onClick={() => playerEl.current && session.retryPlayer(playerEl.current)}>
                try again
              </button>
              . Chat still works.
            </p>
          )}

          {fsOn && (
            // YouTube's iframe swallows mouse events, so a strip over the bottom edge wakes the controls
            <div className="absolute inset-x-0 top-0 z-10 h-20" onMouseMove={poke} onTouchStart={poke} aria-hidden="true" />
          )}
          <div
            onFocusCapture={() => fsOn && poke()}
            onMouseMove={() => fsOn && poke()}
            className={`flex flex-wrap items-center justify-between gap-2 ${
              fsOn
                ? `absolute inset-x-0 top-0 z-20 justify-center bg-gradient-to-b from-black/75 to-transparent px-5 pb-10 pt-4 text-[#e9e6df] transition-opacity duration-300 [color-scheme:dark] ${showCtl ? "opacity-100" : "pointer-events-none opacity-0"}`
                : "mt-3"
            }`}
          >
            <div className={`min-w-0 land:hidden ${fsOn ? "!hidden" : ""}`}>
              <h1 className="truncate text-xl font-semibold tracking-tight">{state.roomName}</h1>
              <p role="status" aria-live="polite" className="mt-1 flex items-center gap-2 font-mono text-xs uppercase tracking-wider text-muted">
                <span className={`inline-block h-2 w-2 rounded-full ${dot}`} />
                {chip.label}
                <span aria-hidden="true">·</span>
                {names.length} watching
              </p>
            </div>
            <div className="relative -mx-3 flex w-[calc(100%+1.5rem)] items-center gap-2 overflow-x-auto px-3 pb-1 sm:mx-0 sm:w-auto sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0">
              <button
                className="inline-flex min-h-10 shrink-0 items-center gap-2 rounded-md bg-signal px-5 py-2 text-sm font-semibold text-on-signal transition hover:brightness-110 disabled:opacity-40"
                disabled={!pb?.videoId}
                title="Play or pause (K or Space)"
                onClick={() => session.command({ name: pb?.status === "playing" ? "pause" : "play" })}
              >
                <Icon name={pb?.status === "playing" ? "pause" : "play"} size={18} />
                {pb?.status === "playing" ? "Pause" : "Play"}
              </button>
              <button className={pill} disabled={!pb?.videoId} onClick={() => seekBy(-10)} aria-label="Back 10 seconds" title="Back 10 seconds (J)">
                −10s
              </button>
              <button className={pill} disabled={!pb?.videoId} onClick={() => seekBy(10)} aria-label="Forward 10 seconds" title="Forward 10 seconds (L)">
                +10s
              </button>
              <button className={pill} disabled={!pb?.videoId} onClick={() => session.resync()} title="Jump back to where everyone is (R)">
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
              <button className={`${pill} ${fsOn ? "!hidden" : ""}`} onClick={() => setTheater((v) => !v)} aria-pressed={theater} title="Theater mode (T)">
                <Icon name="theater" size={18} /> <span className="hidden xl:inline">Theater</span>
              </button>
              {fsOn && (
                <button className={pill} onClick={() => setChatOpen((v) => !v)} aria-pressed={chatOpen} title="Show or hide chat (C)">
                  <Icon name="send" size={18} /> Chat
                </button>
              )}
              <button className={pill} onClick={() => void goFullscreen()} title="Fullscreen with chat (F)">
                <Icon name={fsOn ? "fullscreenExit" : "fullscreen"} size={18} /> <span className="hidden xl:inline">{fsOn ? "Exit" : "Fullscreen"}</span>
                <span className="sr-only xl:hidden">{fsOn ? "Exit fullscreen" : "Fullscreen"}</span>
              </button>
            </div>
          </div>

          {(state.conn.s === "reconnecting" || state.conn.s === "offline" || state.conn.s === "connecting" || state.conn.s === "handshaking") && (
            <p role="status" className="mt-3 rounded-lg border border-line bg-raised p-3 text-sm">
              {state.conn.s === "offline"
                ? "You’re offline. This page reconnects when your network is back."
                : "Connection lost. Reconnecting… your messages are kept and sent once you’re back."}
            </p>
          )}
          {urlError && (
            <p role="alert" className="mt-3 text-sm text-danger">
              {urlError}
            </p>
          )}
          {state.toast && (
            <p role="status" className="mt-3 flex items-start justify-between gap-3 rounded-lg border border-danger/40 bg-danger/10 p-3 text-sm">
              {state.toast}
              <button aria-label="Dismiss" onClick={() => state.set({ toast: null })}>
                <Icon name="close" size={16} />
              </button>
            </p>
          )}
        </section>

        {(!fsOn || chatOpen) && <ChatPanel session={session} overlay={fsOn} />}
      </main>
    </div>
  );
}
