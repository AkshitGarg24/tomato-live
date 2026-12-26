# Design review — critic — docs/sections/07-dispatch.md

Reviewed file: `docs/sections/07-dispatch.md`. This is a review of the documents only. I read no source code, so claims about existing code or BullMQ internals are unverified.

## Findings

1. **Severity:** Major
   **Where:** Part 3, "Matching a rider" (steps 3–4), "Everything that starts dispatch", `findWaiting()`
   **Problem:** The matcher offers an order to the rider who triggered it, as the only candidate, without checking for a nearer free rider.
   - `findWaiting()` returns every READY order without a rider or PENDING offer. That includes an order that became READY milliseconds ago and whose dispatch job is still queued. Such an order has `dispatch_attempts = 0`, so it is in the preferred group.
   - A rider 6.5 km away who has just accepted (capacity left), delivered or declined can therefore take it while an idle rider stands 100 m from the restaurant.
   - The matcher now also runs after every accept with capacity left, so under load it constantly competes with normal dispatch.
   - "Rule above" for cooling riders is also ambiguous here. From 10 s to 2 min a rider may get the order only if nobody else is in any ring, and a matcher that looks at one rider cannot know that. Read loosely, it breaks D6.

   **Why it matters:** Brief M4 requires an offer to the nearest available rider. Part 6 says "no mismatch" and names only the D21 exception. D12 tests dispatch against the matcher with the same rider, so no test would show this.
   **Suggested fix:** Let the matcher only choose the order, then run the normal candidate search and offer transaction for it, so that the nearest rider wins and D6 is applied in one place. If that offer goes to someone else, continue with the next waiting order for this rider. Add a race test: a far rider's matcher against the dispatch of a new order with a nearer idle rider. Expect the nearer rider every time.

2. **Severity:** Major
   **Where:** Part 4, "Orders that an earlier test left behind"
   **Problem:** Rule 2 does not help in the scenario it is written for.
   - A state-machine test that leaves a READY order with no rider online leaves an order that was **never offered** (`dispatch_attempts = 0`). It is also the oldest, so `findWaiting()` puts it first, ahead of the new test's order.
   - Rule 1 only delays this. The stuck-orders sweeper runs every 10 s and dispatches the leftover to the new riders.
   - Eval actors → order → webhook → READY can easily span a sweeper tick.

   **Why it matters:** With one or two eval riders, the leftover holds the rider's only pending slot (D5) for 30 s. `GET /api/riders/:id/offers` then shows the wrong `order_id`, and the harness's order becomes `NO_RIDER_AVAILABLE`. If the harness never pings, the rider goes offline at 60 s, so little time is left to recover. The section says "the risk is not gone", but presents rule 2 as a reduction for this case.
   **Suggested fix:** Ask the owner to choose a rule that covers never-offered leftovers. One example is to rank orders that have waited more than a few minutes after fresh ones. Add a test: an old, never-offered READY order, new eval riders, a sweeper tick, then a new READY order. Assert which order is offered.

3. **Severity:** Major
   **Where:** Part 3, `OffersService.create()`; Part 4, "A rider fills up between the search and the offer"; race test D5
   **Problem:** The "small gap" lets a full rider receive an offer.
   - The `INSERT … SELECT … WHERE active_orders < capacity` reads capacity from the snapshot at the start of the statement.
   - If that rider's accept is in progress, the insert waits on the unique index for pending offers. When the accept commits, the slot is free and the insert succeeds with the **old** `active_orders`. `ON CONFLICT DO NOTHING` does not re-evaluate the `SELECT`.
   - The candidate must have been selected before the rider's previous offer was created. That is possible in a burst with fast accepts and jobs waiting for the pool of 10 connections.

   **Why it matters:** Capacity is still safe, because the accept is refused. But the order is locked to a rider who cannot take it for up to 30 s, and a harness that accepts a listed offer gets `409 RIDER_AT_CAPACITY`. D5 expects "20 orders assigned, all others waiting" every time, so it can also fail intermittently.
   **Suggested fix:** After a successful insert, read `active_orders < capacity` again in a **new statement** of the same transaction. If the rider is full, remove the new offer and try the next candidate. This closes the gap completely: the new PENDING row holds the rider's only slot, so no other accept can raise the load. Add a test that holds an accept open while the insert waits.

