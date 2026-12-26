# Design review — critic — docs/sections/06-locations.md

Besides the listed inputs, I read the existing code that the design builds on: `location.service.ts`, `connect-redis.ts`, `redis.module.ts`, `shutdown.ts`, `api-exception.filter.ts`, `test-app.ts`, `process-role.int-spec.ts`, and the installed `ioredis` source. `bullmq` is not installed yet, so the points about its behaviour come from general knowledge and are marked.

## Findings

1. **Severity:** Major
   **Where:** Part 4, "The lost job"; Part 3, "The offline sweeper"
   **Problem:** Registering the repeating job is the only thing that brings the sweeper back, but the design does not say what happens when the registration itself fails. It runs at the start and in a listener for the `ready` event of the shared connection.
   - A failure in the listener (timeout, Redis full, second disconnect) has no caller. If it is not caught, it is an unhandled rejection, which ends the Node process. `src/` has no handler for this.
   - If it is only caught and logged, nothing tries again until the next reconnect.
   - At the start, a BullMQ connection that "must keep waiting" could make the registration wait without end and without a message (BullMQ behaviour not verified).
   **Why it matters:** After a Redis restart that loses data, the worker can stay up with no sweeper. That is the case this mechanism exists for. Section 7 will copy it for the dispatch sweepers.
   **Suggested fix:** Specify one registration function that catches errors, logs them, and retries with a delay until it succeeds or the app closes. Limit the wait at startup and fail with a clear error. Add a test where the first registration after a reconnect fails.

2. **Severity:** Major
   **Where:** Part 4, Failures, row "Redis is not reachable"; Part 3, "One ping"
   **Problem:** The design assumes that a ping answered with 503 is finished. It is not. The shared connection sets `enableOfflineQueue: false`, but leaves `autoResendUnfulfilledCommands` at its default `true` (`node_modules/ioredis/built/redis/RedisOptions.js`, line 49). Commands already sent when the connection drops are sent again after the reconnect (`event_handler.js`, lines 427–439), also if their caller already got a timeout.
   **Why it matters:**
   - An old ping with its old `now` can be applied after a newer ping that another API process stored. Position and last-seen time then move backwards.
   - A ping that was stored before the connection dropped is executed twice. The second run returns "was offline = false", so the matcher trigger is lost.
   - A sweeper script that is sent again returns an empty list for riders whom it already removed, so their `RIDER_OFFLINE` is never published.
   - The comment in `connect-redis.ts` shows that such late execution was meant to be impossible.
   **Suggested fix:** Set `autoResendUnfulfilledCommands: false` on the shared connection, and add that file to the "Changed" table. Test it by cutting the connection while a ping is unanswered: 503 quickly, and nothing written after the reconnect.

3. **Severity:** Major
   **Where:** Part 3, "One ping", step 3; Part 4, Failures (503 and 500 rows)
   **Problem:** The design requires 503 for an unreachable Redis and 500 for a full Redis or a wrong key type, but gives no rule to tell them apart, and names no file that does it. ioredis reports an offline connection, a closed connection and a timeout as plain errors with different messages. The exception filter recognises only database errors, and its text says "The database is busy…". The eval hook must keep its 500, so a global rule in the filter would break that requirement.
   **Why it matters:** An outage could be answered with 500, or an internal error could be hidden as "try again". The test covers a stopped Redis and a wrong type, but not a timeout or a full Redis.
   **Suggested fix:** Let the ping path convert errors itself. For example, a `ReplyError` from Redis becomes 500, except for temporary ones such as `LOADING`, and every connection or timeout error becomes 503. Name the file, and test a paused Redis (timeout) and a full Redis.

4. **Severity:** Minor
   **Where:** Part 3, Metrics and log; Part 4, row "The worker is down"
   **Problem:** `riders_online` is calculated from last-seen times by the API, so it goes down correctly even when the sweeper is dead. The worker has no `/health` or `/metrics`, and the sweeper writes a log line only when it removed somebody. No automatic signal shows that the sweeper has stopped. In the manual live check, the metric proves nothing about the sweeper; only the log line does.
   **Why it matters:** "Offline detection" is a scored item, and a stopped sweeper (finding 1) would not be noticed.
   **Suggested fix:** Add a gauge in the API for riders who are overdue but not yet swept, for example silent for more than 75 s. It should be 0, and `npm run smoke` could check it.

