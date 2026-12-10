# Build prompt: private "Watch Together" site on Cloudflare

> Paste this whole file into Claude Code (or save it as `PROMPT.md` in an empty repo and say "Follow PROMPT.md").
> It is written to be executed in phases. Do not skip the "Verify first" steps.

---

## 0. Your role and how to work

You are building a small, private watch-party web app for a handful of friends (today: 2 people). Treat it like a real product: clean architecture, typed protocol, tests for the sync logic, and a polished, mobile-friendly UI.

Working rules:

1. **Read the docs before coding each layer.** Section 9 lists the official references. When a doc contradicts this prompt, the doc wins: tell me what differed and why you followed the doc.
2. **Check current versions.** Before installing, look up the current stable versions of Wrangler, `@cloudflare/vite-plugin`, React, Vite, Tailwind, and the libraries below. Don't rely on remembered versions or APIs.
3. **Work in phases (section 8).** At the end of each phase: run typecheck, lint and tests, then give me a short summary and the exact commands to try it locally. Stop and wait for my go-ahead before the next phase.
4. **Flag uncertainty.** Section 10 lists behaviours nobody has verified yet. Build a quick experiment for each when you reach it, report what you saw, and adapt the design.
5. **Keep it simple.** One Worker, one Durable Object class, one React app. No database other than the Durable Object's SQLite. No accounts system.
6. Use TypeScript `strict` everywhere. Share protocol types between client and server from one `shared/` folder.
7. **States are the spec.** Section 11 enumerates every state and transition. Each one must map to an explicit guard/branch in code and to a test (section 14). Section 12 lists hidden assumptions you must check, and section 13 lists OPEN behaviours. **If you reach an OPEN item, or find any transition that is ambiguous or underspecified, STOP and ask me. Do not invent behaviour.**
8. **No testimony.** Never say a state is "handled", "clean" or "done" unless you have just checked the actual file, type or test output. Quote the file path + line and the test name/result as evidence.

---

## 1. Product goals

- Watch **YouTube videos and YouTube live streams** together, in sync, privately.
- **Chat** beside the video, with emoji, reactions, and **reply-to-message**.
- **Fullscreen with chat** on desktop browsers and **Chrome on Android**. iPhone support is not required.
- Friendly, obvious controls; anyone can recover from desync with one tap.
- Free to host on Cloudflare's Workers Free plan for a few users.

Non-goals (v1): accounts and passwords per user, video/voice calls, non-YouTube sources, iOS-specific workarounds, public room discovery.

---

## 2. How established watch-together tools are built (patterns to copy)

Use these as design references, not as code to copy.

