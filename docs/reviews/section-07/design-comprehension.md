# Design review — comprehension — docs/sections/07-dispatch.md

Reviewed: `docs/sections/07-dispatch.md`, against `docs/BRIEF.md`, the relevant master plan sections and §26, and `CLAUDE.md`. I did not open the source code. Where the design relies on existing methods (for example the return shape of `findNearby()`), I note only what the design does not state.

## Findings

1. **Severity:** Major
   **Where:** Part 3, "Matching a rider" step 3 (with "Finding candidates" and Part 5 `matcher.int-spec.ts`)
   **Problem:** The matcher skips "orders for which the rider is cooling (rule above)". The rule above has two stages: never for 10 s, then until 2 minutes only if there is nobody else. The matcher looks at one rider, so it cannot know whether somebody else exists. The design does not say whether it excludes orders for 10 s or for 2 minutes. The test "is cooling for this order" does not settle it either.
   **Why it matters:** With 10 s, the matcher can break D6 by re-offering an order while another rider is free. With 2 minutes, a lone rider gets the order back only through the dispatch job or sweeper. Two developers would build different behaviour.
   **Suggested fix:** State the rule explicitly. For example: the matcher excludes every order the rider declined or let expire in the last 2 minutes, and the "nobody else" case belongs only to the dispatch job. Give the test an exact age, such as 30 s.

2. **Severity:** Major
   **Where:** Part 3, "Methods" (`OrderDispatchService.findWaiting(…)`, `LocationService.positionOf`) and "Matching a rider" steps 3–4
   **Problem:** The parameters of `findWaiting` are left as "…". It has two different callers: the matcher (position, 7 km, cool-down, limit 50) and the stuck-orders sweeper (no position, limit 500). The design does not say how the 7 km filter is done in Postgres, which has no PostGIS here. It also does not say how the matcher gets `distanceM`, which `offers.create()` requires. In the dispatch job that value comes from the Redis search, which the matcher does not run.
   **Why it matters:** `offers.distance_m` and `distance_to_pickup_m` could be missing, or calculated differently on the two paths. If the 50-row limit is applied before the distance filter, 50 far-away orders hide a near one.
   **Suggested fix:** Give the full signature and result. Name the distance formula and where it runs, and say that distance and cool-down are filtered before the limit. Say also whether 7 km means the largest value of `DISPATCH_RADII_KM`.

3. **Severity:** Major
   **Where:** Part 5, race test D3; Part 4, "At the same moment", row "Accept and expiry: One wins"
   **Problem:** The two allowed results are "accepted and assigned" or "EXPIRED and `OFFER_EXPIRED`". The design permits a third. Expiry takes the lock first, just before `expires_at`, and does nothing. Accept then takes the lock just after `expires_at` and gets `OFFER_EXPIRED`. The offer is still PENDING, and nobody has won.
   **Why it matters:** D3 sets `expires_at` within 5 ms of now and runs 50 times, so correct code can fail this test at random. A developer may then change correct code to make it pass.
   **Suggested fix:** Allow the third result (offer PENDING, order unassigned, accept `OFFER_EXPIRED`), then run expiry again and check that it becomes EXPIRED. Correct "One wins" to "at most one wins; the sweeper ends the offer otherwise".

4. **Severity:** Major
   **Where:** Part 3, "Accepting an offer" steps 2b and 3; "Declining and expiry" steps 2–3
   **Problem:** A repeated accept returns "200, same result, nothing changes", but the flow does not say that step 3 (work after the commit) is skipped. The same gap exists for a repeated decline.
   **Why it matters:** Read literally, a repeat adds the order to `rider:{id}:orders` again, even after DELIVERED, which Part 4 explicitly allows. It also publishes `assignment` twice, counts the time to assign twice and adds more jobs. The D1b expectations (one event, load + 1) would not notice this.
   **Suggested fix:** State that a replay ends after building the response, with no work after the commit. Add assertions to D1b and the repeated-decline test: one message, one metric observation, no new job.

5. **Severity:** Major
   **Where:** Part 3, "Messages", "Dispatching an order" 3c–3d, "Accepting an offer" 2d, "Declining and expiry" step 2
   **Problem:** The design names the `order_events` types but never their `payload`, `actor_type` or `actor_id`. The source of `attempt` is also undefined: `attempt_no`, `dispatch_attempts`, and which value after a decline or with no rider.
   **Why it matters:** §14.1 replays these rows from Postgres to the customer. If a developer puts `rider_id` in the OFFER_CREATED payload, Section 8 could reveal the rider before acceptance, which §14.2 forbids. If it is left out without a note, replay may lack `dispatch_status` and `attempt`.
   **Suggested fix:** Add a small table with event type, actor, payload fields, and which fields a customer may see. Define `attempt_no = dispatch_attempts + 1` at creation, and the value of `attempt` for every message.

