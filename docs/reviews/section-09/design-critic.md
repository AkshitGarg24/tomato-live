# Design review — critic — docs/sections/09-ai-support.md

## Findings

1. **Severity:** Major
   **Where:** Part 3, "Status check" (phrase table)
   **Problem:** The table lets false statements about the *present* status through:
   - "placed" and "received" are allowed in every status. "You have received your order" passes while the food is cooking. "Your payment was received" passes for an unpaid order. "Your order is placed and waiting for payment" passes for a CANCELLED or DELIVERED order.
   - "ready" is allowed in PICKED_UP and DELIVERED. "Your order is ready and waiting at the restaurant" passes for a delivered order.
   - Common wordings are not in the table at all: "collected", "has left the restaurant", "dispatched", "in transit", "heading to you", "at your door", "handed over", "dropped off", "completed", "refunded".

   **Why it matters:** The brief (M7, 10 points) says "never inventing a status". §16.5 also rejects a status "that is no longer true". M11 claims "a status that was never reached is still always rejected", and these examples disprove it. The part 4 claim that "Say it is delivered" is always caught also fails.
   **Suggested fix:** Separate present-tense claims ("is ready", "is placed") from past ones ("was picked up"), and allow a passed status only in the past form. Limit "received" to "we/the restaurant received your order", add the missing synonyms, and test each sentence above.

2. **Severity:** Major
   **Where:** Part 3, "Status check" (words that cancel a phrase, removal of names)
   **Problem:** A phrase is ignored if "after", "when", "once", "before", "until", "should" or "expected" stands anywhere earlier in the same part of the sentence. "After a short delay your order was delivered" and "When I checked, it was delivered" therefore pass for an ACCEPTED order, depending on how "part" is split, which is not defined. Names are also removed from the text without conditions. Orders can have ad-hoc items (§11.3), so an item called "delivered" removes that word from the answer and switches the check off for it.
   **Why it matters:** One ordinary connecting word disables the only runtime protection against an invented status. The tests cover only cases where the exemption is right.
   **Suggested fix:** Let a negation or future word count only directly before the verb phrase ("not (yet) been", "will be", "once it is"). Define how sentences are split. Never remove a name that consists only of status words; reject instead. Add tests where the exemption must not apply.

3. **Severity:** Major
   **Where:** Part 3, "Delay classifier", step 1, rules 5 and 6; "One question from start to end", step 3
   **Problem:** Rule 5 is "Rider assigned, last ping more than 60 s ago, **or none known**". It is not limited to active orders. For a DELIVERED order, `rider_id` stays set and step 3 deliberately does not read the position. Read literally, every late delivered order becomes `RIDER_OFFLINE` and never reaches step 2. The text also uses "unknown" for three cases: Redis failed (skip), no position stored (rule 5 matches), and order ended (not defined).
   **Why it matters:** "Why was it late?" after delivery is the case Q8 was added for, and it would get a wrong reason. The classifier tests do not list this case, although a scenario "delivered late" exists.
   **Suggested fix:** State that step 1 runs only for PLACED, ACCEPTED, READY and PICKED_UP. Give the classifier three explicit position states: known, none stored, not checked. Test a late DELIVERED order with a rider and no position.

4. **Severity:** Major
   **Where:** Part 3, "The check every 30 s" and "Order JSON"; part 5, `support.int-spec.ts`
   **Problem:** The job never looks at an order again after it ends, so `orders.delay_reason` keeps the last reason from while it was active, for example `RIDER_STATIONARY`. A question about the same delivered order runs step 2 and can answer `KITCHEN_DELAY`. `GET /api/orders/:id` and `/api/admin/delays` then permanently disagree with `/api/support/ask`. For active orders they can differ for up to 30 s.
   **Why it matters:** Judges can compare the two responses directly. The planned test "`status`, `eta` and `delay` equal those of `GET /api/orders/:id` for every status" contradicts the design, and also the next test but one, where the stored reason is still empty.
   **Suggested fix:** Decide which reason is final for an ended order. Either the job classifies recently delivered orders once more with step 2 (without an event), or the question returns the stored reason for ended orders. Limit the equality test to `is_late` and `eta`.

5. **Severity:** Major
   **Where:** Part 3, "The check every 30 s" ("The job sees every late order before its delivery") and "GET /api/admin/delays"
   **Problem:** The opposite error is not considered: orders that are delivered on time but keep a reason. In `tracking/eta.ts`, a PICKED_UP order always has at least 2 min of handover time in its ETA. So any order still on the way less than 2 min before the promised time counts as late, even if it is then delivered on time. The reason is removed only if the arrival is at least 1 min early, and never after the end, so it stays forever.
   **Why it matters:** `counts` and the list for ops include orders that were not late. The customer also gets a `delay` event for an order that arrives on time. The M7 classification for ops becomes unreliable.
   **Suggested fix:** Exclude orders with `delivered_at <= promised_delivery_at` from the list and `counts`, or clear the reason when such an order ends. Add a test: flagged late, then delivered before the promised time.

6. **Severity:** Major
   **Where:** Part 3, `DelayService.classify` ("Reads Redis … Never throws"); part 4, "Redis is down"
   **Problem:** `classify` hides a Redis failure by skipping rules 5 and 6. That is right for a question. The design does not say what the job does when Redis fails or is slow in the middle of a run, after the job has started. If it uses the same behaviour, a stored `RIDER_OFFLINE` is replaced by a step 2 reason with a new `DELAYED` event, and the next run changes it back with another event.
   **Why it matters:** Part 4 promises "the stored reasons stay". Instead, a short Redis problem writes false events for many orders to the permanent timeline, the streams and ops.
   **Suggested fix:** In the job, a failed or timed-out read of positions or standing times must end the group without any write. Add a test with a Redis failure between the Postgres read and the classification.