**Syncplay** (desktop sync tool; protocol is documented at https://syncplay.pl/about/protocol/):
- The server holds an authoritative play state: `paused`, `position`, `setBy` (who caused it), `doSeek` (whether this was a seek).
- Every state message carries latency info (`yourLatency`, `senderLatency`), so clients can compensate for network delay.
- It suppresses echo loops with an `ignoringOnTheFly` counter: when a client applies a remote change, it ignores the resulting local player event instead of re-broadcasting it.
- Its client offers **"slow down on desync"** (briefly lower playback rate to let others catch up) and **"rewind on major desync"** (seek when far off). In managed rooms, these corrections only happen relative to the room operator.

**OpenTogetherTube** (open-source web app; https://github.com/dyc3/opentogethertube):
- Mostly TypeScript, Vue frontend, Node server, Docker deploy. Real-time sync, text chat, no sign-up, bookmarkable room URLs.
- **Room permissions**: a room owner can block others from actions such as adding videos.
- **Queue modes**, including an optional **voting** mode where people vote on what plays next.

**Watch2Gether / TogetherTube style rooms** (general pattern):
- Room = shareable link. Join with just a display name.
- Shared queue beside the player; chat in a side panel; "X paused the video" system messages.

**What we change to be friendlier than these:**
- Show *who* did what and *why* the video jumped (system line: "Sam jumped to 12:30").
- A visible **sync status chip** and a one-tap **"Resync me"**.
- A **"Wait for everyone"** option: the room auto-pauses while anyone is buffering or loading.
- **Undo** for accidental seeks ("Sam jumped to 1:02:10 — Undo").
- Fullscreen that keeps chat visible (dock mode), plus an optional chat overlay.

---

## 3. Architecture

```
Browser (React SPA)                Cloudflare
┌────────────────────┐   HTTPS    ┌──────────────────────────────────────┐
│ YouTube IFrame     │ ─────────▶ │ Worker                               │
│ Player API         │            │  - serves static assets (SPA)        │
│ Sync engine        │   WSS      │  - /api/* (Hono): create room,       │
│ Chat UI            │ ─────────▶ │    video metadata                    │
│ PartySocket client │            │  - /ws/:roomId → Durable Object      │
└────────────────────┘            │                                      │
                                  │ RoomDO (one per room, SQLite-backed) │
                                  │  - authoritative playback state      │
                                  │  - queue, members, settings          │
                                  │  - chat history (SQLite table)       │
                                  │  - Hibernation WebSocket API         │
                                  └──────────────────────────────────────┘
```

**Server**
- One Worker using **Workers Static Assets** with `not_found_handling: "single-page-application"` and `run_worker_first` for `/api/*` and `/ws/*` only.
- One Durable Object class `RoomDO`, declared with `new_sqlite_classes` (required on the Free plan).
- Use the **Hibernation WebSocket API**: `this.ctx.acceptWebSocket(ws)` with the `webSocketMessage`, `webSocketClose`, `webSocketError` handler methods. Do **not** use `ws.accept()` + `addEventListener`; that disables hibernation and bills duration for the whole connection.
- Store per-connection info (userId, name) with `serializeAttachment` so it survives hibernation. Rebuild in-memory state from SQLite in the constructor.
- Use `setWebSocketAutoResponse` for app-level ping/pong if you add one, so pings don't wake the object.
- Hono for the small HTTP API. Zod to validate every incoming WebSocket message and API body.

**Client**
- React + TypeScript + Vite (via `@cloudflare/vite-plugin`), Tailwind CSS, Zustand for state.
- `partysocket` for a reconnecting WebSocket with buffering and backoff (or a small hand-written wrapper if you think it's simpler; justify the choice).
- YouTube IFrame Player API loaded once; create the player from a `<div>` with `new YT.Player(...)`, not by wrapping an existing `<iframe>`.
- `emoji-picker-element` for the emoji picker (lazy-loaded).

**Repo layout (suggested)**
```
/shared      protocol.ts (zod schemas + types), sync-math.ts
/worker      index.ts (Hono + routing), room-do.ts, youtube.ts
/src         React app: app/, room/, player/, chat/, queue/, ui/
/tests       unit tests for sync-math, protocol, room reducer
wrangler.jsonc, vite.config.ts, README.md
```

---

## 4. Sync protocol and algorithm

### 4.1 Room state (server-authoritative)
```ts
type Playback = {
  videoId: string | null;
  kind: 'vod' | 'live' | 'live-dvr';
  status: 'playing' | 'paused';
  posAtRef: number;       // seconds (float)
  refServerTime: number;  // ms, server clock when posAtRef was true
  rate: number;           // usually 1
  seq: number;            // increments on every change
  setBy: { userId: string; name: string } | null;
  cause: 'play' | 'pause' | 'seek' | 'load' | 'rate' | 'auto-wait' | 'ended';
};
```
Clients compute the target position locally:
```
expected = status === 'paused'
  ? posAtRef
  : posAtRef + (serverNow() - refServerTime) / 1000 * rate
```
Put this in `shared/sync-math.ts` and unit-test it.

### 4.2 Messages (all validated with Zod, all carry `type`)
Client → server: `hello` (name, clientId), `ping` (t0), `cmd` (play | pause | seek{pos} | rate{r} | load{videoId} | next | undoSeek), `player` (status report: ready | buffering | playing | error{code} | ad-suspected), `chat.send`, `chat.react`, `chat.delete`, `queue.add|remove|move|vote`, `settings.update`, `typing`.
Server → client: `welcome` (snapshot: playback, queue, members, settings, last 100 chat messages), `pong` (t0, serverTime), `playback` (new state + `seq`), `chat.*`, `queue`, `members`, `settings`, `system` (human-readable event line), `error`.

### 4.3 Clock sync
- On connect, do 5 ping/pong rounds; keep the sample with the lowest RTT; offset = `serverTime + rtt/2 - clientNow`.
- Re-check every 30–60 s and after tab becomes visible again.

### 4.4 Applying commands and avoiding echo loops (Syncplay's `ignoringOnTheFly` idea)
- Every local `onStateChange` is compared to what we *expected* the player to do. If we just applied a remote change, ignore the player events it causes (track a pending-expected-state plus a ~800 ms window).
- Only send a `cmd` when the user actually did something (clicked our controls, or YouTube's native control changed state unexpectedly).
- Debounce scrubbing: send one `seek` with the final position.
- Server rejects commands whose permission check fails (section 6) and ignores stale ones by `seq`.

### 4.5 Drift correction (Syncplay's "slow down on desync" / "rewind on major desync")
Every 2 s while playing, compare `player.getCurrentTime()` (float seconds) with `expected`:
- `|drift| < 0.35 s` → do nothing.
- `0.35–2 s` → temporarily change playback rate (e.g. 0.95 / 1.05 if available via `getAvailablePlaybackRates()`), then restore to 1. `setPlaybackRate` is only a suggestion and YouTube's steps may be coarse, so check `onPlaybackRateChange`; if the rate can't be applied, fall back to seeking. Make this a user setting ("Smooth correction" on/off).
- `> 2 s` → `seekTo(expected, true)`.
- Never correct while buffering, while the user is scrubbing, or while an ad is suspected (see 4.7).

### 4.6 "Wait for everyone" (optional room setting, default on)
- When any member reports `buffering` for > 1.5 s, or is still loading a newly loaded video, the server sets `status: 'paused'`, `cause: 'auto-wait'`, and broadcasts a system line ("Waiting for Ali…").
- When everyone reports ready/playing, it resumes from the same position.

### 4.7 Ads
The IFrame API exposes no ad state. Heuristic: if the player reports PLAYING but `getCurrentTime()` doesn't advance (or `getVideoData().video_id` mismatches) for a few seconds right after load, mark `ad-suspected`, show "Ad playing for you — others will wait" and treat it like buffering for "Wait for everyone". Never block, skip, or hide ads.

### 4.8 Live streams
- Detect live via the YouTube Data API `videos?part=liveStreamingDetails,snippet` (server-side in the Worker; API key as a Wrangler secret). Use oEmbed as a key-less fallback for title/thumbnail only.
- `getDuration()` on a live stream is documented to return time since the stream started, but has been reported to return 0 for some events; fall back to `liveStreamingDetails.actualStartTime`.
- **Live mode (default):** no position sync; show a "LIVE" badge, a "Jump to live" button, and a note that viewers may be a few seconds apart.
- **Live-DVR mode:** only enable position sync after the experiment in section 10 proves `seekTo`/pause work on that embed.

### 4.9 Reconnect and lifecycle
- On reconnect, receive a fresh `welcome` snapshot and resync immediately.
- On `visibilitychange` → visible, re-run clock sync and a hard resync.
- Handle YouTube `onError` codes: 2 (bad id), 5 (HTML5 error), 100 (removed/private), 101/150 (embedding disabled), 153 (missing referrer). Show a friendly card and auto-skip to the next queue item after 5 s (with "Stay" button).
- Handle `onAutoplayBlocked`: show a "Tap to start playback" banner outside the player.

---

## 5. UI/UX guide

### 5.1 Principles
- **One-glance state:** what's playing, who's here, are we in sync, who did the last action.
- **Never surprise people:** every jump/pause has a visible cause line in chat and a toast.
- **Recoverable:** Undo seek, Resync me, Rejoin.
- **Thumb-first on Android**, keyboard-first on desktop.
- Dark theme by default, light theme toggle. Respect `prefers-reduced-motion` and `prefers-color-scheme`.

### 5.2 Screens and flows
1. **Home:** "Create room" (optional room name, optional passcode) and "Join with link/code". Remember last display name in `localStorage` (wrapped in try/catch).
2. **Join gate:** display name field + big **Join** button. This click is the user gesture that unlocks audio autoplay. Show who's already in the room.
3. **Room:** player, queue, chat, members, settings.

### 5.3 Layouts
- **Desktop (≥1024 px):** CSS Grid. Left: player (16:9) with our control bar *below* it, queue under that. Right: chat column (~360 px, resizable/collapsible). Top bar: room name, invite (copy link), member avatars, sync chip, settings.
- **Theater mode:** player full width, chat as right rail.
- **Phone portrait:** sticky 16:9 player at top; below it a tab bar: **Chat | Queue | People**. Composer pinned at the bottom.
- **Phone landscape:** player fills height; chat is a slide-in drawer from the right (edge swipe or chat button), with an unread badge.
- Heights: `100dvh` with `100vh` fallback. Pad with `env(safe-area-inset-*)`, `viewport-fit=cover`.
- **On-screen keyboard:** `dvh` does not react to the keyboard. Track `window.visualViewport` (resize + scroll), set a `--keyboard-inset` CSS variable, and use it only on the composer/drawer. While the keyboard is open on a phone, shrink the player to a small strip so chat stays usable. Composer input font-size ≥ 16 px.

### 5.4 Fullscreen (desktop browsers + Chrome on Android)
- Wrap player + chat in one container and call `container.requestFullscreen({ navigationUI: 'hide' })` from our own fullscreen button. Hide YouTube's own fullscreen button with the `fs=0` player parameter (verify the parameter in the current player-parameters doc) so nobody fullscreens the bare iframe and loses chat.
- On Android, after entering fullscreen, try `screen.orientation.lock('landscape')`; ignore failures.
- Listen to `fullscreenchange` to restore layout on Back/Esc.
- **Dock mode (default):** video ~72% width, chat rail beside it; on phones the rail is a drawer. Video is never covered.
- **Overlay mode (opt-in setting, default off):** recent messages fade in bottom-left, composer opens on tap, overlay uses `pointer-events: none` except on its own inputs, and stays clear of YouTube's control bar area. Add a settings note: "Drawing over the YouTube player may go against YouTube's embed rules."

### 5.5 Player and controls
- Keep YouTube's native controls visible (don't hide or replace the standard player; min size 200×200 px).
- Our control bar sits **below** the player (never on top): Play/Pause, −10 s / +10 s, Resync me, rate menu, fullscreen, theater.
- **Sync chip:** green "In sync", amber "Syncing…", grey "Waiting for Ali", red "Disconnected — reconnecting".
- Toasts for remote actions with Undo for seeks (Undo restores the previous position via `undoSeek`, available for 10 s).

### 5.6 Chat
- Messages grouped by sender and minute; relative timestamps with exact time on hover/long-press.
- **Reply:** hover action (desktop) / swipe-right or long-press (touch). Composer shows a quoted bar with ✕. Replies render a compact quote; tap scrolls to and highlights the original; if deleted, show "Original message deleted" (keep a stored snippet).
- **Reactions:** quick row (👍 ❤️ 😂 😮 😢 🔥) + "more" via picker; tap to toggle; show counts and who reacted on hover/long-press.
- **Emoji:** picker button (lazy-loaded `emoji-picker-element`), `:shortcode:` autocomplete on desktop; on phones prefer the OS emoji keyboard and keep the button small.
- Typing indicator, unread divider, "jump to latest" button when scrolled up.
- System lines (muted style): joins/leaves, play/pause/seek with timestamp, video changes.
- Paste a YouTube link → inline card with "Play now" / "Add to queue".
- Timestamps like `12:30` in chat become clickable "seek here" links (permission-checked).
- Render text only (no `innerHTML`); linkify safely; max 1000 chars; per-connection rate limit (e.g. 5 msgs / 3 s).

### 5.7 Queue
- Paste any YouTube URL form (`watch?v=`, `youtu.be/`, `/live/`, `/shorts/`, `/embed/`, with `t=` start time) → parse to `videoId` + optional start.
- Items show thumbnail, title, duration/LIVE badge, who added it.
- Drag to reorder (keyboard-accessible alternative: move up/down buttons), "Play next", remove.
- Queue modes (OpenTogetherTube-style): **Manual** (default) or **Vote** (members upvote; highest plays next).
- Auto-advance on `ENDED` (setting).

### 5.8 Accessibility
- All controls reachable by keyboard; visible focus rings; tooltips with shortcuts.
- Shortcuts (when not typing): `Space`/`K` play-pause, `J`/`L` ±10 s, `F` fullscreen, `T` theater, `R` resync, `/` focus chat, `Esc` close drawers.
- Chat log `role="log"` with `aria-live="polite"`; sync chip changes announced politely.
- Color contrast WCAG AA; don't convey state by color alone.

---

## 6. User control and permissions

Room settings (owner can change; stored in the DO):

| Setting | Options | Default |
|---|---|---|
| Who controls playback | Everyone / Owner + allowed people / Owner only | Everyone |
| Who can add to queue | Everyone / Owner only | Everyone |
| Queue mode | Manual / Vote | Manual |
| Wait for everyone (auto-pause on buffering) | On / Off | On |
| Auto-advance queue | On / Off | On |
| Room passcode | none / passcode | none |
| Chat overlay in fullscreen | On / Off | Off |

Per-user (local) settings: display name and colour, smooth correction on/off, sounds for new messages, compact chat, theme.

Ownership: the room creator gets an owner token (random, stored in `localStorage`, hashed in the DO). Owner can transfer ownership, kick a member, and lock the room. If the owner is gone > 10 minutes, the next longest-present member may claim ownership.

---

## 7. Privacy and security

- Room IDs: 128-bit random, URL-safe. Optional passcode (hashed with a per-room salt in the DO; compare in constant time).
- Check `Origin` on the WebSocket upgrade; reject unknown origins.
- Optional: put the whole site behind **Cloudflare Access** (email allowlist). Document how in the README; don't make it required.
- Validate every message with Zod; cap message sizes; rate-limit per connection; drop and close on repeated abuse.
- Don't log chat contents. Chat history: keep last 500 messages per room; delete rooms idle > 1 day (Durable Object alarm); the owner can also close a room, which erases it at once (ROOM-10).
- Don't set a strict `Referrer-Policy` that strips the referrer for the YouTube embed (YouTube requires client identification via the HTTP Referer; error 153 otherwise). Set the `origin` player parameter to the site origin.

---

## 8. Phases and acceptance criteria

**Phase 1 — Skeleton**
- Vite + React app served by one Worker; `RoomDO` with SQLite and hibernating WebSocket echo; `wrangler dev` works; deploy instructions in README.
- ✅ Two browser tabs connect to the same room and see each other's messages; DO hibernates (confirm via handler pattern).

**Phase 2 — Sync core**
- Protocol + Zod schemas, clock sync, play/pause/seek/load, echo suppression, drift correction, Resync me, sync chip, system lines.
- Unit tests for `sync-math`, reducer, URL parser.
- ✅ Two windows stay within ~0.5 s for 10 minutes; with Chrome DevTools "Slow 3G" throttling on one window, it recovers within 5 s after a seek; no play/pause ping-pong loops.

**Phase 3 — Chat**
- SQLite persistence, history on join, replies, reactions, emoji picker, typing, unread, timestamp links, rate limiting.
- ✅ Reply/quote works across reloads; XSS test strings render as plain text.

**Phase 4 — Queue, live, errors, control**
- URL parsing, metadata (Data API + oEmbed fallback), queue modes, permissions/settings panel, Wait for everyone, ad heuristic, live mode, error cards, autoplay-blocked banner, Undo seek.
- ✅ Embedding-disabled video shows a card and skips; Owner-only mode blocks others' commands with a clear message.

**Phase 5 — Responsive, fullscreen, polish**
- Phone portrait/landscape layouts, keyboard handling, fullscreen dock/overlay, shortcuts, accessibility pass, light/dark theme, reconnect UX.
- ✅ Tested on desktop Chrome/Firefox and Chrome on Android (real device or remote debugging): composer stays above the keyboard; fullscreen keeps chat visible; Back exits fullscreen cleanly.

**Phase 6 — Ship**
- README: local dev, deploy, secrets (`YOUTUBE_API_KEY`), custom domain, optional Cloudflare Access setup, free-tier limits.
- ✅ `wrangler deploy` from a clean clone works.

---

## 9. Documentation references (read these)

Cloudflare
- Durable Objects + WebSockets (Hibernation API): https://developers.cloudflare.com/durable-objects/best-practices/websockets/
- Hibernation WebSocket server example: https://developers.cloudflare.com/durable-objects/examples/websocket-hibernation-server/
- Durable Objects pricing (free plan limits, 20:1 WebSocket message billing): https://developers.cloudflare.com/durable-objects/platform/pricing/
- Durable Objects limits: https://developers.cloudflare.com/durable-objects/platform/limits/
- SQLite storage API: https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/
- Alarms API: https://developers.cloudflare.com/durable-objects/api/alarms/
- Workers Static Assets + SPA routing: https://developers.cloudflare.com/workers/static-assets/
- Cloudflare Vite plugin tutorial (React SPA + API): https://developers.cloudflare.com/workers/vite-plugin/tutorial/
- PartyServer / PartySocket: https://github.com/cloudflare/partykit
- Cloudflare Access (optional): https://developers.cloudflare.com/cloudflare-one/policies/access/

YouTube
- IFrame Player API reference: https://developers.google.com/youtube/iframe_api_reference
- Player parameters (`fs`, `playsinline`, `origin`, `rel`, etc.): https://developers.google.com/youtube/player_parameters
- Required Minimum Functionality (embed size, autoplay, overlays, referrer identity): https://developers.google.com/youtube/terms/required-minimum-functionality
- Developer Policies guide: https://developers.google.com/youtube/terms/developer-policies-guide
- Data API `videos.list` (liveStreamingDetails): https://developers.google.com/youtube/v3/docs/videos/list
- oEmbed endpoint: `https://www.youtube.com/oembed?url=<video-url>&format=json`

Web platform
- Fullscreen API / `requestFullscreen` compatibility: https://developer.mozilla.org/en-US/docs/Web/API/Element/requestFullscreen
- Screen Orientation `lock()`: https://developer.mozilla.org/en-US/docs/Web/API/ScreenOrientation/lock
- Visual Viewport API: https://developer.mozilla.org/en-US/docs/Web/API/Visual_Viewport_API
- Viewport units (`dvh`): https://developer.mozilla.org/en-US/docs/Web/CSS/length#relative_length_units_based_on_viewport
- Page Visibility API: https://developer.mozilla.org/en-US/docs/Web/API/Page_Visibility_API

Prior art
- Syncplay protocol: https://syncplay.pl/about/protocol/
- Syncplay client sync options: https://syncplay.pl/guide/client/
- OpenTogetherTube source: https://github.com/dyc3/opentogethertube
- emoji-picker-element: https://github.com/nolanlawson/emoji-picker-element

---

## 10. Unverified behaviours — build a small experiment for each and report

1. Does `seekTo`/`pauseVideo` work on an **embedded live stream with DVR**? Does `getCurrentTime()` move on a comparable timeline across two clients?
2. When an **ad** plays for one viewer only, what state events fire and does `getCurrentTime()` advance? Tune the ad heuristic from real observations.
3. How noticeable is a **0.95/1.05 playback-rate nudge**, and which rates does `getAvailablePlaybackRates()` actually offer?
4. Does `fs=0` still hide YouTube's fullscreen button? Does typing in an input inside a fullscreen container work on **Chrome Android**?
5. Does `screen.orientation.lock('landscape')` work after `requestFullscreen` on Chrome Android?
6. **Autoplay:** after the Join click, does a remote `playVideo()` start with sound on Chrome desktop and Chrome Android? If not, what does `onAutoplayBlocked` report?
7. **Network switch** (Wi-Fi → mobile data): does PartySocket reconnect and resync within ~5 s?

Report each as: what you tried, what happened, and the design change (if any).

---

## 11. State model (enumerated)

Every row has a stable ID. Use the ID in code comments at the guard (`// @state SYNC-05`) and in the test name (`it('[SYNC-05] …')`). Format: **Trigger → Invariant (must always hold) → Terminal outcome.** Rows marked **OPEN** link to section 13 and must not be implemented until I answer.

### 11.1 Connection (client)
| ID | State | Trigger | Invariant | Terminal outcome |
|---|---|---|---|---|
| CONN-01 | Uninitialized | Page load, no room ID in URL | No socket opened; no player created | Home screen |
| CONN-02 | Invalid room link | Room ID fails format check | No socket opened | "Invalid link" screen with "Create room" |
| CONN-03 | Join gate | Valid room ID, and this browser has not joined this room before (a refresh of a joined room skips the gate and rejoins with the saved name; "Leave" forgets it — decided with the user) | No player playback; socket may be open read-only for member preview | Join click → CONN-04 |
| CONN-04 | Connecting | Join click / reconnect attempt | At most one live socket per tab | Open → CONN-05; fail → CONN-07 |
| CONN-05 | Handshaking | Socket open, `hello` sent | No commands sent before `welcome` | `welcome` → CONN-06; `error` → CONN-09/10/11; timeout 10 s → CONN-07 |
| CONN-06 | Connected | `welcome` received and applied | Local state == snapshot; clock calibration started (SYNC-01) | Any close → CONN-07 |
| CONN-07 | Reconnecting | Unexpected close / network change | Backoff with jitter (cap 30 s); outgoing commands **not** queued for replay (chat sends are, see CHAT-04); UI shows red chip; player keeps running locally | Success → CONN-05 (full resync from new snapshot) |
| CONN-08 | Offline | `navigator.onLine === false` | No reconnect attempts until `online` event | `online` → CONN-04 |
| CONN-09 | Unauthorized | Wrong/missing passcode, or origin rejected | Socket closed by server with typed reason; nothing about the room leaked except "passcode required" | Passcode prompt (retry) or error screen |
| CONN-10 | Kicked | Owner kicks this member | Server closes with reason `kicked`; client must not auto-reconnect | "You were removed" screen |
| CONN-11 | Room gone | Room expired/deleted (ROOM-07) | No auto-reconnect | "Room no longer exists" + "Create new room" |
| CONN-15 | Room closed | Owner closed the room (ROOM-10): close code 4009 | No auto-reconnect; the browser forgets the room (joined name, owner token, passcode) and drops chat, queue, people and the player from memory | "The owner closed this room" + "Create a new room" |
| CONN-12 | Version mismatch | Client protocol version ≠ server | No partial operation | "Update available — reload" |
| CONN-13 | Duplicate tab | Same `clientId` opens a second socket | One presence per `clientId`: the newest socket replaces the older one (same `userId` kept); the old socket is closed with code 4006 `replaced` and must not auto-reconnect (decided, OPEN-07) | Old tab shows "Opened in another tab — Use here" |
| CONN-14 | Half-open socket | No server message for 2× heartbeat interval | Treated as dead | Force close → CONN-07 |

### 11.2 Room (Durable Object)
| ID | State | Trigger | Invariant | Terminal outcome |
|---|---|---|---|---|
| ROOM-01 | Nonexistent | Never created | Connecting to an uncreated ID must not silently create a room (rooms are only created via `POST /api/rooms`) | CONN-11 |
| ROOM-02 | Created, empty | `POST /api/rooms` | Settings, owner token hash, and empty playback persisted to SQLite before 201 is returned | First join → ROOM-03 |
| ROOM-03 | Active | ≥1 member connected | All state mutations write SQLite before broadcast | Last member leaves → ROOM-04 |
| ROOM-04 | Idle (no members) | Last socket closes | After an 8 s grace window (so a page refresh does not pause a solo room), playback is forced to `paused` at the computed position (so a later joiner doesn't "resume" into a far future position); expiry alarm scheduled | Join → ROOM-03; alarm → ROOM-07 |
| ROOM-05 | Woken from hibernation / evicted & restarted | Message after hibernation or eviction | In-memory state is rebuilt from SQLite + `getWebSockets()` + socket attachments in the constructor; no state lives only in memory | Continues as ROOM-03 |
| ROOM-06 | Locked | Owner locks room | New joins rejected (CONN-09 with reason `locked`); existing members unaffected | Unlock → ROOM-03 |
| ROOM-07 | Expired | Idle > 1 day (alarm; decided, was 30 days) | All storage deleted (`deleteAll`), all alarms cleared | ROOM-01 |
| ROOM-08 | Storage failure | SQLite write throws | Mutation is **not** broadcast; sender gets `error` with a retryable code | State unchanged |
| ROOM-09 | Platform quota exceeded | Free-tier daily limit hit (operations fail until 00:00 UTC) | Client shows "Service limit reached, resets at 05:00 PKT" instead of a reconnect loop | Recovers after reset |
| ROOM-10 | Closed by owner | Owner confirms "Close room" (decided) | Owner only (anyone else: `forbidden`). All storage (chat, queue, playback, settings, members, deadlines) and the alarm are deleted at once; every connected socket is closed with 4009 `closed`; nothing is written afterwards, no "left" line, no new expiry deadline | ROOM-01 (the link answers "Room no longer exists"; clients → CONN-15) |

### 11.3 Member / presence
| ID | State | Trigger | Invariant | Terminal outcome |
|---|---|---|---|---|
| MEM-01 | Joined | `hello` accepted | Member appears once in list; system line broadcast | — |
| MEM-02 | Left | Socket close | Removed from the member list at once; the "left" system line waits 8 s and is skipped if the same person is back (refresh); if they were blocking "Wait for everyone", the wait is re-evaluated (SYNC-10) | — |
| MEM-03 | Renamed | `rename` msg | Name validated (1–32 chars, trimmed); old messages keep the name they were sent with | — |
| MEM-04 | Duplicate display name | Two members pick the same name | Both allowed; disambiguated by colour + short suffix in UI | — |
| MEM-05 | Tab hidden / backgrounded | `visibilitychange` | Hidden members **do not** block Wait-for-everyone; only buffering/loading/ad-suspected do (decided, OPEN-03). On becoming visible: recalibrate + hard resync | — |

### 11.4 Player (client, YouTube IFrame)
| ID | State | Trigger | Invariant | Terminal outcome |
|---|---|---|---|---|
| PLY-01 | API not loaded | Before `onYouTubeIframeAPIReady` | No player calls made; queued intents applied once ready | Ready → PLY-03 |
| PLY-02 | API failed to load | Script blocked (ad-blocker/network), 15 s timeout | Chat and queue still work | Banner "YouTube player blocked — disable blocker for this site / Retry" |
| PLY-03 | Ready, no video | Room has no `videoId` | Empty-state card: "Paste a YouTube link to start" | Load → PLY-04 |
| PLY-04 | Loading/cued | `load` applied | Drift correction disabled; member reports `loading` | → PLY-05/06/07/10 |
| PLY-05 | Buffering | YT state 3 | No drift correction; report `buffering` after 1.5 s debounce | → PLY-06/07 |
| PLY-06 | Playing | YT state 1 | Drift loop active (SYNC-04..07) unless SYNC-08/09 | — |
| PLY-07 | Paused | YT state 2 | If room is `playing` and pause wasn't a user action → treat as SYNC-12 | — |
| PLY-08 | Ended | YT state 0 | Report `ended` once per `seq` | Server → PB-06 |
| PLY-09 | Error | `onError` 2/5/100/101/150/153 | Error card with reason; report `error{code}` once | Server → QUEUE-09 |
| PLY-10 | Autoplay blocked | `onAutoplayBlocked` | Banner outside player "Tap to start"; tap → `playVideo()` then hard resync | → PLY-06 |
| PLY-11 | Ad suspected | Heuristic (section 4.7) | Never blocked/skipped; reported as `ad-suspected` | Ad ends → resync |
| PLY-12 | Rate not applied | `setPlaybackRate` didn't fire `onPlaybackRateChange` within 1 s | Fallback to seek correction | — |

### 11.5 Sync engine (client)
| ID | State | Trigger | Invariant | Terminal outcome |
|---|---|---|---|---|
| SYNC-01 | Calibrating clock | CONN-06, tab visible again, every 30–60 s | Until ≥1 sample, use offset 0 and show "Syncing…" | Offset set → SYNC-02 |
| SYNC-02 | In sync | \|drift\| < 0.35 s | No corrective action | — |
| SYNC-03 | Clock jump | Client wall clock jumps (sleep/resume, manual change) detected via `performance.now()` vs `Date.now()` divergence | Use monotonic `performance.now()` for elapsed time; recalibrate | → SYNC-01 |
| SYNC-04 | Small drift | 0.35–2 s while playing | Temporary rate nudge if allowed (user setting + PLY-12 check), restored to room rate after | → SYNC-02 or SYNC-05 |
| SYNC-05 | Large drift | > 2 s while playing, or any drift while paused > 0.35 s | `seekTo(expected, true)` | → SYNC-02 |
| SYNC-06 | Echo suppression window | We just applied a remote change | Player events that match the pending expected state within 800 ms are ignored, never re-broadcast | Window closes |
| SYNC-07 | Unexpected local event | Player event not matching expected state, outside SYNC-06 | Treated as user action → permission check (PERM) → `cmd` | — |
| SYNC-08 | User scrubbing | Rapid seek events | Debounced; only final position sent; no correction during scrub | — |
| SYNC-09 | Correction suspended | Buffering, loading, ad, scrubbing, tab hidden | No seeks or rate changes issued | Resume → immediate check |
| SYNC-10 | Waiting for others | Server `auto-wait` pause | Toast "Waiting for X"; anyone with playback permission sees **Play anyway**, which sends `cmd play` with `force: true` (decided, OPEN-03) | Server resumes or force-play |
| SYNC-11 | Stale state | Received `playback.seq` ≤ last applied | Ignored | — |
| SYNC-12 | Local pause not by user | Player paused itself (e.g. OS audio focus, headphones unplugged, tab hidden) while room playing | Resync **that member only** (re-apply room state); never pause the room. A pause counts as a user action (SYNC-07) only if our controls, a shortcut or iframe focus were used within the last 5 s while the tab is visible (decided, OPEN-04) | — |

### 11.6 Playback (server-authoritative transitions)
| ID | Transition | Trigger | Invariant | Terminal outcome |
|---|---|---|---|---|
| PB-01 | paused → playing | `cmd play` (permitted) | `posAtRef` = current computed pos; `refServerTime` = now; `seq++`; `setBy` set | Broadcast + system line |
| PB-02 | playing → paused | `cmd pause` | `posAtRef` = computed pos at server receipt time | Broadcast |
| PB-03 | seek | `cmd seek{pos}` | `0 ≤ pos ≤ duration` (VOD); previous pos saved for Undo; status unchanged | Broadcast |
| PB-04 | load | `cmd load{videoId}` / queue advance | Status `paused` until all ready if Wait-for-everyone, else `playing` from start pos | Broadcast |
| PB-05 | rate | `cmd rate{r}` (permitted) | Rate is **room-wide** (decided, OPEN-06): `posAtRef` rebased at now, `rate` updated, `seq++`; drift nudges always return to the room rate | Broadcast |
| PB-06 | ended | First `ended` report for current `seq`, or computed pos ≥ duration | Idempotent: duplicate `ended` reports ignored | Auto-advance on → PB-04; off or queue empty → stay on the ended video, paused at its end, with a "Paste a link to keep watching" prompt; nothing auto-restarts (decided, OPEN-05) |
| PB-07 | auto-wait pause | Any member `buffering`/`loading`/`ad-suspected` > 1.5 s and setting on | `cause: 'auto-wait'`; who is being waited for is broadcast | All ready → PB-08 |
| PB-08 | auto-wait resume | All non-excluded members ready, or a permitted `cmd play{force:true}` | Resumes only if the pause was `auto-wait` (never overrides a manual pause); force-play logs "X skipped the wait" | Broadcast |
| PB-09 | undo seek | `cmd undoSeek` within 10 s | Only valid if no other playback change happened since that seek; otherwise rejected with reason | Broadcast or error |
| PB-10 | Concurrent conflicting commands | Two members act within the same ~300 ms | **Last arrival wins** (decided, OPEN-01): the Durable Object applies both in arrival order; each gets its own `seq`; clients converge on the highest `seq` | Broadcast both; final state = later command |
| PB-11 | Command during load | `cmd` arrives while PB-04 waiting | Last arrival wins (OPEN-01): a `play` ends the load-wait like force-play; `pause`/`seek` update the target the room will start from | Broadcast |
| PB-12 | Denied command | Permission check fails | State unchanged; only the sender gets `error{forbidden}`; sender's player is resynced | — |

### 11.7 Live streams
| ID | State | Trigger | Invariant | Terminal outcome |
|---|---|---|---|---|
| LIVE-01 | Detection pending | Video added | Treated as VOD for queueing; no live UI yet | → LIVE-02..05 |
| LIVE-02 | Detection failed | No API key / quota / network | Fall back to VOD behaviour; flag "couldn't check if live" | — |
| LIVE-03 | Live (no DVR) | `liveBroadcastContent == live` | No position sync; play/pause only local; "Jump to live" | Stream ends → LIVE-06 |
| LIVE-04 | Live-DVR | Experiment 10.1 passes | Position sync on with live timeline | — |
| LIVE-05 | Upcoming / premiere not started | `liveBroadcastContent == upcoming` | Shows scheduled start; no sync | Starts → LIVE-03 |
| LIVE-06 | Live ended → VOD | Player reports ended / API status change | Re-detect; switch to VOD sync | — |
| LIVE-07 | `getDuration()` returns 0 | Known flakiness | Use `actualStartTime` fallback | — |

### 11.8 Queue
| ID | State | Trigger | Invariant | Terminal outcome |
|---|---|---|---|---|
| QUEUE-01 | Empty | No items | Empty-state with paste box | — |
| QUEUE-02 | Invalid URL | Unparseable input | Inline error, nothing added | — |
| QUEUE-03 | Duplicate add | Same `videoId` already queued | Allowed: every add is its own item (own id); the adder sees a toast "Already in the queue — added again" (decided, OPEN-08) | — |
| QUEUE-04 | Metadata loading | Item added | Item shown with skeleton; playable before metadata arrives | → QUEUE-05/06 |
| QUEUE-05 | Metadata ok | API/oEmbed success | Title/thumbnail/duration/live flag stored | — |
| QUEUE-06 | Metadata failed | Both sources fail | Item kept with videoId as title | — |
| QUEUE-07 | Concurrent reorder | Two moves at once | Server applies in arrival order using item IDs (not indexes); clients replace whole list from broadcast | — |
| QUEUE-08 | Remove currently playing | Remove on active item | The item leaves the list but the current video keeps playing to its end (now-playing is separate from upcoming, as in Spotify); then the room advances as normal (decided, OPEN-05) | — |
| QUEUE-09 | Unplayable item | PLY-09 for current item | Marked unplayable; auto-skip after 5 s unless someone presses "Stay" | → PB-04 next |
| QUEUE-10 | Vote tie | Vote mode, equal votes | Earliest-added wins (deterministic) | — |
| QUEUE-11 | Queue limit | > 200 items | Rejected with message | — |

### 11.9 Chat
| ID | State | Trigger | Invariant | Terminal outcome |
|---|---|---|---|---|
| CHAT-01 | History loading | CONN-06 | Skeleton; composer enabled | Snapshot applied |
| CHAT-02 | Empty | No messages | Friendly empty state | — |
| CHAT-03 | Sending (pending) | User sends | Optimistic message with client-generated ID, greyed | Ack → CHAT-05; error → CHAT-06 |
| CHAT-04 | Sent while disconnected | Send during CONN-07 | Stays pending; resent once on reconnect with same client ID; server dedupes by ID | → CHAT-05/06 |
| CHAT-05 | Delivered | Server ack/broadcast with same ID | Pending copy replaced, not duplicated | — |
| CHAT-06 | Failed | Rate-limited, too long, validation, storage failure | Red marker + Retry/Delete; reason shown | — |
| CHAT-07 | Reply target deleted | Original deleted | Reply shows stored snippet + "Original deleted" | — |
| CHAT-08 | Reply target not loaded | Target older than loaded history | Tap shows snippet; "Load older" fetches page | — |
| CHAT-09 | Reaction race | Two toggles at once | Server owns the set per (message, emoji, user); toggles idempotent | — |
| CHAT-10 | Delete | Author deletes own message, or owner deletes any (decided, OPEN-02) | **No editing.** Soft delete: text cleared, row kept as "message deleted" so replies keep working (CHAT-07); reactions removed; non-author non-owner delete → `error{forbidden}` | Broadcast `chat.deleted` |
| CHAT-11 | Typing indicator | Keystrokes | Throttled to 1 msg / 3 s; expires after 5 s without refresh; never persisted | — |
| CHAT-12 | History trimmed | > 500 messages | Oldest deleted; replies to trimmed messages behave as CHAT-07 | — |
| CHAT-13 | Malicious content | Any text | Rendered as text only; links get `rel="noopener noreferrer"` | — |

### 11.10 Permissions & ownership
| ID | State | Trigger | Invariant | Terminal outcome |
|---|---|---|---|---|
| PERM-01 | Allowed | Check passes | — | Command applied |
| PERM-02 | Denied | Check fails | PB-12 | — |
| PERM-03 | Permission revoked mid-flight | Settings change arrives before a member's command | Server checks at processing time (Durable Object processes messages one at a time) | Denied |
| PERM-04 | Owner transfer | Owner action | Exactly one owner at all times | — |
| PERM-05 | Owner absent | Owner disconnected | The owner stays the owner while absent (exactly one owner, PERM-04). After 10 min absent the longest-present member sees "Claim ownership"; no silent auto-transfer. If the owner returns before anyone claims, nothing changes (decided, OPEN-09) | — |
| PERM-06 | Owner token lost | Owner cleared storage / new device | Can't recover ownership except via PERM-05 rule | — |
| PERM-07 | Passcode changed | Owner action | Members connected at the moment of the change stay connected, and their `clientId`s are grandfathered so a dropped connection can rejoin; everyone else needs the new passcode. Removing someone is the separate Kick action (decided, OPEN-10) | — |

### 11.11 UI / viewport
| ID | State | Trigger | Invariant | Terminal outcome |
|---|---|---|---|---|
| UI-01 | Layout breakpoint change | Resize/rotate | Player iframe is never destroyed/recreated by a layout change (move with CSS, not remount) | — |
| UI-02 | Keyboard open | `visualViewport` shrinks | Composer stays visible; player shrinks to strip on phones | Close → restore |
| UI-03 | Fullscreen entered | Our button | Container (player + chat) is the fullscreen element | — |
| UI-04 | Fullscreen denied/unsupported | Promise rejects / `fullscreenEnabled` false | Fall back to theater mode with toast | — |
| UI-05 | Fullscreen exited externally | Back/Esc | Layout restored from `fullscreenchange` | — |
| UI-06 | Orientation lock failed | `lock()` rejects | Ignored silently | — |
| UI-07 | Overlay mode on | Setting | Overlay never intercepts taps outside its own inputs | — |
| UI-08 | `localStorage` unavailable | Throws (private mode/blocked) | App works; settings are session-only | — |
| UI-09 | Fullscreen chat, keyboard open on Android | Soft keyboard opens while the floating chat is up (Chrome Android resizes the whole page: `innerHeight` and `visualViewport.height` shrink together) | The whole composer stays on screen, just above the keyboard; the lift cannot be derived from layout height minus visual height | Close → chat returns to its place |
| UI-10 | Upright small phone, no keyboard | 360×600 and 412×800 visible area | The page fits without scrolling: composer and player fully visible; the message list stays readable (≥120 px / ≥200 px) | — |
| UI-11 | Keyboard open, upright phone | Soft keyboard in the room | The video is hidden from view and the chat takes the screen (decided, like w2g); the player is never removed: it stays mounted at the embed minimum size (≥200×112), still rendering, so playback and sound carry on; the message list stays ≥280 px | Close → restore |
| UI-12 | Swipe inside a scrolling list | Touch scroll to the end of a list | Pull-to-refresh and scroll chaining are stopped on the page and on the chat, queue and people lists (`overscroll-behavior`) | — |
| UI-13 | Touch starts on the hold-for-2x area | Vertical swipe | The area lets the page scroll (`touch-action` keeps `pan-y`) | — |
| UI-14 | Quick tap on the hold-for-2x area | Tap shorter than 450 ms | Plays or pauses the room (decided: a phone cannot hand a tap to YouTube's frame); not in fullscreen (UI-19) | — |
| UI-15 | Small phone held sideways | 640×330, no keyboard | Header is one row (≤56 px); player ≥200 px high; message list ≥90 px; an empty composer is one line (≤44 px) | — |
| UI-16 | Send with the keyboard open | Tap Send (phone) | The tap sends on the first press: the button does not take focus from the message box, so the keyboard stays open and the page does not move before the tap lands | — |
| UI-17 | Link box with the keyboard open | Tap the link box (phone) | The header is not hidden and the box keeps focus: the chat-only layout applies only while the chat box is the focused field | — |
| UI-18 | Fullscreen fills the screen | Fullscreen with chat, any phone size, with or without the keyboard | The video spans the full screen width; the compact-layout size limits (short screens, small landscape) never apply in fullscreen | — |
| UI-19 | Fullscreen tap | Tap on the picture in fullscreen | Nothing is sent: a tap on the picture does not pause (decided); only the middle of the picture (YouTube's big play/pause button) is covered, so its seek bar, title row and tap-to-show-controls keep working; hold on the right still gives 2x; play/pause is a button in the right-hand column | — |
| UI-20 | Reactions in fullscreen | Tap a floating chat line | A reaction bar opens under it (👍 ❤️ 😂 😮 😢 🔥, more, Reply; every button ≥40 px, never raises the keyboard) and the line stays until ~4 s after the last tap, a tap elsewhere or Esc; reaction chips show under the line and a tap toggles yours; a new reaction on a line that already faded brings it back for a moment | — |

---

## 12. Hidden assumptions to verify (before relying on them)

Check each against official docs or a quick experiment and record the result in `docs/assumptions.md`.

1. **Durable Object message ordering:** messages to one Durable Object are processed one at a time, and messages on one WebSocket arrive in order. PB-10, PERM-03 and QUEUE-07 depend on this.
2. **Hibernation drops memory:** after hibernation, constructor re-runs; class fields and `setTimeout` timers are gone. Anything time-based (Wait-for-everyone debounce, owner-absent timer, undo window, room expiry) must use **storage + the Alarms API**, not `setTimeout`. Check whether a pending `setTimeout` prevents hibernation.
3. **One alarm per Durable Object:** the Alarms API allows a single scheduled alarm per object. Multiplex all deadlines (store them in SQLite, schedule the earliest).
4. **Socket attachments survive hibernation** (`serializeAttachment`) and have a size limit — check it.
5. **Server time** (`Date.now()` in the Durable Object) is usable as the reference clock; confirm its behaviour inside handlers (some Workers time APIs only advance on I/O).
6. **`getCurrentTime()` returns float seconds** and is cheap enough to poll every 2 s.
7. **YouTube embeds need the Referer header** (error 153 otherwise); our `Referrer-Policy` must allow it.
8. **Free-tier behaviour:** exceeding a daily limit makes operations fail until 00:00 UTC (05:00 PKT). Confirm the error shape so ROOM-09 can be detected.
9. **Data API key quota** — `videos.list` cost and daily quota; cache metadata per videoId in the room.
10. **`partysocket` reconnect semantics** — does it buffer and replay outgoing messages by default? Playback commands must not be replayed after reconnect (CONN-07); chat sends must be (CHAT-04).
11. **Browser timers throttle in background tabs** — the 2 s drift loop and heartbeat will slow down when hidden; MEM-05 / SYNC-09 must account for it.
12. **Side effects of `loadVideoById` / `cueVideoById`:** resets playback rate to 1 (documented) and fires state events that must go through SYNC-06.

---

## 13. OPEN behaviours — ask me before implementing

| ID | Question |
|---|---|
| ~~OPEN-01~~ | **Decided:** last arrival wins (PB-10, PB-11). |
| ~~OPEN-02~~ | **Decided:** delete own; owner can delete any; no editing (CHAT-10). |
| ~~OPEN-03~~ | **Decided:** hidden tabs don't block; permitted members can force-play (MEM-05, SYNC-10, PB-08). |
| ~~OPEN-04~~ | **Decided:** resync that member only; user-interaction pauses still broadcast (SYNC-12). |
| ~~OPEN-05~~ | **Decided:** queue exhausted => stay on the ended video (paused at end, prompt to add more); removing the playing item => it keeps playing to its end, then the room advances (PB-06, QUEUE-08). |
| ~~OPEN-06~~ | **Decided:** room-wide (PB-05). |
| ~~OPEN-07~~ | **Decided:** one presence per `clientId` (per browser profile); newest tab wins, older tab is told "Use here" (CONN-13). Different devices = different members. |
| ~~OPEN-08~~ | **Decided:** duplicates allowed, with a toast to the adder (QUEUE-03). |
| ~~OPEN-09~~ | **Decided:** no auto-transfer; after 10 min a "Claim ownership" button appears for the longest-present member (PERM-05). |
| ~~OPEN-10~~ | **Decided:** current members stay (and may rejoin after a drop); new joiners need the new passcode (PERM-07). |

---

## 14. Verification rules (no testimony)

1. Create `docs/state-matrix.md` listing every ID from section 11 with three columns: **guard location** (file:line), **test name**, **last result**.
2. Every guard is tagged in code: `// @state PB-09`. Every test name starts with the ID: `[PB-09] rejects undo after another change`.
3. Add `scripts/check-states.ts` (run in CI and `npm test`) that parses section 11's IDs from this file and **fails** if any non-OPEN ID lacks both an `@state` tag in `src/`, `worker/` or `shared/` and a test whose name contains the ID.
4. Server-side transitions (ROOM, PB, PERM, QUEUE, CHAT) are tested against the real Durable Object using Cloudflare's Workers Vitest integration (`@cloudflare/vitest-pool-workers`, check current docs), including a hibernation/restart test for ROOM-05.
5. Client sync logic (SYNC, PLY) is tested with a fake player object implementing the subset of the IFrame API we use, driven by a fake clock.
6. UI states (UI, CONN screens, CHAT pending/failed) get Playwright tests at phone (412×915, Chrome Android emulation) and desktop sizes.
7. At the end of each phase, paste the output of `check-states` and the test summary. A phase is not complete while any of its IDs is unmatched or failing.
