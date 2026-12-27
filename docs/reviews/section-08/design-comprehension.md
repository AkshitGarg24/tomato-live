# Design review — comprehension — docs/sections/08-tracking-eta.md

I read the design file, `docs/BRIEF.md`, the relevant master plan sections (§4, §5, §8.1–8.3 in part, §9–§11.7, §12.4–§14, §21–§27 in part) and `CLAUDE.md`. I also read three source files the design references: `after-status-change.ts`, `location.service.ts` and `orders.service.ts`.

## Findings

1. **Severity:** Major
   **Where:** Part 3, "Signals: status, dispatch, assignment", steps 1, 4 and 5a; `OrdersService.readSince`; "Positions" ("none to Redis")
   **Problem:** The design does not say where the rider's position comes from for the `eta` event sent right after an `assignment`. A stream opened before the accept has no position yet. `readSince` returns none, and Redis is read only in step 5a, which runs only for the 30 s check and after a lost connection.
   **Why it matters:** Built literally, the `eta` after `assignment` uses the "rider without a known position" fallback (300 s typical ride), although the position is already in `rider:{id}:loc`. The ETA then jumps at the first ping. The customer also sees no rider until that ping or the next check. The event example (986 s, which is the known-position example) suggests the position is known.
   **Suggested fix:** State that a signal which sends `assignment` reads the latest position from Redis before step 4. Say whether it also sends a `location`, and what happens if that read fails.

2. **Severity:** Major
   **Where:** Part 3, "Smoothing" and step 5b of "Signals"
   **Problem:** The reference value "last shown arrival" is not defined clearly.
   - Smoothing is "only between two `location` events", but `eta` events and snapshots also show an arrival. It is unclear whether they reset the smoothing base, and whether the first `location` after a snapshot is smoothed.
   - Step 5a sends a `location` without saying whether it is smoothed.
   - Step 5b says the arrival "moved by 30 s or more", but not compared with what: the last value sent in any event, the last `eta` event, or the last check. It also does not say whether the smoothed or the raw value is compared.
   **Why it matters:** Two developers would build different behaviour. If the base is not reset, a `location` after an `eta` event can jump back towards an old value. If 5b compares with the last check, slow drift below 30 s per check is never reported.
   **Suggested fix:** Define one per-stream variable, for example `shownArrival` (with its stage). List which events set it, which events smooth against it, and state that 5b compares with it.

3. **Severity:** Major
   **Where:** Part 3, "Opening a stream", step 4; "Order JSON"; `OrdersService.getTracked`; `LocationService.latestPositions`; Part 4, "Redis is not reachable, new stream"
   **Problem:** It is not specified what happens when the subscription succeeds but the position read in step 4 fails or hangs. `latestPositions` throws. For `GET`, `orders.service` waits at most 1 s and continues without a position. Q9 says a new stream gets 503. `getTracked` returns "the position", but its contract does not say which of the two rules it follows.
   **Why it matters:** The endpoint could return either a 503 or a snapshot with `rider_location: null`. The second looks like "no known position", which is a different fact.
   **Suggested fix:** Add the failure rule and time limit to the `getTracked` contract and to step 4.

4. **Severity:** Major
   **Where:** Part 3, step 5 of "Signals"; Part 4, "Redis goes down, open stream" and `tracking.read_failed`
   **Problem:** Step 5b is written as "Otherwise", meaning after 5a succeeded and found nothing newer. Part 4 says that during a Redis outage the ETA uses the last known position, so 5b must also run when 5a fails. No time limit is given for the Redis read in 5a, although signals are handled one at a time.
   **Why it matters:** One reading is that a failed 5a ends the check, so the ETA freezes during an outage. A hanging Redis read could also delay status changes for this stream, which are supposed to keep working.
   **Suggested fix:** Write that if 5a fails or takes longer than a stated limit, the stream logs `tracking.read_failed` and continues with 5b using the position in memory.

5. **Severity:** Major
   **Where:** Part 4, "Shutdown and deploy"; Part 2, "Points to know"; master plan §11.6
   **Problem:** "The connection must be closed too, not only the response" has no mechanism or owner. It is also unclear whether it applies to every end (after `end`, after lost access, after an error) or only at shutdown. §11.6 requires the header `Connection: keep-alive` on the same response, and the design does not say how the two fit together. For a client that does not read, a test demands closing in under 3 s, but no forced-close rule is given.
   **Why it matters:** Closing the socket too early can cut off the final `end` event. Closing it only politely leaves the slow client blocking shutdown.
   **Suggested fix:** Name the file that does it, the order (flush the last event, then close the socket), the time after which the socket is destroyed, and the cases it applies to.

