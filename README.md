# Watch Together

Private watch-party app: YouTube in sync, chat, queue. One Cloudflare Worker + one SQLite-backed
Durable Object (`RoomDO`) + a React SPA. Spec: [`instructions.md`](./instructions.md).

**Status: Phase 1 (skeleton).** Rooms can be created, joined by link, and members can exchange
plain text through the hibernating Durable Object. Sync, chat, queue etc. come in later phases.

## Local development

```bash
npm install
npm run dev          # Vite + Workers runtime (Cloudflare Vite plugin) on http://localhost:5173
```

Open the URL, click **Create room**, copy the `/r/<id>` link into a second tab/window, enter a
name in each and click **Join**. Messages typed in one tab appear in the other.

## Checks

```bash
npm run typecheck    # tsc -b (app, node, worker projects)
npm run lint
npm test             # vitest (unit + real Durable Object via @cloudflare/vitest-plugin) + check-states
npm run check-states # verifies every enforced state ID has an @state guard + a passing [ID] test
```

`scripts/phases.json` scopes which state IDs `check-states` enforces (phases ≤ `current`).
`docs/state-matrix.md` is generated once at the end of the project: `npx tsx scripts/check-states.ts --write-matrix`.

## Deploy

```bash
npx wrangler login
npm run deploy       # builds, then wrangler deploy
```

The Durable Object is declared with `new_sqlite_classes` (required on the Workers Free plan).
Only `/api/*` and `/ws/*` run the Worker first; everything else is served as static assets with
single-page-app fallback. Rerun `npx wrangler types` after changing `wrangler.jsonc`.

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