5. **Severity:** Minor
   **Where:** Part 3, "The offline sweeper", steps 2–3; Part 4, "crashes after the removal and before publishing"
   **Problem:** Removal and `PUBLISH` are two steps. Two cases are not covered:
   - `PUBLISH` fails without a crash. The run stops and up to 1,000 riders are gone from Redis with no message, and the log line of step 5 is not written either.
   - A rider pings between the removal and the publish. Ops then receives `RIDER_OFFLINE` for a rider who is online, and no message ever corrects it.
   **Why it matters:** The ops view can show a wrong state, and the log can miss removed riders.
   **Suggested fix:** Publish inside the Lua script, which makes removal and message one step. Otherwise, write the log line even when publishing fails, and tell readers of `chan:ops` to compare `last_seen_at` with the current state.

6. **Severity:** Minor
   **Where:** Part 3, "One ping", steps 2 and 5
   **Problem:** Storing is atomic, but publishing is a separate round trip. With two pings of one rider at the same moment, especially in two API processes, the newer position can be stored last but published first. `now` is also read before Redis orders the pings, so the ping that is applied last can carry the smaller time.
   **Why it matters:** The customer sees the rider jump back until the next ping. D23 promises the order of arrival, but only the stored data follows it.
   **Suggested fix:** Accept it in writing and tell Section 8 how to handle an older `at`, or store and publish in one Lua script.

7. **Severity:** Minor
   **Where:** Part 4, "Ping and sweeper at the same moment" ("in both keys, or in neither"); Part 2, "`putOnline()` keeps its behaviour"
   **Problem:** `putOnline()` uses a plain pipeline, not a transaction. If its connection drops after `GEOADD` and before `ZADD`, the rider is in `geo:riders` only. The sweeper reads only `riders:last_seen`, so it never removes such a rider.
   **Why it matters:** The stated rule is false. Such entries use up places of the search `count` until that rider pings, and eval riders may never ping.
   **Suggested fix:** Use `multi()` in `putOnline()` too. It is a one-word change with the same number of round trips.

8. **Severity:** Minor
   **Where:** Part 3, "Shutdown"; Part 5, sweeper tests
   **Problem:** Only a shutdown with a working Redis is described. When Redis is down, closing a BullMQ worker or queue may wait for its connection (not verified). `shutdown.ts` then ends the process after 15 s with exit code 1.
   **Why it matters:** During a Redis outage, a deploy or restart of the worker could be slow and look like a crash.
   **Suggested fix:** Define a time limit for closing, with a forced close after it. Add a test that sends SIGTERM to a worker while Redis is stopped.

9. **Severity:** Minor
   **Where:** Part 4, "Nothing or everything was stored; both are fine", compared with the row "publishing fails"
   **Problem:** One row says that an error would lose "was offline" and avoids it. The 503 row calls the same loss fine. If the ping is stored but the answer comes too late, the repeated ping says "was online", and Section 7 never starts the matcher for it.
   **Why it matters:** A waiting order then depends on the stuck-order sweeper (up to 10 s). That is acceptable, but Section 7 must know that the trigger is not guaranteed.
   **Suggested fix:** Add this to "Accepted limits" and to the notes for Section 7.

10. **Severity:** Minor
    **Where:** Part 5, `location.int-spec.ts` and the `MONITOR` test
    **Problem:** This file stops Redis, but only the sweeper's data-loss test is said to use its own container. All test files share one Redis. `MONITOR` also shows the commands of every other client of that Redis, in all databases.
    **Why it matters:** Stopping the shared Redis breaks other test files, and the `MONITOR` test can fail at random.
    **Suggested fix:** Give the outage tests their own container on a fixed port, as `providers.int-spec.ts` does. Filter the `MONITOR` output by the rider's id.

11. **Severity:** Minor
    **Where:** Batches; Part 5, `wasOffline` test
    **Problem:** B1 lists `location.int-spec.ts` as its test, but one case needs a rider whom the sweeper already removed. `removeSilent()` is built in B3.
    **Why it matters:** B1 cannot be closed with its listed tests green.
    **Suggested fix:** Move that case to B3, or remove the rider directly in Redis in the B1 test.

12. **Severity:** Minor
    **Where:** Part 6, M1
    **Problem:** `CLAUDE.md` says that all time comparisons use the database clock, with the webhook as the only exception. The design uses the server clock for last-seen times. Master plan §8 allows this, but the conflict is still marked "Not decided yet".
    **Why it matters:** The code would break a written core rule, and later reviews would report it again.
    **Suggested fix:** The owner decides M1 before approval. The recommended second exception fits §8 and "Postgres is never touched by a ping".

## Decision concerns
- None

## Summary
I found no contradiction with `docs/BRIEF.md` and no blocker. The atomic ping, the Lua sweeper and the search that checks last-seen times itself are sound against the ping/sweeper race. The main risks are in Redis outages: a failed job registration has no retry, ioredis sends unanswered commands again after a reconnect, and the 503/500 rule is not specified. Resolve findings 1 to 3 before approval, because Section 7 builds on the same connection and queue setup.
