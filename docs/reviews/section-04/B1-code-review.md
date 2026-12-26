# Code review — docs/sections/04-orders.md — B1

## Checks run
- `npm run lint`: pass
- `npm run typecheck`: pass
- `npm run format:check`: pass
- `npm test`: pass (24 script tests; 342 unit tests in 19 suites)
- `npm run test:integration`: pass (254 tests in 14 suites, including `transaction.int-spec.ts` and the four index tests)
- `npm run check:migrations`: pass (migrations match the schema)
- `npm run check:registry`: pass (all packages come from the public npm registry)
- Search of the changed and new files for company-internal names, and for CRLF line endings: nothing found. `package-lock.json` and the package files are unchanged.

## Findings
1. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/src/database/unavailable.ts:12-16` and `:33-36`, used in `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/src/common/filters/api-exception.filter.ts:58`
   **Problem:** `isDatabaseUnavailable()` walks the whole `cause` chain and accepts generic Node codes (`ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`, ...). It does not check that the error came from Postgres. A failed `fetch()` has the same shape: I confirmed that `fetch` to a closed port gives an error whose `cause.code` is `ECONNREFUSED`. The global filter would answer such an error with "The database is busy or not reachable. Nothing was saved, so you can try again."
   **Why it matters:** The current code does not trigger this. The only other network client is Redis, and its offline queue is disabled, so I expect its command errors to carry no such code (read from the config, not tested with this exact setup). It becomes wrong when Section 9 adds OpenAI, or with any other outgoing call whose error is not caught. The message would name the wrong system, and "Nothing was saved" could be false if Postgres had already committed.
   **Suggested fix:** Either mark connection errors where they occur (for example, wrap pool connection errors in an own error class), or state in the comment that errors of other network clients must be caught before they reach the filter. This can wait until Section 9, but should be recorded.

2. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/src/database/schema/orders.ts:132` and `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/src/database/migrations/0005_order_lists.sql:1`
   **Problem:** `order_items.position` is described as "the line number within the order, from 1", but Postgres only enforces `NOT NULL`. Two lines of one order can have the same position, and 0 or negative values are accepted. The neighbouring columns `quantity` and `unit_price_paise` do have CHECK constraints.
   **Why it matters:** If B2 writes wrong positions, the line order in the Order JSON becomes undefined without any error. Money and status are not affected. The section plan does not ask for a constraint, so this is an improvement and not a missing requirement.
   **Suggested fix:** Consider `UNIQUE (order_id, position)` and `CHECK (position > 0)` in this migration, before it is committed. The unique index starts with `order_id`, so it could replace the existing index `order_items_order`.

Points I checked that need no change:
- **`inTransaction()`**:
  - It runs the work at most 4 times, and repeats only for `40P01` and `40001`.
  - It returns the connection on every path, and closes it when a query or the rollback got no answer.
  - Drizzle's own `transaction()` really does leak the connection when `BEGIN` fails, as the comment says.
  - The tests cover a real deadlock, a real lock timeout, an exhausted pool and a lost connection.
- **Migration:** `ADD COLUMN ... NOT NULL` without a default fails if `order_items` already has rows. No endpoint has created orders so far, so this is safe unless rows were inserted by hand.
- **Changed test in `providers.int-spec.ts`:** it now uses `pg_sleep` because the new 5 s lock limit would fire first. It still proves the rollback after a statement timeout.
- **`parseNewOrder()`:** it matches the body table in part 4 and the limits in §11.3. Error fields use the canonical names.
- **Price, distance and ETA:** they match §11.3, §14.3 and the example in part 3.

## Summary
The batch does what tasks 4.1, 4.2 and 4.3 describe. I found no contract deviation, no unrequested feature and no correctness bug, and all checks pass. **The batch is ready to commit.** Both findings are minor; finding 2 is cheapest to decide now, because the migration is not committed yet.
