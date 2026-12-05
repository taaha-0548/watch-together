# Hidden assumptions (instructions.md §12)

Status: `verified` (doc quote or experiment), `pending` (will be verified in the phase noted).

| # | Assumption | Status | Evidence |
|---|---|---|---|
| 4 | `serializeAttachment` survives hibernation; size limit | verified (doc) | Durable Objects WebSockets doc: "Serialized attachments persist through hibernation as long as the WebSocket remains healthy … Maximum serialized size is 16,384 bytes". Our attachment is ~100 bytes. |
| 2 | Hibernation drops memory; constructor re-runs | verified (doc) | Same doc: "In-memory state is reset … its `constructor` runs". `RoomDO` keeps no state in fields (worker/room-do.ts). Timer-based features (Phase 2+) must use the Alarms API. |
| 1 | DO message ordering | pending (Phase 2) | Needed by PB-10 / PERM-03 / QUEUE-07. |
| 3 | One alarm per DO | pending (Phase 2) | Needed when the first timer feature lands. |
| 5 | `Date.now()` in DO as reference clock | pending (Phase 2) | |
| 6 | `getCurrentTime()` float seconds | pending (Phase 2) | |
| 7 | Referer / `Referrer-Policy` for embeds | pending (Phase 2). `index.html` already sets `strict-origin-when-cross-origin` (not strict-no-referrer). | |
| 8 | Free-tier quota error shape | pending (Phase 4) | ROOM-09 |
| 9 | Data API quota | pending (Phase 4) | |
| 10 | `partysocket` replay semantics | decision made: hand-written wrapper (src/room/socket.ts) so playback commands are never replayed (CONN-07). Re-verify when reconnect lands in Phase 2. | |
| 11 | Background tab timer throttling | pending (Phase 2) | |
| 12 | `loadVideoById` side effects | pending (Phase 2) | |