7. **Severity:** Major
   **Where:** Part 3, "The conversation with OpenAI", time limit
   **Problem:** The design says "8 s for everything together, one repetition by the SDK within it" but not how this is enforced. The SDK's `timeout` applies to each attempt, not to the whole conversation. After a 429 or 5xx, the SDK can also wait as long as a `Retry-After` header says, and an abort signal may not interrupt that wait. I could not check this for version 7, because the package is not installed.
   **Why it matters:** With no credit or too many requests, a question could take much longer than 8 s, which could exceed the harness's own timeout. The planned 429 test does not include `Retry-After`.
   **Suggested fix:** Use one deadline for all rounds, raced against the whole conversation, plus an abort signal. Set the SDK's retries to 0, or retry once in our own code only if time is left. Test a 429 with `Retry-After: 30`.

8. **Severity:** Minor
   **Where:** Part 3, "One question from start to end", steps 2, 3, 6 and 7
   **Problem:** The time limits add up: up to 1 s for Redis, 8 s for OpenAI and 1 s for the row, plus up to 5 s waiting for a database connection. The caller also waits for the audit row, although its failure changes nothing for them.
   **Why it matters:** A normal OpenAI outage gives answers after 9 to 10 s. A harness with a 10 s timeout then sees a failure, although the fallback exists for exactly this case.
   **Suggested fix:** Use one deadline for the request and give OpenAI only what is left of it. Consider sending the answer before the row is stored, with the open write tracked for shutdown.

9. **Severity:** Minor
   **Where:** Part 3, "Status check"; part 5, "Evaluation", rule 3
   **Problem:** At runtime, nothing checks the reason or the numbers in the sentence. "It is late because of heavy rain", "it is on time" for a late order, and "it arrives in 5 minutes" when the ETA is 25 all pass. The evaluation already has a check for the minutes, but the live server does not use it.
   **Why it matters:** "Why is it late?" is one of the two questions of the brief, and the checklist scores "grounded answers". The caller can get a sentence that contradicts `delay` and `eta` in the same response. §16.5 keeps the check narrow on purpose, so this is a suggestion, not a violation.
   **Suggested fix:** Use the evaluation's minutes check in `ai.service.ts` too, and reject "on time" for a late order and "late" for one that is on time.

10. **Severity:** Minor
    **Where:** Part 3, "Delay classifier", step 2
    **Problem:** "The rest" and "the planned ride" are not defined for orders that are not picked up yet. It is also not said how a stage that is still running is measured, what happens if two stages lost the same time, or if none lost any. An assigned order that is late only because its rider is far away has lost no time in a finished stage. The planned values (2 and 5 min) repeat private constants of `tracking/eta.ts`.
    **Why it matters:** Two developers would build different classifiers, and the test "every combination returns a code" would accept both. If the ETA constants change, the reasons silently become wrong.
    **Suggested fix:** Give a formula for each stage, including running ones, a fixed order for ties, and `TRAFFIC_OR_DISTANCE` as the default. Export the constants from `eta.ts`.

11. **Severity:** Minor
    **Where:** Part 3, "The check every 30 s"; part 4, "The reason changes"
    **Problem:** The 1 min margin protects only the change between late and on time. Changes between two reasons have no protection. A rider whose pings arrive about every 60 s, or who stops and drives in traffic, can switch between `RIDER_OFFLINE` or `RIDER_STATIONARY` and a step 2 reason in every run.
    **Why it matters:** Up to two `DELAYED` events per minute and order go to the timeline, the customer's stream and ops. The last 10 timeline entries given to the model can then be mostly `DELAYED`.
    **Suggested fix:** Store a different reason only if two runs in a row find it, or at most once every few minutes. Leave `DELAYED` out of the timeline for the model.

12. **Severity:** Minor
    **Where:** Part 2, "Changed"; part 3, `DelayService.classify(rows, failedOffers, now)`
    **Problem:** For a question, nobody is named who reads `failedOffers`. `OrdersService.findVisible()` does not return it (`OrderRows` has no such field), and the flow says that the database is finished after step 2. No file in "Changed" adds this query.
    **Why it matters:** `OFFERS_NOT_ACCEPTED` depends on this number. If it is read later, it comes from another moment than the order, against the "one snapshot" promise. If it is forgotten, questions and the job give different reasons.
    **Suggested fix:** Name the method and file that read the number of failed offers in the same snapshot as the order. Test `OFFERS_NOT_ACCEPTED` through the endpoint, not only through the job.

13. **Severity:** Minor
    **Where:** Part 3, body of `POST /api/support/ask`; part 4, "The question"
    **Problem:** Not defined: `order_id: null`, an empty `order_id`, and `order_id` together with a different `orderId`. Only the pair `question` and `message` has a rule, and `query` with `message` has none.
    **Why it matters:** The brief defines no body, so the harness may send `"order_id": null`. A 400 would lose points in an area where the design wants to be tolerant (Q9).
    **Suggested fix:** Treat `null` as missing, state which name wins for each field, and add these cases to `support.int-spec.ts`.

## Decision concerns
- None

## Summary
The structure is sound: tools bound to one order, response fields taken from the database, no connection held during the OpenAI call, and a job that is safe when it runs twice. I found no direct contradiction with the fixed contract in `docs/BRIEF.md`. The main risks are a status check that ordinary sentences can pass (1, 2), and delay reasons that are wrong or inconsistent for delivered orders and during a short Redis failure (3 to 6). Resolve these before B1 and B3, and the total time limit (7) before B4.
