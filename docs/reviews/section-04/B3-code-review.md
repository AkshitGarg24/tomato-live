# Code review — docs/sections/04-orders.md — B3

## Checks run
- `npm run lint`: pass
- `npm run typecheck`: pass
- `npm run format:check`: pass
- `npm run check:registry`: pass, every package comes from the public npm registry. This batch does not change the lockfile.
- `npm test`: pass (24 script tests, 384 unit tests)
- `npm run test:integration`: pass (18 suites, 309 tests). This includes `idempotency.int-spec.ts` and races R1 and R2, 50 rounds each. Run once.

## Findings
1. **Severity:** Minor (optional hardening; no current code path triggers it)
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/src/modules/orders/idempotency.ts`, `claimKey()` (`return stored.responseBody as OrderDto`), and `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/src/modules/orders/create-order.service.ts`, `if (stored) return ...`
   **Problem:** `response_body` is nullable, and the cast hides that. If a committed key row had no response, `claimKey()` would return `null`. The caller would read that as "this request must create the order".
   **Why it matters:** The code would then create an order and overwrite the key row, instead of failing. Today the key and the response are written in one transaction, so such a row can only come from a later bug or a manual database change. In that case a duplicate order would be possible without any error.
   **Suggested fix:** Throw an error when the row exists but `responseBody` is `null`. Alternatively, leave it and rely on the transaction.

No Blocker or Major findings.

**What I checked by reading the code:**
- **Task and contract:** The behaviour matches master plan §9.5 and the section file: optional key, 1–255 characters, replay with `201` and `Idempotent-Replayed: true`, `422 IDEMPOTENCY_KEY_REUSED` for another body, and keys per user. I found no conflict with `docs/BRIEF.md` and no unrequested features. Exposing the replay header through CORS is a small, sensible addition.
- **Concurrency:** The primary key `(user_id, key)` and `INSERT ... ON CONFLICT DO NOTHING RETURNING` decide the winner. A parallel `INSERT` waits for the first transaction. The `SELECT` after it then sees the committed row, because the transaction uses the default READ COMMITTED isolation.
- **Transaction boundary:** The key, order, lines, event and stored response commit or roll back together. All queries inside the transaction use `tx`, and a test with only one free connection covers this. The work has no effects outside Postgres, so repeating it after a deadlock is safe.
- **Replay body:** The column is `json`, not `jsonb`, so the key order is kept. The tests compare the raw response text.
- **Tests:** They cover the failure cases: a refused request, a failed last write, a waiting request after commit and after rollback, the 5-second lock limit (`503`), and a key deleted during the request.
- **Security, independence, cross-platform:** The key is scoped to the user of the token, and queries are parameterised. The change contains no secrets and no company-internal resources. The changed files have LF line endings, and the import paths match the file names.

## Summary
The batch does what task 4.6 asks, and its tests prove the main behaviour, the failure cases and the races. All checks pass. **The batch is ready to commit**; the only finding is optional hardening.
