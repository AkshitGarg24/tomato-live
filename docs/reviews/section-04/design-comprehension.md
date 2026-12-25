# Design review — comprehension — docs/sections/04-orders.md

Files read:
- `/Users/anjgarg/Desktop/Akshit/tomato-live/docs/sections/04-orders.md`
- `/Users/anjgarg/Desktop/Akshit/tomato-live/docs/BRIEF.md`
- `CLAUDE.md`
- The master plan sections the design cites, plus §26
- Source files the design names as "changed": `connect-database.ts`, `restaurants.service.ts`, `riders.service.ts`, `schema/orders.ts`

## Findings

1. **Severity:** Major
   **Where:** Part 3, "Methods used by other sections" (`OffersService.hasOpenOffer(orderId, riderId)`) against the "Rule" below that table and "Changing the status", step 3a
   **Problem:** Two parts disagree. The rule says every query inside a transaction uses `tx`, also in called services. Step 3a decides visibility inside the transaction, and for a rider that needs `hasOpenOffer`. That method has no `tx` parameter, so as specified it queries the pool.
   **Why it matters:** This is the second-connection case the rule warns about. The pool has 10 connections. Ten parallel rider requests could each hold one and wait for another.
   **Suggested fix:** Change the signature to `hasOpenOffer(databaseOrTx, orderId, riderId)`. State that the visibility check takes the same handle, and that `getVisible` passes the pool while the status change passes `tx`.

2. **Severity:** Major
   **Where:** Part 2 "Changed" and "Who calls whom"; Part 3 "Creating an order" steps 3 and 4d; "Order JSON" row `rider`
   **Problem:** The design does not say who reads three pieces of data owned by other modules:
   - The customer row (existence, `default_lat/lng`) is in `users`, owned by `auth`. `auth` is missing from the call diagram, from the imports of `orders.module.ts`, and from the `orders` row of §5.5.
   - The rider's `name` is in `users` and `vehicle` is in `riders`. The only planned change to `RidersService` is `release()`.
   - `avg_prep_minutes` of the restaurant is needed for the ETA of every order read. The design only mentions reading a restaurant for creation.
   **Why it matters:** A developer must choose between joining foreign tables and calling services that are not specified. §5.5 restricts changes to other modules' tables, but does not say whether reads by join are allowed.
   **Suggested fix:** State the rule for reads (for example, "`orders` may join `users`, `riders` and `restaurants` read-only") or name the service methods. Then update the imports, the diagram and §5.5.

3. **Severity:** Major
   **Where:** Part 3, "Order JSON" (`eta`, `is_late`) and "Price and promised time"; Part 2, `eta.ts`
   **Problem:** The ETA is defined only at creation. The function's inputs and outputs are not listed, and the ETA of a later read is not stated for each status. ACCEPTED and READY can be pieced together from §14.3 and the `eta.spec.ts` row. PLACED cannot: before ACCEPTED there is no "time since ACCEPTED", so the remaining preparation time presumably stays at the full value.
   If so, `eta_at` moves forward with the clock. Any order that stays PLACED for more than about 5 minutes then shows `is_late: true`, although the customer has not paid. The design does not say whether this is intended.
   **Why it matters:** `is_late` is visible to customers and is later used for delay answers. Two developers could implement PLACED differently, and no test covers it.
   **Suggested fix:** Give the function signature (status, `accepted_at`, average preparation minutes, distance, current DB time → `eta_at`, seconds, stage). Add one line per status, and decide `is_late` for an unpaid PLACED order, with a test.

4. **Severity:** Major
   **Where:** Part 4, "Request body of `POST /api/orders`"
   **Problem:** Several plausible bodies have no defined result:
   - `delivery: { "address": "..." }` with neither `lat` nor `lng`. The table covers only one of the two being missing.
   - `delivery: {}` or `delivery: null`, alone or followed by a usable `dropoff` or `lat` + `lng`. "First present one" does not say whether `null` or an empty object counts as present.
   - `items: null` together with a `total`, or `total: null` together with `amount`. The table covers `null` only for required fields.
   **Why it matters:** The brief does not define the body, so the harness may send any of these. An address-only delivery is likely, and the choice between 400 and the default location decides whether that order is created.
   **Suggested fix:** Add rows for these cases. For example: `null` counts as absent, and an address without coordinates uses the customer's default coordinates and keeps the address (or gives 400, if the owner prefers).

5. **Severity:** Major
   **Where:** Part 2 `transaction.ts`; Part 3 `inTransaction(database, work)`; Part 4 "Failures"
   **Problem:** It is not stated which code turns a lock timeout (Postgres `55P03`) into `503 SERVICE_UNAVAILABLE`. The file description and the method contract mention only `40P01` and `40001`. The test list implies that `inTransaction()` does the mapping, but the contract does not say so, nor whether a lock timeout is repeated.
   **Why it matters:** Without the mapping, a lock timeout falls under "any other database error" and becomes a 500. Repeating it would multiply the 5 s wait.
   **Suggested fix:** Add to the contract: "`55P03` is not repeated; it and exhausted repetitions are thrown as `SERVICE_UNAVAILABLE`". List the 503 in the endpoint table for both POST endpoints.

