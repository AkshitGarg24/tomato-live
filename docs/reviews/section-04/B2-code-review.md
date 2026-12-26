# Code review — docs/sections/04-orders.md — B2

Scope: tasks 4.4 (`POST /api/orders` without the key) and 4.5 (`GET /api/orders/:id`, both lists, visibility per role). All changes are unstaged or untracked; nothing is staged.

## Checks run
- `npm run lint`: pass
- `npm run typecheck`: pass
- `npm run format:check`: pass
- `npm test`: pass (24 script tests; 20 suites / 362 unit tests)
- `npm run test:integration`: pass (16 suites / 292 tests, about 33 s)
- `npm run check:registry`: pass. `package-lock.json` and `.npmrc` are unchanged.
- Search for CRLF files and company-internal names in the changed files: no CRLF. The only name match is the existing independence rule in `docs/PROGRESS.md`, which is not part of this diff.

## Findings
1. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/test/integration/create-order.int-spec.ts`, `expectRefused` and all tests that use it
   **Problem:** No test proves that creating an order is atomic. Every refused request fails before the first `INSERT` in `CreateOrderService.insert()` (validation, restaurant, menu, position, price limit). The "nothing was saved" check would therefore also pass if the order, its lines and its event were written without a transaction. `withOneConnection` does not cover this either: it detects a query that needs a second connection, not a missing transaction.
   **Why it matters:** "Saves everything together, or nothing" is a core design rule and the documented contract of `create()`. A later refactor, for example adding the idempotency key in B3, could break it without a failing test. The code itself is correct today: all writes use `tx`.
   **Suggested fix:** Add one test in which a write after the order `INSERT` fails, for example by making the `order_events` insert fail. Expect a 500 and unchanged counts of `orders`, `order_items` and `order_events`.

No Blocker or Major findings.

**Reminder, not a finding:** `POST /api/orders` ignores the `Idempotency-Key` header without a warning. This is planned (task 4.6, batch B3), and the section file forbids pushing B2 to `main` before B3 is finished. The work is on `main`, so commit it locally but do not push it.

What I checked without finding a problem:
- **Contract:** `id`, `status` and `total` are at the top level of the Order JSON, and the fields match §10.5. Error codes and status codes match §10.4 and §11.3.
- **Prices:** menu prices come only from the database. Items of another restaurant and unavailable items are refused, each listed once with its reason. The largest possible total fits the integer column.
- **Visibility:** foreign and missing orders give the same 404. A restaurant token without a restaurant sees nothing. An offer that has expired but is still `PENDING` no longer gives access. A foreign cursor behaves like an unknown one.
- **Transactions and time:** all queries inside a transaction use `tx`. `GET` requests read one read-only `REPEATABLE READ` snapshot. Order, event and promise use one `clock_timestamp()` value.
- **Paging:** the sort and the cursor both use `(created_at, id)`, so equal times are safe. Items and events of a page are read with one query each.
- **Scope:** no unrequested features. The changes to the master plan only describe the `status` filter, the order list of a restaurant and `details.items`.

## Summary
The batch does what tasks 4.4 and 4.5 ask, follows the core design rules, and all checks pass. **It is ready to commit, but must not be pushed before B3.** The one minor finding is a missing rollback test; it is best added before or together with B3, which changes the same transaction.
