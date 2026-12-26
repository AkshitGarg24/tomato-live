# Design review — comprehension — docs/sections/05-payments.md

Read: the design file, `docs/BRIEF.md`, the master plan sections it names plus §26, `CLAUDE.md`, and `apps/api/src/modules/orders/order-status.service.ts` (which the design changes). I also checked the script and `type` lines of the two `package.json` files.

I could restate every part of the design except the points below.

## Findings

1. **Severity:** Major
   **Where:** Part 4, "Content, with a valid signature" (rows `data`, `type` and "A zero character or half of a Unicode pair"); Part 3, `readEvent()`
   **Problem:** Two rules disagree for an unknown event type. One says such an event "is ignored whatever its `data` contains". The other says a zero character or broken Unicode "in any text" gives 400. For `payment.failed` with a zero character inside `data`, the result is either `200 ignored` or `400`. It is also not said whether object keys count as "text".
   **Why it matters:** The developer has to guess. The unit tests for "every row of the content table" cannot be written consistently. The stated reason (Postgres refuses it in `jsonb`) does not apply to ignored events, because no `payments.raw` row is written for them.
   **Suggested fix:** State whether the check covers the whole body for every type, or only `id` and `type` for unknown types. State that keys are included.

2. **Severity:** Major
   **Where:** Part 3, steps 5 and 6c, method `readEvent()`; Part 4, row `data.order_id`
   **Problem:** A non-UUID `order_id` must give `200 ignored` with `ORDER_NOT_FOUND`, but no step says who detects it. `readEvent()` returns `orderId` without mentioning a format check, and step 6c passes it to `OrdersService.lock()`.
   **Why it matters:** `orders.id` is a `uuid` column. Passing other text to the query makes Postgres raise an error, so following the steps literally gives a 500 instead of the specified 200.
   **Suggested fix:** Add to step 6c: "if `order_id` is not a UUID, treat it as no order, without a query". Name the module that does this check.

3. **Severity:** Major
   **Where:** Part 3, Methods, `refundLatePayment(tx, locked)`; Part 2, "Not built" (row on live events); step 7
   **Problem:** The return value is not specified. The other methods that change an order return a `StatusChange` with `from`, `to` and `eventIds`, but here the status does not change. The design also mentions only "the change that `acceptPaid()` returns" for the later live event, while step 7 says Section 8 publishes there without limiting it to one case. The actor of the `PAYMENT_SUCCEEDED` event is not stated either.
   **Why it matters:** The interface between `orders` and `payments` is incomplete. Section 8 may be unable to publish a late payment, or nobody will know that this was intended.
   **Suggested fix:** Give the return type (for example the updated order and the event id). Say whether a late payment is published in Section 8. State that the event uses the actor `system`, as in `acceptPaid()`.

4. **Severity:** Minor
   **Where:** Part 3, "Log and metric"; Part 5, integration tests on rejected requests and log lines
   **Problem:** It is unclear which rejections produce the log line `webhook.rejected`. The metric explicitly excludes 413 and 415, but the log rule does not mention them. The tests call 400, 409, 413 and 415 "rejected requests" and require a log line "for each kind of rejection". The raw parser rejects 413 and 415 before the controller and service run.
   **Why it matters:** The service cannot log 413 and 415, so the test and the design may not match.
   **Suggested fix:** List the exact error codes that produce the log line. If 413 and 415 are included, name the component that writes it.

5. **Severity:** Minor
   **Where:** Part 4, "Mock provider and script", row "does not answer within 15 s"
   **Problem:** The text speaks of "the two waits of 5 s inside the webhook". Part 4 "Failures" lists three possible waits: a free connection, the event and the order. It also allows up to 3 repetitions after a deadlock.
   **Why it matters:** Three waits already add up to 15 s, so 15 s is not longer than the worst case. The caller could get a 500 although the webhook would still answer.
   **Suggested fix:** Correct the count and choose a timeout above it, or state that a 500 in the rare longer case is accepted.

