# Code review — docs/sections/02-database-schema.md — B2

## Checks run
- `npm run lint`: pass
- `npm run typecheck`: pass
- `npm run format:check`: pass
- `npm test`: pass (12 script tests, 97 unit tests)
- `npm run test:integration`: pass (9 suites, 92 tests, one run). This includes the new orders, offers and payments suites, and the migration test that now checks for exactly 12 tables.
- `npm run check:registry`: pass
- Read by hand: the migrations `0001`–`0003` match the TypeScript schema and master plan §8.2. The journal order and the snapshot chain are consistent. I did not run `drizzle-kit generate`, because it can write files.
- Searched `apps/api/src` and `apps/api/test` for CRLF line endings, and the repository for company-internal references (`CLAUDE.md` excluded). None found.

## Findings

No Blocker or Major findings. The three below are optional hardening. None of them is required by the section file.

1. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/test/integration/schema-offers.int-spec.ts:112`
   **Problem:** The concurrent test covers only 20 riders competing for one order (`offers_one_pending_per_order`). `offers_one_pending_per_rider` is tested only one insert after another.
   **Why it matters:** Master plan §12.6 says the common race is the other one: dispatch jobs for different orders choose the same nearest rider. The index does enforce this, so it is a gap in the proof, not a bug. The app pool also has at most 10 connections, so at most 10 of the 20 inserts run at the same moment.
   **Suggested fix:** Add the mirrored test: 20 orders, one rider, inserts started together, exactly one row returned. Alternatively, leave it to the Section 7 race tests and note that.

2. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/src/database/schema/orders.ts:85` (`orders_total_is_sum`)
   **Problem:** The check only proves that the sum is correct. A negative `subtotal_paise` or `delivery_fee_paise` is accepted, for example -100 + 4000 = 3900.
   **Why it matters:** A calculation error in Section 4 could store a negative amount. Item prices and quantities already have positive checks, but the order amounts do not.
   **Suggested fix:** Ask the owner whether to add `subtotal_paise > 0 AND delivery_fee_paise >= 0`. It is not in the approved list. It is simplest before this migration reaches `main`, because later it needs a new migration.

3. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/src/database/schema/support.ts:31`
   **Problem:** `mode` and `fallback_reason` are checked separately. Postgres accepts `mode = 'llm'` with a fallback reason, and `mode = 'fallback'` without one.
   **Why it matters:** The code comment says the reason is null when the model's answer was used, but nothing enforces it. A contradictory row would make the AI audit trail less reliable.
   **Suggested fix:** Ask the owner whether to add `CHECK ((mode = 'fallback') = (fallback_reason IS NOT NULL))`, or let the Section 9 code and tests guarantee it.

## Summary
The batch does what tasks 2.4, 2.5 and 2.6 say. The tables, constraints and indexes match master plan §8.2 and the approved additions, and the tests check which Postgres rule rejects each invalid row. I found no contract, security, independence or cross-platform problems. **The batch is ready to commit.** Decide on findings 2 and 3 first, because they would change migrations that must not be edited once they are on `main`.
