# Design review — comprehension — docs/sections/09-ai-support.md

I read the design file, `docs/BRIEF.md`, the master plan sections it names plus §26, and `CLAUDE.md`. I also read three source files that the design references, to check that the data it relies on exists: `orders.service.ts`, `to-order-dto.ts` and `tracking/eta.ts`.

## Findings

1. **Severity:** Major
   **Where:** Part 3, "Delay classifier", step 1 rules 5–7; "One question from start to end", step 3
   **Problem:** Rules 5 to 7 say only "Rider assigned", with no order status. `rider_id` is never cleared (§8.2), so a DELIVERED order still has a rider. For ended orders the position is not read, and rule 5 matches when the last ping is "none known". Read literally, a late delivered order gets `RIDER_OFFLINE`. The text under step 2 says that step 2 answers "why was it late?" for delivered orders.
   **Why it matters:** The two parts give different answers. A developer who follows the table tells customers "we have no recent location from the rider" for an order that has arrived.
   **Suggested fix:** State the statuses for each rule: 5 and 6 only READY with a rider or PICKED_UP, 7 only READY with a rider. State that DELIVERED goes straight to step 2, and add that unit test.

2. **Severity:** Major
   **Where:** Part 3, "Delay classifier", step 2
   **Problem:** The time lost per stage is not fully defined.
   - How is the current, unfinished stage measured: until now, or until its expected end?
   - What is "The rest": pickup until now, until the ETA, or until delivery? Does it count before the pickup?
   - What happens to stages that have not started?
   - What happens on a tie, or when no stage has a positive loss?
   - Where does "the planned ride" come from? `eta.ts` has a private `rideSeconds` and constants. `eta.ts` is not in the "Changed" list, and the 2 and 5 minutes would be copied by hand.
   **Why it matters:** Two developers would produce different reasons for the same order. For example, PICKED_UP with "until now" gives a negative loss for the ride at first, while "until the ETA" does not.
   **Suggested fix:** Give one formula per stage with start, end and planned time, for finished, current and future stages. Add a tie rule, and say which function or constants of `eta.ts` are exported.

3. **Severity:** Major
   **Where:** Part 2 "Changed"; Part 3 question flow step 2, `toSupportFacts(rows, …)`, `DelayService.classify(rows, failedOffers, now)`
   **Problem:** Two inputs have no source.
   - The restaurant name is returned by `get_order` and removed by the status check. `OrderRows` and the `load()` query behind `findVisible()` do not contain it, and no listed change adds it.
   - The number of failed offers is an argument of `classify`. For a question, the design never says who counts it or where. It could come from the `offers` table or from the `OFFER_DECLINED` / `OFFER_EXPIRED` events already loaded. Only the job's query mentions it.
   **Why it matters:** The developer must guess the owner. Counting in `offers` outside `findVisible()` would also break "read it in one snapshot".
   **Suggested fix:** Say that `load()` also selects the restaurant name. Name one source for failed offers and use it for both the question and the job.

4. **Severity:** Major
   **Where:** Part 3, "Status check"
   **Problem:** The rule "a phrase does not count after a word such as … in the same part of the sentence" cannot be implemented as written.
   - "Part of the sentence" is not defined. The test "It is not ready, but it was delivered" shows that a comma or "but" ends a part, but no list is given.
   - "Such as" leaves the word list open.
   - It is not said whether phrases match whole words.
   **Why it matters:** This check is the only protection for the brief's "never inventing a status". If parts are too long, a false status passes. If they are too short, correct answers become `GUARD_REJECTED`, which counts against the 90 % target.
   **Suggested fix:** Give the closed list of words, the exact separators (punctuation and conjunctions), and whole-word matching.

5. **Severity:** Major
   **Where:** Part 3, "The check every 30 s", step 2; "Methods"; Part 4 "The job"
   **Problem:** The job's behaviour when Redis fails or is slow during a run is not specified. `RiderStopsService.track()` throws, but the job flow does not say what follows. The rule "rules 5 and 6 are skipped" is stated only for a question. Part 4 says only that the job does not run when Redis is down.
   **Why it matters:** If the job skips rules 5 and 6 too, a short Redis failure replaces every stored `RIDER_OFFLINE` or `RIDER_STATIONARY` with another code. It would also write a `DELAYED` event, and a second one on recovery.
   **Suggested fix:** State it for the job, for example: if positions or standing times cannot be read, skip orders with a rider in this run and keep their stored reason. Add a test.

6. **Severity:** Major
   **Where:** Part 3, "The conversation with OpenAI" (prompt), "Methods"
   **Problem:** The prompt contains "the role of the caller", but no interface carries it. `AiService.answer(facts, question)` has no role, and neither has `toSupportFacts(rows, rider, delay, now)`. It is also not said whether our own answer changes for a restaurant or an admin; every template says "Your order".
   **Why it matters:** The interfaces cannot deliver what the prompt section requires. Task 9.7 builds these signatures one batch before the prompt needs the role.
   **Suggested fix:** Add the role to the facts or to `answer()`. State whether the templates are the same for all roles.