6. **Severity:** Minor
   **Where:** Part 3, "Log and metric" and "Receiving a webhook"
   **Problem:** The design does not say when the counter for `processed` and `ignored` is increased. The transaction can be repeated up to 3 times, and `COMMIT` itself can fail.
   **Why it matters:** Counting inside the transaction callback would count repeated or rolled-back attempts.
   **Suggested fix:** Say that the result is counted once, after `inTransaction` has returned or thrown.

7. **Severity:** Minor
   **Where:** Part 3, "Signature header" and `verify()`
   **Problem:** Two details are missing. First, `t` may have 1 to 12 digits, so leading zeros are possible, but it is not said that the HMAC uses the text of `t` exactly as received. `verify()` returns only the timestamp, which suggests a number. Second, `now` is "in seconds" and the window is "in whole seconds", but rounding down or to the nearest second is not specified.
   **Why it matters:** Converting `t` to a number and back changes the signed text for some valid headers. The 300/301 s boundary depends on the rounding.
   **Suggested fix:** State that the signed text uses the original characters of `t`, and that `now` is `floor(milliseconds / 1000)`.

8. **Severity:** Minor
   **Where:** Part 4, row `data.amount`; Part 3, "Amount"
   **Problem:** It is not said whether the limits apply to the received rupee number or to the rounded paise. 0.007 is below ₹0.01 but rounds to 1 paisa. 21474836.474 is above the maximum but rounds to exactly the maximum.
   **Why it matters:** Both readings are possible and give different results (400 or 200). The planned tests (0.004, 0.01, 0) do not separate them.
   **Suggested fix:** Name the value that is checked, and add 0.007 to the unit tests.

9. **Severity:** Minor
   **Where:** Part 2, `src/bootstrap.ts`; Part 4, row "The path with a final slash or in other upper and lower case"
   **Problem:** The design requires the raw parser and the route to match the same spellings, but does not say how. It does not say whether the parser is mounted by path prefix or by exact match, or what happens to paths below the webhook path. It also does not say what the controller receives when there is no body, although an empty body must be verifiable.
   **Why it matters:** This is the part that §27 names as a risk ("raw-body handling bug rejects every webhook"), and it is described only by its result.
   **Suggested fix:** Add one or two sentences on how the parser is mounted, and state that a missing body reaches the service as an empty buffer.

10. **Severity:** Minor
    **Where:** Part 2, "Points to know" (script without a build step); Part 3, "Command-line script"; task 5.7
    **Problem:** Several details for the script are open. `<url>` could be the base URL or the full webhook URL. The form of the "new event id" is not given. The script imports `signature.ts` from `apps/api/src`, but the limits of direct TypeScript execution are not mentioned: the import needs the `.ts` ending, and only syntax that Node can strip is allowed. `scripts/tsconfig.json` must permit that ending.
    **Why it matters:** The import fails at run time or in the type check if the developer uses the import style of the API code.
    **Suggested fix:** State that `<url>` is the base URL as in `npm run smoke`, give the id format, and add the import and syntax rules for `signature.ts`.

11. **Severity:** Minor
    **Where:** Part 2, "Changed" and "Tests", compared with the Tasks table
    **Problem:** The file lists differ. The tasks change `CLAUDE.md`, `eslint.config.mjs` ("if needed") and `test/support/*`. Part 2 does not list the first two as changed files and has no row for the test helper. `order-status.int-spec.ts` is extended in Part 5 but is also missing from the Part 2 test table.
    **Why it matters:** Part 2 cannot be used as the complete list of files, and the later drift check compares against it.
    **Suggested fix:** Add the four entries to Part 2.

## Decision concerns
- None

## Summary
The design is detailed. The main flow, the state table, the concurrency rules and the module boundaries can be restated, and I found no mismatch with the fixed contract in `docs/BRIEF.md`. No finding is a blocker. Three points should be settled before building: the contradiction about invalid characters in ignored events, who handles a non-UUID `order_id` before the database query, and the return value of `refundLatePayment()`. The other findings are short clarifications.
