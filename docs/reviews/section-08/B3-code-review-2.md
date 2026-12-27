# Code review — docs/sections/08-tracking-eta.md — B3

Scope: tasks 8.5 and 8.6, all uncommitted changes. I did not open the existing `docs/reviews/section-08/B3-code-review.md`. The section file's Notes, which I had to read, do summarise its findings.

## Checks run
- `npm run typecheck`: pass
- `npm run lint`: pass
- `npm run format:check`: pass
- `npm test`: pass (37 script tests, 779 unit tests)
- `npm run test:integration` (full suite, includes races): pass (41 suites, 745 tests)
- Tracking integration and race tests, 3 more times: pass each time (32 of 32), so race T1 ran 4 times with 50 rounds each
- `npm run check:registry`: pass. The two new lockfile entries (`eventsource` 3.0.7, `eventsource-parser` 3.1.2) are public npm packages and dev-only
- Search of the new files for CRLF line endings and for `expedia` / `tarmac`: nothing found

## Findings
1. **Severity:** Minor
   **Where:** `apps/api/src/modules/tracking/order-stream.ts:74-96` (`sendFirst`)
   **Problem:** The heartbeat timer can start after the stream has already stopped, and then nothing clears it. `sendFirst` runs synchronously while Nest subscribes. If the replay of missed events goes above `maxPendingDataLength`, Nest destroys the response and aborts the signal inside `subscriber.next()`. That calls `stop()`, which sets `isOver` and clears a heartbeat that does not exist yet. `sendFirst` then continues and calls `setInterval`. Every later `stop()` returns early because `isOver` is true. I found this by reading our code and Nest's `router-response-controller.js`; I did not reproduce it.
   **Why it matters:** Each case leaves one timer, and the stream object it holds, until the process ends. It needs about 1 million characters of missed events (several thousand rows for one order), so it is very unlikely in practice. It still breaks the rule "the client leaves: no timer". The existing slow-client test only covers events sent after the snapshot.
   **Suggested fix:** Add `if (this.isOver) return;` before `setInterval`. A test can open a paused stream with an old `Last-Event-ID` and many events.

2. **Severity:** Minor (already recorded in the Notes as left to B4)
   **Where:** `apps/api/src/modules/tracking/tracking.service.ts:75-96` (`open`), with `apps/api/src/database/unavailable.ts`
   **Problem:** If Postgres accepts the connection but a query gets no answer, or the connection is lost during the query, a new stream gets `500 INTERNAL_ERROR`. `isDatabaseUnavailable` deliberately excludes these errors because a write might have been saved. Opening a stream only reads, so that reason does not apply here. A refused connection does give a 503.
   **Why it matters:** Part 4 of the section and `/docs` promise a 503 when Postgres is not reachable. The text of task 8.8 does not name this case, so it could be forgotten.
   **Suggested fix:** Fix it in B4 as planned, and add the case to the text of task 8.8. The test "are given to three streams at a time" expects 500 for a generic error. Check whether that expectation must change with the fix.

No other findings. Points I checked specifically:
- **Opening:** the stream listens before it reads, and signals that arrive before Nest subscribes are kept. A change during opening is therefore neither missed nor sent twice.
- **Errors before the headers:** 400, 401, 404 and 503 use the normal error format and leave no subscription.
- **Access:** it is checked again at every read. The stream of a rider whose offer has ended closes without `end`. `dispatch` events contain neither the offer nor the rider.
- **Turns to read:** they are given back after failures, and a waiting client that leaves is removed from the queue.
- **Shutdown:** streams and their connections are closed before the HTTP server, within a limit, also with a client that does not read. A stream that is still opening gets a 503.
- **Contract:** the path matches `docs/BRIEF.md`, and the event fields match part 3 of the section.
- **Known gap until B4:** `eta` events use the position from when the stream opened, there are no `location` events, and there is no 30 s check. This is written under "Batches" and belongs to 8.7 and 8.8.

## Summary
The batch does what tasks 8.5 and 8.6 ask, and the tests cover the important failure cases: late errors, clients that leave or do not read, the limit of reads, and shutdown. There are no Blockers or Majors. **The batch is ready to commit.** Finding 1 is a one-line fix worth making first, and finding 2 can wait for B4 if it is added to task 8.8.