4. **Severity:** Minor
   **Where:** Part 3, `findWaiting()` ordering; "Sweepers", `stuck-orders` (at most 500); `cancelUnassigned()`
   **Problem:** Never-offered orders always come first, with no ageing.
   - While demand exceeds capacity, an order that one rider declined or ignored stays behind every newer order. After 30 minutes it is cancelled and refunded.
   - The sweeper takes the first 500 in the same order. 500 never-offered orders in an area without riders would keep all previously offered orders out of the fallback.

   **Why it matters:** One decline can turn into a cancelled order, although M4 says it moves to the next rider. The promise of recovery within 10 s also fails beyond 500 waiting orders.
   **Suggested fix:** Limit the preference, for example by moving an order back to the front after it has waited a set time. Let the sweeper page through all waiting orders instead of stopping at 500. Combine this with the rule chosen for finding 2.

5. **Severity:** Minor
   **Where:** Part 3, "Jobs" and "Sweepers" (`stuck-orders`)
   **Problem:** Every 10 s the sweeper adds up to 500 dispatch jobs to the same first-in-first-out queue as new READY orders and declines. When nobody is free, each job searches all three rings, queries Postgres and opens a locked transaction, sharing 10 connections with the matcher and expiry jobs.
   **Why it matters:** When many orders wait, which the judges' scenario guarantees (300 orders, 200 places), a new READY order queues behind retries that will mostly fail. This works against the target of READY to first offer below 1 s (p95). No test measures it.
   **Suggested fix:** Give sweeper jobs a lower BullMQ priority than jobs from READY, decline and expiry. Skip the transaction of step 3d if the order is already `NO_RIDER_AVAILABLE`. Check that a direct trigger is not ignored because a low-priority job with the same deduplication id is already waiting.

6. **Severity:** Minor
   **Where:** Part 4, "Failures", row 1 (Redis is down); Part 3, accept step 3 and decline step 3
   **Problem:** The table promises an answer "after at most 1 s if Redis does not answer". But the 1 s limit is defined only per `JobsService` call. After the commit, an accept also updates `rider:{id}:orders`, publishes messages and may add a matcher job. A decline adds two jobs and publishes. No time limit is stated for `addCarried`, `removeCarried` or `publish.ts`, only that they never throw.
   **Why it matters:** Run one after the other, these add up to several seconds, or hang if a call has no limit. A client may then time out and retry an accept that has already committed. The integration test covers "Redis stopped" for these endpoints. The case where Redis does not answer is tested only for adding jobs.
   **Suggested fix:** Put one shared 1 s limit around all work after the commit, or run the calls in parallel with the same limit each. Test accept, decline, READY and DELIVERED through the TCP proxy that does not answer.

7. **Severity:** Minor
   **Where:** Part 3, "Metrics" (`dispatch_offers`); Part 4, "Accepted limits"
   **Problem:** Every request to `/metrics` counts the whole `offers` table and uses a connection of the API's pool. `METRICS_TOKEN` is optional (master plan §24), so the endpoint can be public.
   **Why it matters:** The cost is accepted for normal scraping, but anyone can request the page repeatedly. That would take connections from accepts and could cause the `503` for "no connection within 5 s" during judging.
   **Suggested fix:** Cache the count for a few seconds and share one running query between simultaneous requests, or require `METRICS_TOKEN` on the judged deployment.

## Decision concerns
- None

## Summary
The accept, decline and expiry transactions are sound. The lock order, the single time read after the lock, the guarded updates and the constraints prevent double assignment and over-capacity, and I found no deadlock between the described paths. The main weaknesses are in choosing who gets an offer: the matcher can bypass the nearest rider (finding 1), leftover never-offered orders still take a new test's riders first (finding 2), and a full rider can still receive an offer (finding 3). Resolve these three before approval, because they affect the brief's M4 or what the harness sees; findings 4 to 7 are smaller changes.
