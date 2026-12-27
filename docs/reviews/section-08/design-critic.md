# Design review — critic — docs/sections/08-tracking-eta.md

I read the design, `docs/BRIEF.md`, the relevant master plan sections, `CLAUDE.md`, and the source files the design names. I also read the installed Nest SSE code, because the design makes claims about it. I ran nothing. Findings 1, 4 and 5 come from reading that code or the design text. Findings 3 and 6 are risks I inferred, not failures I observed.

## Findings

1. **Severity:** Major
   **Where:** Part 2 "New package" ("It sends its headers with the first event, so an error before that, such as a 404, still gets our normal error format"); Part 3 "Opening a stream"
   **Problem:** This is not how the installed Nest version works. In `node_modules/@nestjs/core/router/router-response-controller.js` (lines 434-441), headers are sent on the next macrotask after the handler's Observable is available, even if no event was emitted. If the handler returns an Observable and does steps 2-4 inside it, the `200` is sent before Redis or Postgres has answered.
   **Why it matters:** 404 and 503 would become `200` plus an `error` event. That breaks the one error format (M1), Q9 and the endpoint table.
   **Suggested fix:** Correct the statement. Require the handler to return a `Promise<Observable>` that resolves only after steps 2-4 have succeeded. Test the 404 and 503 cases with an artificially slow Postgres and Redis.

2. **Severity:** Major
   **Where:** Part 3 "Signals" steps 4-5, "Positions", and the `assignment` / `eta` example
   **Problem:** After an assignment, the stream sends `assignment` and then `eta`. It reads the rider's position from Redis only in step 5a, which runs only for the 30 s check or after a lost connection. A stream opened before the accept therefore has no position in memory. Its first ETA uses the "no known position" fallback, although `rider:{id}:loc` already has the position. The design's example (986 s from a rider 1.2 km away) cannot be produced by the described steps.
   **Why it matters:** This is the normal judge flow: open the stream, then accept. If the rider does not ping right away, the customer sees no rider for up to 30 s. The ETA also differs from the one in the accept response and `GET`, then jumps at the first ping. This touches M5 and "Events arrive, ETA sensible" (15 points).
   **Suggested fix:** When a read finds a new `RIDER_ASSIGNED`, read the latest position once. Send `assignment`, then `location` with the ETA, or `eta` only if there is no position. Add a test where the rider has a stored position and sends no ping after the accept.

3. **Severity:** Major
   **Where:** Part 4 "Load", "Clients and connections"; Part 1 "Not planned at all: … a limit of streams per user"
   **Problem:** Every signal starts one transaction per open stream, and nothing limits how many run at once. They share the 10-connection pool (`connect-database.ts`) with accepts, webhooks and status changes. The design adds a random delay only after a Redis outage. It has none for mass reconnects after a deploy, and none for the 30 s timers, which then stay aligned. One user may also open unlimited streams for one order.
   **Why it matters:** A burst of stream reads can hold the pool. Other requests then wait for a connection and get 503 after 5 s, against the target of zero 5xx in the judges' scenario. A single account could cause this on purpose.
   **Suggested fix:** Limit concurrent stream reads per process (for example 3) and spread the first 30 s check of each stream randomly. Either share one read per order within a process now, or cap streams per user. Extend T2 to measure accept latency while the streams read.

4. **Severity:** Major
   **Where:** Part 3 "Events" (`rider_location`) and "Opening a stream" step 4; Part 4 "Order that is DELIVERED or CANCELLED"
   **Problem:** Step 4 reads the rider's latest position "if there is a rider", and `rider_location` is `null` only "without a rider or a known position". `rider_id` is never cleared, so a snapshot of an ended order contains the rider's current position. The Order JSON table says riders of ended orders are not read, but the snapshot has no such rule.
   **Why it matters:** A customer or restaurant could reopen `/track` on an old order at any time and follow the rider to other customers or home. The tests do not cover this.
   **Suggested fix:** Set `rider_location` to `null` for DELIVERED and CANCELLED, and do not read Redis for them. Add a test where the rider pings after the delivery and the ended order is opened again.

5. **Severity:** Major
   **Where:** Part 4 "Failures", row "An unexpected error in one stream"
   **Problem:** The design says the stream is closed and that no event named `error` is ever used. It does not say how. If an error reaches the Observable after the headers are sent, Nest itself writes an event of type `error` (same file, lines 380-407). That event has no id, so `writeMessage` in `sse-stream.js` gives it Nest's own counter, starting at 1.
   **Why it matters:** The client gets the event the design forbids, and its last event id is overwritten with a small wrong number. The next reconnect replays the order's whole timeline. This is the problem Q4 was meant to prevent.
   **Suggested fix:** State that no error may reach Nest's Observable: `order-stream` catches everything, logs it and closes the connection. Add an integration test that forces an exception in an open stream and checks that no `error` event and no foreign id is sent.

6. **Severity:** Minor
   **Where:** Part 3 "Methods" (`ChannelListener.listen`); Part 5 `channel-listener.int-spec.ts`
   **Problem:** Overlapping calls for one channel are not specified. Examples are a second listener joining while the first `SUBSCRIBE` is unconfirmed, the last listener leaving while a new one arrives, or a `listen()` during the reconnect. The tests only cover calls one after the other.
   **Why it matters:** A quick disconnect and reconnect of the only viewer is common. A mistake here leaves a stream that looks healthy but gets no live messages. Status would then arrive only through the 30 s check, and positions once per check.
   **Suggested fix:** Specify that subscribe and unsubscribe run one after the other per channel, that joiners wait for the same confirmation, and that the count is checked again before unsubscribing. Add a test with many overlapping `listen` and stop calls that ends with one listener that must receive a message.

7. **Severity:** Minor
   **Where:** Part 3 "Positions" step 3 and "Signals" step 5a
   **Problem:** "The last position" and "the last one sent" are not defined for a stream that has only sent its `snapshot`. It is also unclear whether a position in the snapshot counts for "no location was sent since the last check".
   **Why it matters:** One reading sends the snapshot's position again as a `location`. The other can drop or delay an update.
   **Suggested fix:** Say that the snapshot's `rider_location.at` is the starting value for both comparisons, and add one test for it.

8. **Severity:** Minor
   **Where:** Part 2 "Order JSON after the commit"; Part 3 "Order JSON" and "Published messages"
   **Problem:** Only the webhook's extra delay is stated (at most 1 s). A status change or an accept can wait up to 1 s for the work after the commit, and then up to 1 s more for the position.
   **Why it matters:** With a Redis that hangs, these requests take about 2 s, and the planned test "Redis that does not answer → 200" has no time limit for them.
   **Suggested fix:** Run both waits at the same time or give them one shared limit, and assert the total in `order-status.int-spec.ts` and `rider-offers.int-spec.ts`.

## Decision concerns
- None.

## Summary
I found no contradiction with the paths, field names or test hooks in `docs/BRIEF.md`, and no blocker. The central idea, using messages as signals and reading the timeline from Postgres, holds up against lost, repeated and reordered messages. Before approval, fix findings 1, 2, 4 and 5 in the text and decide on a limit for finding 3. Findings 1 and 5 rest on how the installed Nest version behaves, so tests should pin that behaviour.

Files behind the code-based findings:
- docs/sections/08-tracking-eta.md
- node_modules/@nestjs/core/router/router-response-controller.js
- node_modules/@nestjs/core/router/sse-stream.js
- apps/api/src/database/connect-database.ts
- apps/api/src/queue/after-commit.ts
