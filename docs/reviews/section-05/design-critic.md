# Design review — critic — docs/sections/05-payments.md

I read the design, `docs/BRIEF.md`, master plan §5, §8–§12, §15, §17, §21–§29 (including §26) and `CLAUDE.md`. I also read the existing source files the design builds on: `bootstrap.ts`, `order-status.service.ts`, `orders.service.ts`, `transaction.ts`, `connect-database.ts`, `unavailable.ts`, `http-metrics.ts`, `shutdown.ts`, the payments schema and `new-order.dto.ts`. I ran nothing; findings come from reading only.

## Findings

1. **Severity:** Major
   **Where:** Part 4, "Content, with a valid signature"; Part 3, `readEvent(rawBody)`
   **Problem:** Nesting depth is not limited. A signed body well under 1 MB can contain many thousands of nested arrays or objects in an unknown field. `JSON.parse` may accept it. A recursive check for zero characters and broken Unicode, class-transformer, `JSON.stringify` for `raw`, or Postgres's own stack limit for `jsonb` can then fail. The design handles zero characters and broken Unicode precisely to avoid a 500, but misses this input of the same kind.
   **Why it matters:** The request gets a 500 instead of a documented 400. Anyone can trigger it, because the secret is public. Nothing is saved, so the damage is limited to 5xx responses and error logs.
   **Suggested fix:** Check depth with an iterative walk before validation, and return `400 VALIDATION_FAILED` above a small limit (for example 32 levels). Add cases at the limit, just above it, and very deep.

2. **Severity:** Major
   **Where:** Part 3, "Receiving a webhook" step 6c; Part 4, "Repeated events" (ignored events)
   **Problem:** A verified `payment.succeeded` for an unknown order uses up its event id permanently. The only record is a `webhook_events` row, which has no order id, amount or raw body. No `payments` row is written, and the design logs only rejections.
   **Why it matters:** The provider says money was taken, but nobody can find out how much or for which order. Sending the event again gives 409. The metric does not help either, because `ignored` also counts harmless unknown types.
   **Suggested fix:** Keep the agreed `200 ignored` response. After the commit, write a `warn` line such as `webhook.ignored` with event id, reason, order id (length-limited) and amount. Split the metric result into unknown type and unknown order. Neither needs a migration.

3. **Severity:** Minor
   **Where:** Part 3, `OrderStatusService.refundLatePayment(tx, locked)`
   **Problem:** The method is described as "throws otherwise", which is an application check on the locked row. No guarded `UPDATE` is specified. The return value is also missing, although Part 1 says Section 8 publishes from the change the webhook holds, and mentions only `acceptPaid()`.
   **Why it matters:** `CLAUDE.md` requires conditional `UPDATE ... WHERE`, not app-level checks alone, and the existing `apply()` has such a guard. Without a defined return value, the late-payment path has no event id for Section 8 to publish.
   **Suggested fix:** Specify `WHERE id = … AND status = 'CANCELLED' AND payment_status = 'PENDING' RETURNING *`, and throw on zero rows. Return the updated order and the event id.

4. **Severity:** Minor
   **Where:** Part 5, races P3 to P5; `payment-webhook.int-spec.ts`
   **Problem:** The order-lock races do not show that both orderings happened. P3 has the same final state either way, and P4 and P5 accept either result, so all 50 runs could take the same path. The only controlled "second request waits" test covers the event insert, not the order lock.
   **Why it matters:** Deciding from a row read before the lock is the most likely bug here. These tests could stay green without ever reaching that interleaving.
   **Suggested fix:** Add two controlled tests: hold the order lock in an open cancellation while the webhook waits, then commit; and the reverse. Assert the timeline order as well as the final state.

5. **Severity:** Minor
   **Where:** Part 3, "Log and metric"; Part 5, "A log line `webhook.rejected` … exists for each kind of rejection"
   **Problem:** 413 and 415 are raised by the raw parser, before the controller and service that log and count rejections. The design says they are visible in `http_request_duration_seconds`. In `http-metrics.ts`, however, a request refused before routing gets the route label `unmatched`.
   **Why it matters:** Oversized or compressed webhooks cannot be told apart from other unrouted requests in the metrics. The test wording promises a log line that this design does not produce for them.
   **Suggested fix:** Either add an error handler for the webhook path that logs and counts both, or limit the test to signature, content and duplicate rejections and correct the metric statement.

6. **Severity:** Minor
   **Where:** Part 4, "Mock provider and script" (15 s timeout)
   **Problem:** The reason given is that 15 s is longer than "the two waits of 5 s inside the webhook". There are three such waits: a pool connection (5 s, `connectDatabase`), the event insert (5 s) and the order lock (5 s). Up to three deadlock repetitions can add more.
   **Why it matters:** Under load, the mock can return a 500 while the webhook is still running and later commits. The user sees a failed payment, then a 409 on the next click.
   **Suggested fix:** Use a timeout above the realistic worst case, or keep 15 s and correct the reasoning. Tell the caller that the result is unknown and that the order should be read again.

7. **Severity:** Minor
   **Where:** Part 3, "Mock provider" steps 2 and 3
   **Problem:** The design does not say whether `<order id>` in `evt_mock_<order id>` comes from the request or from the loaded order. Postgres accepts an uppercase UUID as the same order, but the event id is text and case-sensitive.
   **Why it matters:** Paying once in lowercase and once in uppercase creates two event ids. The second call returns 200 and records a `DUPLICATE_PAYMENT`, instead of the agreed `409 DUPLICATE_EVENT`.
   **Suggested fix:** Build the event id and `data.order_id` from `order.id` as returned by `getVisible()`. Test a second payment with the id in uppercase.

8. **Severity:** Minor
   **Where:** Part 3, "Signature header" and `verify()`
   **Problem:** `t` may have 1 to 12 digits, so leading zeros are valid, and `verify()` returns a timestamp. The design does not say that the HMAC must use the exact text of `t` from the header.
   **Why it matters:** Converting `t` to a number and back changes the signed text for a value such as `01766300000`, so a correctly signed webhook would be rejected.
   **Suggested fix:** State that the HMAC uses the original text of `t`, and that the number is used only for the time window and storage. Add a leading-zero case to `signature.spec.ts`.

9. **Severity:** Minor
   **Where:** Part 4, "Content", `data.amount`
   **Problem:** It is not defined whether the limits apply before or after rounding. ₹0.005 is below ₹0.01 but `toPaise()` gives 1 paisa. ₹21,474,836.474 is above the limit but rounds to the largest value the column can store. The listed test value 0.004 does not separate the two readings.
   **Why it matters:** Boundary input is accepted or rejected depending on how the developer reads the rule.
   **Suggested fix:** Choose one rule, for example "the rounded paise must be from 1 to 2,147,483,647". Add both values to `webhook-event.spec.ts`.

## Decision concerns
- None

## Summary
I found no blocker and no contradiction with `docs/BRIEF.md` or the decisions in §26. The core is sound: raw bytes are verified before parsing, the event insert and its effects share one transaction, and the decision is made on the locked order row. Fix the two Major items first (deep nesting that can cause a 500, and verified payments for unknown orders that leave no usable trace), then the late-payment guard and the controlled order-lock tests before batch B2.
