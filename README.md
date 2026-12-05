# Watch Together

A private watch-party app: everyone watches the same YouTube video in sync, with chat, a queue, and a few
room controls. One Cloudflare Worker, one SQLite-backed Durable Object (`RoomDO`) and a React single-page app.
Built for a handful of friends on Cloudflare's **free** plan. The full spec is [`instructions.md`](./instructions.md).

## What it does

- **Rooms:** create a room, share the link, join with a name. No accounts. Optional passcode, lock, and removing people.
- **Sync:** the server decides what time it is in the video; everyone's player follows it (play, pause, seek, speed, "Resync me").
- **Chat:** messages, replies, reactions, emoji, typing indicator.
- **Queue:** add links, reorder, play now, auto-advance, optional voting. Settings decide who may control playback.
- **Wait for everyone:** the room pauses while someone is loading or buffering.
- **Live streams** (with the optional API key), error cards for videos that can't play, an autoplay-blocked banner, undo seek.
- **Layouts:** desktop, phone portrait and landscape, theater, fullscreen with chat. Light and dark follow the system.

## Local development

```bash
npm install
npm run dev          # Vite + the Workers runtime (Cloudflare Vite plugin) on http://localhost:5173
```

Open the URL, click **Create room**, then open the `/r/<id>` link in a second browser window. Use a different
browser or a private window: tabs of the same browser share one presence, by design. Join with a name in each,
paste a YouTube link and click **Play**.

## Checks

```bash
npm run typecheck    # tsc -b (app, node, worker projects)
npm run lint
npm test             # vitest (unit + real Durable Object via @cloudflare/vitest-plugin) + check-states
npm run check-states # every enforced state ID has an @state guard and a passing [ID] test
```

`scripts/phases.json` says which state IDs `check-states` enforces. `docs/state-matrix.md` is generated once, at the end:
`npx tsx scripts/check-states.ts --write-matrix`.

## Deploy

You need a Cloudflare account (the free plan is enough) and a current Node LTS.

```bash
npm ci
npx wrangler login                 # opens a browser; log in to your Cloudflare account
npm run deploy                     # builds, then `wrangler deploy`
```

The first deploy creates the Worker `watcher` (the `name` in `wrangler.jsonc`) and its Durable Object, and prints a `https://watcher.<your-subdomain>.workers.dev` address.
Open it, create a room, and share the link.

- The Durable Object is declared with `new_sqlite_classes` (required on the free plan), so no migration step is needed.
- Only `/api/*` and `/ws/*` run the Worker first. Everything else is static files with single-page-app fallback.
- To check what would be uploaded without publishing anything: `npx wrangler deploy --dry-run`.
- Change the name in `wrangler.jsonc` if you want a different `workers.dev` address. Rerun `npx wrangler types` after editing that file.

### Secrets (optional): `YOUTUBE_API_KEY`

Live-stream detection uses the YouTube Data API. Without a key everything else works: every video is treated as a
normal one and a small note says it could not check. To turn detection on, create an API key restricted to the
**YouTube Data API v3** in Google Cloud, then:

```bash
npx wrangler secret put YOUTUBE_API_KEY
```

For local development put `YOUTUBE_API_KEY=...` in a `.dev.vars` file (git-ignored). Live-DVR position sync stays off until the
spec's section 10.1 experiment has been run on a real DVR stream.

### Custom domain (optional)

Your domain must be on Cloudflare (nameservers pointed at it). In the dashboard open **Workers & Pages → watcher →
Settings → Domains & Routes → Add → Custom domain** and enter a name such as `watch.example.com`. Cloudflare creates the
DNS record and certificate. After that, turn on HSTS under **SSL/TLS → Edge Certificates** if you want it.

### Cloudflare Access (optional): only your friends can open the site

Access puts a login in front of the whole site, with an email allowlist. It is not required; the app has its own optional room passcode.

1. In the Cloudflare dashboard open **Zero Trust** and pick a team name if asked (check Cloudflare's Zero Trust pricing for the free-plan user limit).
2. **Access → Applications → Add an application → Self-hosted.** Enter your custom domain (or the `workers.dev` address).
3. Add a policy: **Action: Allow**, rule **Emails** with your friends' addresses (or **Emails ending in** a domain).
4. Save. Visitors now sign in with a one-time code sent to their email before the page loads.

Test it with a private window afterwards: the room link should ask for an email, and a room should still connect and play once you are through.

## Free-plan limits

From Cloudflare's [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) page (checked December 2026). On the free
plan, **if you exceed any one daily limit, further operations of that type fail, and the limits reset at 00:00 UTC.**

| Per day | Limit |
| --- | --- |
| Durable Object requests | 100,000. Counts connections, RPC calls, alarms and incoming WebSocket messages (billed 20 messages = 1 request) |
| Durable Object duration | 13,000 GB-s (idle, hibernated rooms are not billed) |
| SQLite rows read | 5 million |
| SQLite rows written | 100,000 (deletes and each alarm count too) |
| Stored data | 5 GB total |

Workers requests have their own daily limit; see the [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) page.

A group of friends in a few rooms is far below these. When a limit is hit anyway, the app shows "Service limit reached" with the time it
resets instead of reconnecting in a loop. **Known gap:** Cloudflare's pages don't state the exact error text for an exhausted limit, so the
app recognises it by wording ("exceeded … limit/quota"). If a real outage ever shows the generic reconnect banner instead, that wording needs
updating in `shared/quota.ts`.

## Security headers

`public/_headers` is served with the static app shell. Enforced from day one: `frame-ancestors 'none'` (no one can embed the room),
`base-uri`, `object-src`, `form-action`, `X-Content-Type-Options`, `X-Frame-Options` and `Referrer-Policy: strict-origin-when-cross-origin`
(YouTube needs a referrer).

The full Content-Security-Policy ships as **Report-Only**. After the first deploy, open the site with the browser console visible, play a video,
open the emoji picker and send a chat message. If nothing is reported, rename `Content-Security-Policy-Report-Only` to
`Content-Security-Policy` (merge it into the enforced line). Known third parties it allows: YouTube (player script and frames) and
`cdn.jsdelivr.net` (the emoji picker's dataset). HSTS is a Cloudflare dashboard setting, not a header in this file.

## Design notes / deviations from the brief

- **Vitest integration:** the brief names `@cloudflare/vitest-pool-workers`; that package is
  deprecated and renamed `@cloudflare/vitest-plugin` (current docs), which is what we use.
- **Runtime types:** generated with `wrangler types` (`worker-configuration.d.ts`) as Cloudflare
  now recommends, instead of `@cloudflare/workers-types`.
- **Join gate (CONN-03):** member preview is `GET /api/rooms/:id/preview` over HTTP instead of a
  pre-join socket, so no socket exists before Join and nothing leaks past a passcode.
- **WebSocket client:** hand-written wrapper (`src/room/socket.ts`) rather than `partysocket`,
  because partysocket replays buffered messages across reconnects, which CONN-07 forbids for
  playback commands.