6. **Severity:** Minor
   **Where:** Part 3, "Events" table (`eta`), step 4 of "Signals", step 5 of "Opening a stream"; Part 5, "missed events"
   **Problem:** The table says an `eta` is sent "after every `status` and `assignment`". Step 4 sends one `eta` per read, even if the read found several changes. On a reconnect, step 5 sends missed events and no `eta`, and the test expects "exactly these three, then the `snapshot`".
   **Why it matters:** A developer or test author following the table would expect three `eta` events for three changes.
   **Suggested fix:** Change the table to "once after each read that sent a `status` or `assignment`; not for missed events on connect, where the snapshot has the ETA".

7. **Severity:** Minor
   **Where:** Part 3, "Events": `at` in every event, and `rider_location.at`
   **Problem:** The source of `at` is not given per event. For `status`, `dispatch` and `assignment` it could be `order_events.created_at` or the send time. For `eta` and `end` nothing is said. For `location` it is presumably the ping's time.
   **Why it matters:** Part 1 says the simulator in Section 10 calculates "ping to customer in under 500 ms" and the ETA error from `at`.
   **Suggested fix:** Add one line: timeline events use `created_at`, `location` uses the ping's `at`, and `eta` and `end` use a named clock.

8. **Severity:** Minor
   **Where:** Part 3, "Positions", step 3, and step 5a ("Newer than the last one sent")
   **Problem:** It is not said whether the position inside the `snapshot` counts as "the last position". The design also does not say what 5a does when the order has no rider.
   **Why it matters:** If the snapshot does not count, the first check sends the same position again as a `location`. This also suppresses the `eta` of step 5b for a silent rider in that round.
   **Suggested fix:** State that the snapshot's position sets the last position, and that 5a is skipped without a rider.

9. **Severity:** Minor
   **Where:** Part 5, "Time"; Part 2, "New: `src/`"
   **Problem:** The injected object with the four times (heartbeat, check, `PING` of the listening connection, longest random wait) appears only in the test part. No file, module or task owns it. It is used both by `redis/channel-listener.ts` and by the `tracking` module, which sit in different layers. The 5 s wait for a `PING` answer is a fifth time that is not in the object.
   **Why it matters:** The developer must invent the location and the dependency direction. A test of the dead connection would wait at least the fixed 5 s.
   **Suggested fix:** Add the file to the Part 2 table and to task 8.4 or 8.5, and decide whether the 5 s belongs in it.

10. **Severity:** Minor
    **Where:** Part 4, "Shutdown and deploy": "A new stream during the shutdown gets a 503"
    **Problem:** No component is named for this. The endpoint table lists 503 only for "Redis or Postgres is not reachable", and no test covers it. It is also unclear what happens to a stream that is between steps 2 and 6 when shutdown starts.
    **Why it matters:** A stream that finishes opening after the "end all streams" step would hold the server until the 15 s limit.
    **Suggested fix:** State that `tracking.service` sets a "closing" flag that is checked before step 2 and again before step 6. Add the case to the endpoint table and to the shutdown test.

11. **Severity:** Minor
    **Where:** Task 8.2 compared with Part 2, "Changed"
    **Problem:** Task 8.2 changes `create-order.service.ts`, but the "Changed" table does not list it or say what changes. The text says only that creating an order needs no Redis.
    **Why it matters:** The change is probably an adaptation to a new way of building the Order JSON, but the developer has to guess. This path also stores the answer for idempotent replays inside the transaction.
    **Suggested fix:** Add the file to the table with one sentence, for example "builds its answer inside the transaction as before, without a position".

## Decision concerns
- None

## Summary
Most of the design can be restated clearly: the opening order, the "message is only a signal" rule, access re-checks, reconnect, the ETA stages and the published messages. The main gaps are in the ETA and position state of an open stream: the source of the position after an assignment, the definition of the last shown arrival, and the behaviour when a Redis read fails. The connection close at the end of a stream also needs a mechanism and an owner. I found no contradiction with `docs/BRIEF.md`. I did not run anything, and this was a comprehension review, so I did not search systematically for race conditions or security problems.