6. **Severity:** Minor
   **Where:** Part 3, `OrdersService.lock(tx, id)`, `OrderStatusService.acceptPaid(tx, order)`, and "Changing the status" step 3a
   **Problem:** All times of a change are "the time read in step 3a", directly after the lock. `lock()` returns only the order row, and `acceptPaid` receives only the order. Who reads `clock_timestamp()` for `acceptPaid`, and how the time is passed, is not specified. It is also not stated what `acceptPaid` returns, or what it does when its precondition (PLACED, unpaid) is not met.
   **Why it matters:** Section 5 builds directly on this method. A wrong guess gives different times for `accepted_at` and its two events, or a silent no-op when the guarded `UPDATE` changes no row.
   **Suggested fix:** Say either that `lock()` returns `{ order, now }` or that `acceptPaid` reads the time itself. Define the return value, and that zero updated rows throws.

7. **Severity:** Minor
   **Where:** Part 3, "`allowed` lists what this caller may request now", and "Changing the status" steps 3d to 3f
   **Problem:** "This caller" and "now" are ambiguous. `transitions.ts` is a pure function of status and role, but "now" could also depend on the rider. For a READY order without a rider, it is unclear whether an admin's `allowed` contains `PICKED_UP`, which would then give `409 RIDER_NOT_ASSIGNED`. The `details` of `CANCELLATION_NOT_ALLOWED`, `PAYMENT_REQUIRED` and `RIDER_NOT_ASSIGNED` are not defined either.
   **Why it matters:** `transitions.spec.ts` tests `allowed` for each status and role against a handwritten table, so the expected values must be known first.
   **Suggested fix:** State that `allowed` depends only on status and role, and say whether the other three errors have `details`.

8. **Severity:** Minor
   **Where:** Part 3, "Creating an order" steps 4e and 4f, and "`promised_delivery_at = created_at + …`"
   **Problem:** For status changes the clock is defined (`clock_timestamp()`, read once). For creation it is only "calculated in SQL". It is not stated whether `created_at`, `updated_at` and the time of `ORDER_PLACED` use the column default `now()` or `clock_timestamp()`. The insert of the key can wait up to 5 s after the transaction starts, so the two can differ.
   **Why it matters:** The timeline, the promised time and the sort order of lists depend on it.
   **Suggested fix:** Name the clock for creation and say that the order and its event share the same value.

9. **Severity:** Minor
   **Where:** Part 3, "`request_hash`", against Part 5, `idempotency.spec.ts`
   **Problem:** The tests expect the same hash for "an id in capital letters", but the mapping rules never say that ids are converted to lowercase. It is also not stated that ignored values (a client `price` next to a `menu_item_id`, a `total` next to `items`) are removed before hashing, or that an omitted quantity equals `quantity: 1`.
   **Why it matters:** A retry that differs only in these points would get `422 IDEMPOTENCY_KEY_REUSED` instead of a replay.
   **Suggested fix:** List the normalisation steps before the hash: lowercase ids, defaults filled in, ignored fields removed, blank text as `null`.

10. **Severity:** Minor
    **Where:** Part 3, `OffersService.cancelPending(tx, orderId)`
    **Problem:** The contract says only "Pending offer → CANCELLED". It does not say whether `responded_at` is set, or whether a pending offer whose `expires_at` has already passed is also cancelled.
    **Why it matters:** Accept, expiry and decline in Section 7 work on the same rows. An unset `responded_at` would differ from the accept and expiry updates in §12.4 and §12.5.
    **Suggested fix:** Add both points to the contract, including which time `responded_at` uses.

11. **Severity:** Minor
    **Where:** Part 1 row 11, Part 2 "New: outside `orders`", "Tasks", "Batches"
    **Problem:** The ADR and `docs/walkthrough.md` are in the scope, the file list and (both) the definition of done, but no task or batch contains them. `jest.integration.config.mjs` (needed for the first race tests in B3) and the helpers in `test-rows.ts` are also in no task.
    **Why it matters:** Batches are planned and closed from the task table, so unlisted work has no owner and can be missed until the section is closed.
    **Suggested fix:** Add the ADR and walkthrough notes to 4.10 or a new task. Add the Jest configuration to 4.6 and the row helpers to 4.4 and 4.5.

## Decision concerns
- None

## Summary
Most of the section can be restated and built from the files: the status-change steps, visibility rules, idempotency flow, race expectations and batch order are clear, and I found no contradiction with the brief. The most important corrections are the missing `tx` parameter of `hasOpenOffer`, the unspecified source of customer, rider and restaurant data, the ETA and `is_late` of a PLACED order, and the undefined delivery bodies. The remaining points are contract details that a developer would otherwise have to guess.
