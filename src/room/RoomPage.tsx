import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { HoldSpeed } from "./HoldSpeed";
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
import { PlayerHost } from "./PlayerHost";
import { SettingsDialog } from "./SettingsDialog";
import { FullscreenChat } from "../chat/FullscreenChat";
import { isInteractiveTarget, shortcutFor } from "./shortcuts";
import { ErrorCard } from "./ErrorCard";
import { UndoSeek } from "./UndoSeek";
import { chipFor, playerNotice, useRoom } from "./store";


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
      <Screen title="This room no longer exists" body="Rooms are deleted after a day without anyone in them.">
        <a className="mt-6 inline-block rounded-md bg-signal px-5 py-2.5 font-medium text-on-signal" href="/">
          Create a new room
        </a>
      </Screen>
    );
  }
  if (conn.s === "closed") {
    return (
      <Screen title="The owner closed this room" body="Its chat, queue and video are erased, and this browser has forgotten the room.">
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

const overlayBtn = "grid h-10 w-10 place-items-center rounded-md bg-black/40 text-white backdrop-blur-sm transition hover:bg-black/85 focus-visible:outline-2 focus-visible:outline-signal";
const pill = "inline-flex min-h-10 shrink-0 items-center gap-2 rounded-md border border-line bg-raised px-3.5 py-2 text-sm font-medium whitespace-nowrap transition hover:bg-hover disabled:opacity-40 disabled:hover:bg-raised";

function RoomView({ session, roomId }: { session: RoomSession; roomId: string }) {
  const state = useRoom();
  const playerEl = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [fsOn, setFsOn] = useState(false);
  const kbHeight = useKeyboardHeight();
  // The chat-only layout is for typing in the chat. Tapping the link box (in the header) must not hide the header: the box would lose focus and the keyboard would close at once.
  const [chatFocused, setChatFocused] = useState(false);
  useEffect(() => {
    const sync = () => setChatFocused(!!document.activeElement?.closest("[data-chat-input]"));
    const later = () => void setTimeout(sync, 0); // during focusout the next field is not active yet
    document.addEventListener("focusin", sync);
    document.addEventListener("focusout", later);
    return () => {
      document.removeEventListener("focusin", sync);
      document.removeEventListener("focusout", later);
    };
  }, []);
  const strip = kbHeight !== null && !fsOn && chatFocused;
  // the page stops scrolling while typing: bring it back to the top so the small player and the chat are what you see
  useEffect(() => {
    if (strip) document.querySelector("main")?.scrollTo(0, 0);
  }, [strip]);
  const [theater, setTheater] = useState(false);
  const roomEl = useRef<HTMLDivElement>(null);
  const wide = fsOn || theater;
  // Fullscreen: video fills the screen, chat floats over it, controls fade out when idle.
  const [composing, setComposing] = useState(false);
  const fsRef = useRef(false);
  useEffect(() => {
    fsRef.current = fsOn;
    setComposing(fsOn); // the chat box is open when fullscreen starts
  }, [fsOn]);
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
      else if (action === "chat") {
        if (fsRef.current) setComposing((v) => !v);
      }
      else if (action === "resync") session.resync();
      else if (action === "playpause" && st?.videoId) session.command({ name: st.status === "playing" ? "pause" : "play" });
      else if (action === "back" && st?.videoId) session.command({ name: "seek", pos: Math.max(0, session.expectedNow() - 10) });
      else if (action === "forward" && st?.videoId) session.command({ name: "seek", pos: Math.max(0, session.expectedNow() + 10) });
      else if (action === "focus-chat" && fsRef.current) setComposing(true);
      else if (action === "focus-chat") {
        requestAnimationFrame(() => document.querySelector<HTMLElement>('[aria-label="Message"]')?.focus());
      }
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

  const names = state.members.map((m) => m.name);

  return (
    <div ref={roomEl} className="flex h-full flex-col bg-bg" style={strip ? { height: kbHeight } : undefined}>
      <header className={`${fsOn || strip ? "hidden" : "flex"} shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-3 py-2 short:gap-y-1 short:py-1 sm:px-4 land:py-1`}>
        <Brand />
        {/* search-style bar, the way video sites take a link or query */}
        <form onSubmit={loadUrl} className="order-last flex min-w-0 basis-full md:order-none md:mx-auto md:max-w-xl md:flex-1 md:basis-auto land:order-none land:flex-1 land:basis-0">
          <input
            className="min-w-0 flex-1 min-h-10 rounded-l-md border border-line bg-bg px-4 py-2 text-sm pointer-coarse:text-base outline-none focus:border-link"
            placeholder="Paste a YouTube link to play it for everyone"
            aria-label="YouTube link"
            autoComplete="off"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <button className="min-h-10 border border-l-0 border-line bg-raised px-4 text-sm font-medium hover:bg-hover">Play</button>
          <button type="button" onClick={addToQueue} aria-label="Add to queue" className="min-h-10 rounded-r-md border border-l-0 border-line bg-raised px-4 land:px-3 text-sm font-medium hover:bg-hover">
            <span className="land:hidden">Add to queue</span>
            <span className="hidden land:inline" aria-hidden="true">+ Queue</span>
          </button>
        </form>
        <div className="ml-auto flex items-center gap-3 land:gap-2 md:ml-0">
          <AvatarStack names={names} />
          {state.isOwner && <SettingsDialog session={session} pillClass={pill} />}
          <button className={pill} onClick={share}>
            <Icon name={copied ? "check" : "link"} size={18} />
            <span className="sr-only sm:not-sr-only land:sr-only">{copied ? "Link copied" : "Share"}</span>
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

      <main className={`${fsOn ? "relative block overflow-hidden p-0" : strip ? "relative flex flex-col gap-2 overflow-hidden p-2 [&>aside]:!min-h-0" : "flex flex-col gap-3 short:gap-2 short:p-2 overflow-y-auto overscroll-y-contain p-3 sm:p-4 lg:grid lg:gap-4 lg:overflow-hidden land:grid land:grid-cols-[minmax(0,1fr)_clamp(16rem,34vw,300px)] land:gap-2 land:overflow-hidden land:p-2"} min-h-0 flex-1 ${wide ? "lg:grid-cols-[minmax(0,1fr)_320px]" : "lg:grid-cols-[minmax(0,1fr)_380px]"}`}>
        <section className={fsOn ? "absolute inset-0" : `relative min-w-0 shrink-0 lg:overflow-y-auto lg:pr-1 land:overflow-y-auto ${strip ? "[&>:not(:first-child)]:hidden" : ""}`}>
          <div className={`group/player relative mx-auto aspect-video w-full portrait:short:w-[min(100%,calc(28dvh*16/9))] land:w-[min(100%,calc((100dvh-7.3rem)*16/9))] overflow-hidden rounded-lg bg-black [color-scheme:dark] ${strip ? "max-lg:pointer-events-none max-lg:absolute max-lg:left-0 max-lg:top-0 max-lg:-z-10 max-lg:!aspect-auto max-lg:!h-28 max-lg:!w-[200px] max-lg:!max-h-none max-lg:[clip-path:inset(50%)]" : ""} ${fsOn ? "!aspect-auto !w-full h-full !max-h-none !rounded-none portrait:!aspect-video portrait:!h-auto portrait:mt-14" : wide ? "lg:max-h-[calc(100dvh-8.5rem)]" : "lg:max-h-[calc(100dvh-13.5rem)]"} land:max-h-[calc(100dvh-7.3rem)]`}>
            <PlayerHost session={session} hostRef={playerEl} />
            {fsOn && (
              // @state UI-19 — in fullscreen the only thing covered is the middle of the picture, where YouTube's big play/pause button sits, so a stray tap cannot pause; everything else (its title row, seek bar, and a tap anywhere else to show its controls) stays YouTube's. Play/pause is the button in the column on the right
              <div aria-hidden data-fs-shield className="absolute inset-x-[38%] inset-y-[30%] z-[4]" />
            )}
            <HoldSpeed session={session} tapToggles={!fsOn} />
            {fsOn && (
              // a column under YouTube's sound / CC / settings icons, same look as them
              <div className="absolute right-[max(1rem,env(safe-area-inset-right))] top-[max(4.5rem,calc(env(safe-area-inset-top)+3.5rem))] z-10 flex flex-col gap-1.5 opacity-60 transition-opacity duration-200 focus-within:opacity-100 hover:opacity-100 group-hover/player:opacity-100">
                <button className={overlayBtn} onClick={() => {
                    const opening = !composing;
                    // phones only raise the keyboard fully when the box is focused inside the tap itself, so draw it and focus it right here
                    flushSync(() => setComposing(opening));
                    if (opening) document.querySelector<HTMLElement>("[data-chat-input]")?.focus();
                  }} aria-pressed={composing} aria-label="Chat" title="Chat (C or /)">
                  <Icon name="chat" size={22} />
                </button>
                <button className={overlayBtn} onClick={() => session.command({ name: pb?.status === "playing" ? "pause" : "play" })} disabled={!pb?.videoId} aria-label={pb?.status === "playing" ? "Pause" : "Play"} title="Play / pause (Space)">
                  <Icon name={pb?.status === "playing" ? "pause" : "play"} size={22} />
                </button>
                <button className={overlayBtn} onClick={() => void goFullscreen()} aria-label="Exit fullscreen" title="Exit fullscreen (F)">
                  <Icon name="fullscreenExit" size={22} />
                </button>
              </div>
            )}
            {!fsOn && (
              // on the right edge of the picture, under YouTube's own icons: faint until the pointer is over the player or a button has focus
              <div className="absolute right-3 top-14 portrait:max-lg:top-2 z-10 flex flex-col gap-1.5 opacity-60 transition-opacity duration-200 focus-within:opacity-100 hover:opacity-100 group-hover/player:opacity-100">
                <button className={overlayBtn} onClick={() => setTheater((v) => !v)} aria-pressed={theater} aria-label="Theater mode" title="Theater mode (T)">
                  <Icon name="theater" size={20} />
                </button>
                <button className={overlayBtn} onClick={() => void goFullscreen()} aria-label="Fullscreen with chat" title="Fullscreen with chat (F)">
                  <Icon name="fullscreen" size={20} />
                </button>
              </div>
            )}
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
          {/* @state UI-10 — on an upright phone the notices (autoplay blocked, live, ad, waiting…) sit over the bottom of the picture instead of
              taking a row each: a banner must never push the message box off a small screen. Elsewhere they stay in the page flow. */}
          <div className="contents portrait:max-lg:absolute portrait:max-lg:inset-x-2 portrait:max-lg:z-[8] portrait:max-lg:flex portrait:max-lg:-translate-y-full portrait:max-lg:flex-col portrait:max-lg:gap-1 portrait:max-lg:pb-2 portrait:max-lg:[&>*]:!mt-0 portrait:max-lg:[&>*]:!p-2 portrait:max-lg:[&>*]:!text-xs portrait:max-lg:[&_button]:!min-h-8 portrait:max-lg:[&_button]:!px-3 portrait:max-lg:[&>*]:!bg-black/85 portrait:max-lg:[&>*]:!text-[#f2efe8]">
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
          </div>

          <div className={`flex items-center justify-between gap-3 ${fsOn ? "hidden" : "mt-3 short:mt-2"}`}>
            <div className="min-w-0 land:hidden">
              <h1 className="truncate text-xl short:text-lg font-semibold tracking-tight">{state.roomName}</h1>
              <p role="status" aria-live="polite" className="mt-1 truncate font-mono text-xs uppercase tracking-wider text-muted">
                <span className={`mr-2 inline-block h-2 w-2 rounded-full align-middle ${dot}`} />
                {chip.label}
                <span aria-hidden="true"> · </span>
                {names.length} watching
              </p>
            </div>
            <div className="relative flex shrink-0 items-center gap-2">
              <button className={pill} disabled={!pb?.videoId} onClick={() => session.resync()} title="Jump back to where everyone is (R)">
                <Icon name="resync" size={18} /> Resync me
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

        {!fsOn && <ChatPanel session={session} />}
        {fsOn && <FullscreenChat session={session} composing={composing} onOpen={() => setComposing(true)} onClose={() => setComposing(false)} />}
      </main>
    </div>
  );
}
