# Code review — docs/sections/05-payments.md — B2

## Checks run
- `npm run typecheck`: pass
- `npm run lint`: pass
- `npm run format:check`: pass
- `npm test`: pass (25 script tests; 677 API unit tests in 24 suites)
- `npm run test:integration`: pass (427 tests in 22 suites, about 34 s; includes races P1–P5 with 50 rounds each and the new contract test). I ran it once, so this says nothing about rare flakiness.
- `npm run check:registry`: pass, every package comes from the public npm registry
- Search of the tracked diff for company-internal names, and of the changed files for CRLF: nothing found. I also saw no company resource when reading the new files.
- `git status` before and after: same file list

## Findings

No Blocker or Major findings.

1. **Severity:** Minor (process, not a code defect)
   **Where:** `apps/api/package.json` (`"express": "5.2.1"`) and Part 2 of `docs/sections/05-payments.md`
   **Problem:** The approved section plan said "No new npm package ... needed". This batch changes that sentence and declares `express` as a direct dependency. The section's notes do not record that the owner agreed.
   **Why it matters:** `CLAUDE.md` says not to add libraries beyond the plan's stack without asking. The technical choice is sound: `bootstrap.ts` imports `raw` from it at runtime, the version equals the one `@nestjs/platform-express` pins, and the lockfile gains no new package.
   **Suggested fix:** Confirm it with the owner and add one line to the B2 notes. No code change is needed.

## What I checked without finding a problem

- **Raw body:** The parser is mounted before the JSON parser, only for the webhook path, with a 1 MB limit and no decompression. The JSON parser then skips the request because its stream is finished. Nest's global validation pipe leaves a `Buffer` unchanged. A missing body becomes empty bytes.
- **Order of checks:** Header, time window, HMAC, then JSON. A forged request causes no query.
- **Exactly-once:** `INSERT ... ON CONFLICT DO NOTHING RETURNING`, the order lock, the order change, the payment row and `processed_at` share one transaction. All queries use `tx`, so one free connection is enough. Logs and metrics run after the transaction, so a repeated transaction is counted once.
- **Payment cases of §15.4:** All are handled. `refundLatePayment()` uses a guarded `UPDATE` and writes its event in the same transaction. The existing unique index `payments_one_succeeded_per_order` is a second protection.
- **Lock order:** Event, then order. Only webhooks lock events, as §12.4 states.
- **Contract:** Path, header, body and signed text match `docs/BRIEF.md`. Errors use the common format.
- **Tests:** They calculate signatures independently of `sign()`. They cover both outcomes of a waiting duplicate, both orders of payment and cancellation, rollback after a failed last write, a lock timeout followed by a resend, and unchanged tables after refused requests.
- **Logs:** Neither the signature nor the body is logged, and the logged order id is shortened to 100 characters.

## Summary
The batch does what tasks 5.3, 5.4 and 5.5 require, and I found no correctness, security or contract defect. **It is ready to commit** once the owner has confirmed the `express` dependency.

I could not verify one closing condition of the section file: that the code was broken on purpose (for example `SELECT` then `INSERT`) to show that the races detect it. That needs a code change, and nothing in the files records that it was done. Do it, or record its result, before B2 is closed.