6. **Severity:** Major
   **Where:** Part 2, `dispatch.module.ts`, `dispatch-api.module.ts`, `dispatch-metrics.ts`; Part 3, "Accepting an offer" step 3; tasks 7.5 and 7.11
   **Problem:** `offer-response.service` records the time to assign after the commit, and it is in `DispatchModule`, which both processes load. The metrics are in `DispatchApiModule`, which only the API loads. The design does not say how the service reaches the metric. The metric is also built in B7, while the accept that uses it is built in B3.
   **Why it matters:** Injecting the metric directly fails at startup in the worker, where the same service handles expiry. The alternative, recording it in the controller, contradicts the described flow.
   **Suggested fix:** Name the owner. For example, the service returns `ready_at`, `assigned_at` and a replay flag, and the controller records the metric. State that task 7.11 adds this step.

7. **Severity:** Major
   **Where:** Part 3, "Sweepers" (`housekeeping`), "Methods"; Part 2, "Changed"
   **Problem:** No file or method is named for REFUND_PENDING → REFUNDED with its event. Part 2 mentions only the deletion of old keys, in `idempotency.ts`. `order-dispatch.service` is described as holding what dispatch changes, which does not include refunds. The order of locks and the treatment of a failing order inside a 500-order transaction are not described.
   **Why it matters:** Only `orders` may change its tables (§5.5), so a developer could put this SQL in the sweeper and break the rule. "If one order fails, the run continues with the next" also cannot hold when 500 orders share one transaction.
   **Suggested fix:** Add a named method in `orders` (for example `OrderStatusService.refundPending(limit)`) with its contract. State that a failure rolls back that group and is retried in the next run.

8. **Severity:** Major
   **Where:** Part 4, "Failures", row "Redis is down at READY, accept, decline or DELIVERED"; Part 3, "Jobs" and "Methods"
   **Problem:** The request is promised to finish "after at most 1 s if Redis does not answer". Only `JobsService` has a 1 s limit. No limit is given for `addCarried`, `removeCarried` or `publish.ts`, and the design does not say whether these steps run in parallel. An accept has up to three of them; a decline has two jobs plus messages.
   **Why it matters:** Run one after the other, the accept takes several seconds, or hangs if the other calls have no limit. The listed Redis-stopped test covers a lost connection, not a silent Redis, for these endpoints.
   **Suggested fix:** Give one shared 1 s limit for all work after the commit, or say that the steps run in parallel with 1 s each. Test accept and decline through the silent TCP proxy.

9. **Severity:** Minor
   **Where:** "Tasks" and "Batches", 7.2 in B1
   **Problem:** Task 7.2 lists `dispatch.int-spec.ts` and D10 as its tests. D10 expects that "the free rider gets the offer", and most cases of `dispatch.int-spec.ts` check offers. Offers are first created by 7.3, in B2.
   **Why it matters:** B1 cannot be closed with its listed tests green, although the definition of done requires it.
   **Suggested fix:** In B1, test the candidate list directly (rings, filter, cool-down, 60 and 250 busy riders). Move D10 and the offer cases to 7.3.

10. **Severity:** Minor
    **Where:** Part 3, "Messages"; Part 5, `rider-offers.int-spec.ts` ("both messages")
    **Problem:** A `dispatch` message is sent "after every change of `dispatch_status` by dispatch". The accept changes it to ASSIGNED, so by this rule it sends `dispatch`, `assignment` and the ops message. The test expects "both messages", which suggests two.
    **Why it matters:** Section 8 uses `event_id` as the SSE id. Two customer messages with the same id for one event would be ambiguous on reconnect.
    **Suggested fix:** State that an accept sends only `assignment` to the order channel, plus RIDER_ASSIGNED to ops. List the exact messages for each outcome.

11. **Severity:** Minor
    **Where:** Part 3, `AfterStatusChange.run(change)`; "Sweepers" (`order-timeouts`)
    **Problem:** The content of `change` is not specified (old and new status, released rider, whether anything changed). It is also unclear who calls it: Part 2 says `change()` does so itself, while for `cancelUnpaid()` and `cancelUnassigned()` the sweeper does.
    **Why it matters:** A developer may call it twice or not at all. A same-state request must not start dispatch, so `change` has to carry that information.
    **Suggested fix:** Define the type of `change` and one rule for the caller, including that a same-state result does not call it.

12. **Severity:** Minor
    **Where:** Part 3, "Sweepers" (`stuck-orders`) and `replaceCarried`
    **Problem:** The list is rewritten for "all online riders and all riders with an order", but no method returns all online riders, and `replaceCarried` has no parameters. How riders without any order are cleared, and in how many round trips, is not stated.
    **Why it matters:** The sweeper runs every 10 s for all riders. One Redis call per rider would be a poor but valid reading.
    **Suggested fix:** Give the signature, for example a map of rider id to order ids with an empty list meaning delete, sent in one pipeline. Name the method that lists online riders.

## Decision concerns
- None

## Summary
The main flows (dispatch, accept, decline, expiry and most sweepers) can be restated in plain sentences, and I found no conflict with the fixed contract in the brief. There is no blocker. A developer would still have to guess at the matcher's cool-down and distance rules, the event payloads, the owners of the refund and the time-to-assign metric, and the work after the commit on repeated or slow requests. Race test D3 also needs a third allowed result, or it can fail on correct code.
