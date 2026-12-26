# Code review — docs/sections/04-orders.md — B6

## Checks run
- `npm test`: pass. Script tests 25/25 (including the new smoke tests); API unit tests 534/534 in 22 suites.
- `npm run test:integration`: pass. 363/363 in 19 suites. This includes races R1 to R7, which the code runs 50 rounds each.
- `npm run lint`, `npm run typecheck`, `npm run format:check`: pass.
- `npm run check:registry`: pass, every package comes from the public npm registry.
- `git diff --check` and a search for CR characters in the changed scripts and new docs: clean.
- Search for company-internal names in the scripts, `README.md`, `docs/deployment.md`, the new docs, `package-lock.json` and `.npmrc`: none found.
- **Not run:**
  - `npm run smoke` against a real server, because it writes test users and an order to that server's database. The new check has only been seen passing against the fake server in `smoke.test.mjs`.
  - Coverage of `src/modules/orders/`.

## Findings
1. **Severity:** Minor
   **Where:** `docs/walkthrough.md`, "How are illegal status changes rejected?", the four bullets
   **Problem:** Two statements do not match the code.
   - "Requesting the status that the order already has gets `200`" is wrong for PLACED. `checkTransition()` returns `INVALID_TRANSITION` for every request for PLACED, also on a PLACED order. Master plan §9.3 rule 2 and `order-status.int-spec.ts` say the same.
   - "An illegal change gets `409 INVALID_TRANSITION`" leaves out `409 CANCELLATION_NOT_ALLOWED`, which a customer or restaurant gets for cancelling too late. That error has no `allowed` list.

   **Why it matters:** These notes are meant for the judge walkthrough. A judge who tries PLACED on a new order, or cancels a READY order as the customer, sees a different result from the one described.
   **Suggested fix:** Add "except PLACED, which is always `409 INVALID_TRANSITION`" to the last bullet, and add a bullet for `409 CANCELLATION_NOT_ALLOWED`.

2. **Severity:** Minor
   **Where:** `docs/walkthrough.md`, same answer, first paragraph ("all read this table, so they cannot disagree")
   **Problem:** The claim is too strong. In `transitions.ts`, `mayRequest()` has fixed rules for PLACED and for ACCEPTED (restaurant and admin). `checkTransition()` has fixed rules for PLACED and for PLACED → ACCEPTED (`PAYMENT_REQUIRED`). None of these come from `TRANSITIONS`.
   **Why it matters:** The walkthrough opens this file, and the exceptions are visible directly below the table. The code is correct; only the explanation is inaccurate.
   **Suggested fix:** Say that the table holds all legal changes, and that two special cases are written next to it: PLACED can never be requested, and ACCEPTED can be requested but only a payment sets it. The 144-case test covers both.

## Summary
There are no blockers or major findings. The smoke check covers every step listed under "Live checks" in the section file. Its tests break most of those steps one by one and check that the failing step is named, and tokens stay hidden in error output. The README commands match the API, the ADR has all parts that §19.5 asks for, and its claims match the code and the race tests.

The batch is ready to commit once the two sentences in `docs/walkthrough.md` are corrected. The live part of task 4.10 is still open: run `npm run smoke -- <live URL>` after the deploy, before the task is ticked.