7. **Severity:** Minor
   **Where:** Part 3, `get_order` returns `cancel_reason`; "OpenAI never gets"
   **Problem:** Notes are withheld because they are "text from a stranger". `cancel_reason` is also free text, up to 200 characters, written by a customer, restaurant or admin (§11.4), but it is sent. Our own answer shows it only "if the system cancelled it". It is also not in the list of texts removed before the status check.
   **Why it matters:** Two parts treat the same kind of text differently. A cancel reason can contain instructions, personal data or status words.
   **Suggested fix:** Send only the system reasons, plus who cancelled. Also define the readable text for `PAYMENT_TIMEOUT` and `NO_RIDER_AVAILABLE`.

8. **Severity:** Minor
   **Where:** Part 1 item 12; Part 3 flow step 7; "Metrics and log"
   **Problem:** The columns of `support_interactions` are not mapped. Open points:
   - `tools_called` after `LLM_ERROR` or `GUARD_REJECTED`: the tools the model called, or the `sources` of our own answer?
   - `delay_reason` for an order that is on time (`ON_TIME` or `null`), and for `NO_ORDER`.
   - What `latency_ms` covers.
   - Whether the rejected answer of the model is kept. The log has only the wrong phrase, and the table would hold only our own answer.
   **Why it matters:** The integration test checks "all columns" without expected values. Without the rejected text, a guard rejection on the live server cannot be examined.
   **Suggested fix:** Add a table of column, value and special cases, and decide explicitly about the rejected text.

9. **Severity:** Minor
   **Where:** Part 3, "Which order", flow step 2, `OrdersService.findNewest(user)`; Part 1 item 2
   **Problem:** It is unclear whether `findNewest` returns an id or the full rows. If it returns an id, a second read with `findVisible()` follows, which is not "one snapshot". Part 1 item 2 also still describes only active orders, without the newest ended order of Q8.
   **Why it matters:** The developer must choose between two designs. In the second one, the order can end between the two reads.
   **Suggested fix:** State the return type (the same `FoundOrder` as `findVisible`) and that selection and reading share one transaction. Correct item 2.

10. **Severity:** Minor
    **Where:** Part 3, body of the request; Part 4 "The question"
    **Problem:** Precedence is defined only for `question` against `message`. Not specified: `message` with `query`, `order_id` with `orderId`, `question: null` or empty together with a valid `message`, and `order_id` as `null` or an empty string.
    **Why it matters:** The brief defines no body, so the harness may send such variants. A 400 for `"order_id": null` would lose an answer that is otherwise possible.
    **Suggested fix:** State one order (`question`, `message`, `query`; `order_id`, `orderId`), and that `null` counts as missing, as for `status` and `to` in §11.4.

11. **Severity:** Minor
    **Where:** Part 3, "Standing time of a rider"; `standingSeconds(riderId)`, `track(positions)`
    **Problem:** The stored hash is up to 30 s old when a question reads it. The standing time is "the latest ping minus `since`", but `standingSeconds` gets only the rider id. It is not said whether it reads the latest position itself, or whether it checks that the rider has since moved 50 m away. The return value of `track` is not described either.
    **Why it matters:** A rider who has just started moving could still be reported as `RIDER_STATIONARY`, while the answer shows a new position.
    **Suggested fix:** Pass the latest position and its time to `standingSeconds`, and return 0 at 50 m or more. State the return type of `track`.

12. **Severity:** Minor
    **Where:** Part 3, "Type of the question"
    **Problem:** It is not said whether keywords match whole words or parts of words. "late" is part of "plate" and "chocolate", and "eta" is part of "details". If parts count, "Where is my chocolate cake?" becomes `WHY_LATE`.
    **Why it matters:** The type changes both the prompt and our own answer, for example by adding "It is on time."
    **Suggested fix:** Say "whole words, ignoring case", list accepted forms such as "delayed", and add these cases to a test. No listed unit test covers the type of the question.

13. **Severity:** Minor
    **Where:** Part 3, "Our own answer"; response table
    **Problem:** Some texts and roundings are missing: the `NO_ORDER` sentence and which file owns it, the delay sentence for a delivered order (the example is only in the present tense), and the rounding of "6 minutes ago", `eta_minutes` and `minutes_past_promise`. Only `minutes_late` has a rule.
    **Why it matters:** The evaluation requires every number of minutes to be in the facts, so facts, templates and tests need the same rounding.
    **Suggested fix:** Add one rounding rule for each kind of value, and the missing sentences.

14. **Severity:** Minor
    **Where:** Part 3, "The check every 30 s"; `GET /api/admin/delays`
    **Problem:** The job looks only at active orders. An order that was expected to be late but is delivered on time before the next run keeps its reason forever. The list contains "every order with a stored reason", so this order appears there and in `counts`. The design explains `minutes_past_promise: 0` only for "an order that is only expected to be late".
    **Why it matters:** Ops cannot tell this order from a late one, and it is unclear whether this is intended.
    **Suggested fix:** Either accept it in the edge-case table, or exclude orders delivered on time from the list and the counts.

## Decision concerns

- None

## Summary

The scope, module layout, batches, failure table and most interfaces can be restated and built from these files, and I found no contradiction with `docs/BRIEF.md`. The delay classifier is the weakest part: the rider rules do not exclude delivered orders, and the time lost per stage is not defined precisely enough for one correct implementation. Before approval, also settle the word rules of the status check, the missing inputs (restaurant name, failed offers, role of the caller), and what the job does when Redis fails during a run.
