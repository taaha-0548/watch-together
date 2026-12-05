# Hidden assumptions (instructions.md §12)

Status: `verified` (doc quote or experiment), `pending` (will be verified in the phase noted).

| # | Assumption | Status | Evidence |
|---|---|---|---|
| 4 | `serializeAttachment` survives hibernation; size limit | verified (doc) | Durable Objects WebSockets doc: "Serialized attachments persist through hibernation as long as the WebSocket remains healthy … Maximum serialized size is 16,384 bytes". Our attachment is ~100 bytes. |
| 2 | Hibernation drops memory; constructor re-runs | verified (doc) | Same doc: "In-memory state is reset … its `constructor` runs". `RoomDO` keeps no state in fields (worker/room-do.ts). Timer-based features (Phase 2+) must use the Alarms API. |
| 1 | DO message ordering | observed (test), doc quote still pending | tests/worker/sync.test.ts [PB-10]: two members' commands are applied in one order and every client sees the same seq order. Needed by PB-10 / PERM-03 / QUEUE-07. |
| 3 | One alarm per DO | design adopted, doc quote still pending | All deadlines are rows in a `deadlines` table and one alarm is set to the earliest (worker/room-do.ts `scheduleAlarm`); exercised by the [ROOM-07] tests. |
| 5 | `Date.now()` in DO as reference clock | pending (Phase 2) | |
| 6 | `getCurrentTime()` float seconds | pending (Phase 2) | |
| 7 | Referer / `Referrer-Policy` for embeds | pending (Phase 2). `index.html` already sets `strict-origin-when-cross-origin` (not strict-no-referrer). | |
| 8 | Free-tier quota error shape | pending (Phase 4) | ROOM-09 |
| 9 | Data API quota | pending (Phase 4) | |
| 10 | `partysocket` replay semantics | decision made: hand-written wrapper (src/room/socket.ts) so playback commands are never replayed (CONN-07). Re-verify when reconnect lands in Phase 2. | |
| 11 | Background tab timer throttling | handled by design | Corrections are suspended while hidden (SYNC-09) and a hard resync runs on visibilitychange; real-browser behaviour to be observed in the manual test. |
| 12 | `loadVideoById` side effects | pending (Phase 2) | |

| 13 | After `deleteAll()` the same instance can outlive the wipe | found by test | The [ROOM-07] test hit `no such table: meta` on the live instance; fixed by re-creating the empty schema after the wipe (worker/room-do.ts `ensureSchema`). |
