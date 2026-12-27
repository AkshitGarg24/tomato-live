# Code review — docs/sections/08-tracking-eta.md — B4

## Checks run
- `npm run lint`: pass
- `npm run format:check`: pass
- `npm run typecheck`: pass
- `npm test`: pass (37 script tests, 790 unit tests)
- `npm run test:integration`: pass (41 suites, 761 tests, including race and contract tests)
- `tracking.int-spec.ts`, 5 more runs in a row: pass every time (47 tests each), no flakiness seen
- CR characters in the diff: none. No new dependency, and no lockfile, config or script change. No company-internal resource in the change.

## Findings
1. **Severity:** Minor
   **Where:** `apps/api/test/integration/tracking.int-spec.ts`, "of Redis: an open stream goes on with the checks, a new one is refused" (line 818); code: `OrderStream.checkSoon()` and `onBack` in `tracking.service.ts`
   **Problem:** No test proves that a stream checks its order after the Redis connection is back. The outage test sets `checkEveryMs: 100`, so the regular check would find everything anyway. Its last step only waits for a newly published ping, which needs the subscription but not `checkSoon()`. From reading the test, it would still pass if `onBack` did nothing. Other tests of `onBack` cover only `ChannelListener`.
   **Why it matters:** This is a designed behaviour of task 8.8 (Part 4, "Redis is back"). If it broke, clients would wait up to 30 s instead of 5 s for changes missed in the outage, and no test would notice.
   **Suggested fix:** Add a test with a long `checkEveryMs` and a short `backWithinMs`: cut the listening connection, write a status change with SQL and no message, let the connection return, and expect the `status` event.

2. **Severity:** Minor
   **Where:** `apps/api/src/modules/tracking/order-stream.ts`, `move()`
   **Problem:** A ping that arrives before the snapshot is sent always calls `signal()`, because `facts` is not set yet. `start()` then handles the waiting position correctly, but it also sees `isSignalled` and reads the order from Postgres once more, even when the snapshot already has a rider.
   **Why it matters:** The result is still correct, but the section file says that a position needs no Postgres query. The extra reads come when many clients reconnect after a deploy: streams then wait up to 5 s for one of the 3 read places, and a rider pings every 5 s. Many of these streams would read twice while the queue is longest.
   **Suggested fix:** In `move()`, call `signal()` only when `this.subscriber` is set. Before that, storing `waiting` is enough, because `start()` calls `move(waiting)` again, and that signals if there is no rider yet.

## Summary
The batch does what tasks 8.7 and 8.8 ask, and I found no blocker or major problem. I checked these points in the code: `assignment` always comes before the first `location`, older pings are ignored, live pings on an open stream use no query, timers are cleared when a stream stops, a failed read keeps the last id so nothing is lost, and the new 503 mapping is used only for the read when a stream opens. It is ready to commit; both findings are small, and finding 1 is the more useful one to fix first.
