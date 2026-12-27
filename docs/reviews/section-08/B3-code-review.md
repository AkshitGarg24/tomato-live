# Code review — docs/sections/08-tracking-eta.md — B3

## Checks run
- `npm run lint`: pass
- `npm run typecheck`: pass
- `npm test`: pass (37 script tests; 28 unit suites, 779 tests)
- `npm run test:integration`: pass (41 suites, 742 tests, 84 s), including `tracking.int-spec.ts` and race T1 with 50 rounds
- `npm run check:registry`: pass, every package comes from registry.npmjs.org
- Line endings of changed and new files: all LF
- Search for company-internal names in the source, tests, `package.json`, lockfile and `.npmrc`: nothing found

I also read the installed Nest SSE code (`node_modules/@nestjs/core/router/router-response-controller.js` and `sse-stream.js`) to check the assumptions about headers, ids, backpressure and disconnects. They hold.

## Findings

1. **Severity:** Minor
   **Where:** `apps/api/src/modules/tracking/tracking.service.ts`, `read()` (lines 119-129) and `open()` (line 75)
   **Problem:** The queue for the 3 read places has no time limit, and it ignores clients that have left. A waiting read still runs after its stream has stopped or its client has disconnected.
   **Why it matters:**
   - If Postgres hangs instead of refusing connections, each read holds its place for up to 5 s (connecting) or 10 s (query). With 30 clients opening at once, the last one could wait about 100 s for its 503. Part 4 promises a 503 when Postgres is not reachable.
   - Clients that give up and reconnect add more entries, while their old ones stay queued.
   - Queued openings also hold their HTTP requests open during a shutdown, which can pass the 15 s limit and end with exit code 1.
   - I found this by reading the code; I did not reproduce it.

   **Suggested fix:** Skip the query when the stream is over or `signal.aborted` is set once its turn comes. Limit how long an opening may wait for a place, then answer 503. Refuse waiting openings when the shutdown starts. If this is left to task 8.8 (outages), record it in the section notes.

2. **Severity:** Minor
   **Where:** `apps/api/src/modules/tracking/order-stream.ts`, `sendNew()` (line 122)
   **Problem:** `this.position` is set only when the stream opens. Every later `eta` event uses that position, however old it is.
   **Why it matters:** Suppose a customer connects while the rider is 3 km from the restaurant. After PICKED_UP, the `eta` event is calculated from that old point, while `GET /api/orders/:id` uses the current one, so the two can differ by many minutes. Task 8.7 will update the position. Until then this is visible on the live server, and the section file only says that B3 "shows no moving rider".
   **Suggested fix:** Either do not deploy B3 without B4, or add this limit to the sentence about the time between B3 and B4. When 8.7 is built, add a test that the `eta` after PICKED_UP uses the newest position.

3. **Severity:** Minor
   **Where:** `apps/api/test/integration/tracking.int-spec.ts`; `MAX_READS` in `tracking.service.ts`
   **Problem:** Task 8.5 includes the limit of the reads, but no test in this batch checks it. The plan covers it with race T2 in B5.
   **Why it matters:** The hand-over of a place to the next waiting read looks correct. A later mistake there, such as a place that is not returned after a failed read, would block all streams, and the current tests could miss it.
   **Suggested fix:** Add a small test that opens about 10 streams with a delayed `findVisible`, some of which fail. Check that never more than 3 run at a time and that every request gets an answer.

## Summary
The batch does what tasks 8.5 and 8.6 ask, apart from the missing test in finding 3. It matches the brief and the master plan, and all checks pass. These parts are sound:
- It listens before it reads, and rechecks access at every read.
- No offer or rider id is shown before the accept.
- Every event has a correct id for a reconnect.
- Subscriptions, timers and connections are cleaned up when a stream ends, also at shutdown.

There are no blockers or major findings. **The batch is ready to commit.** I recommend deciding on finding 1 now or assigning it explicitly to B4.
