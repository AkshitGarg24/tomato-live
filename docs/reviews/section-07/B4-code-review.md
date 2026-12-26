# Code review — docs/sections/07-dispatch.md — B4

## Checks run
- `npm run lint`: pass
- `npm run typecheck`: pass
- `npm run format:check`: pass
- `npm test`: pass (36 script tests, 735 unit tests)
- `npm run test:integration`: pass (34 suites, 608 tests, 60 s)
- `npm run test:integration -w apps/api -- dispatch.race offer-expiry rider-offers`, 3 more runs to look for flaky tests: pass each time (61 of 61). D3 and D11 run 50 rounds per run.
- `npm run check:registry`: pass. The batch adds no packages.
- CRLF check on the changes: none found.
- Search of the diff to tracked files for company-internal names: none found. I read the two new files in full, and they have none either.

## Findings
No Blocker, Major or Minor findings.

What I checked:
- **Transactions:** `decline()` and `expire()` lock the order first, then change the offer with a conditional `UPDATE` (`status = 'PENDING'` plus the `expires_at` condition). The order change and its event are in the same transaction. The rider row is not touched, so the lock order holds.
- **Time:** the decision, `responded_at`, `updated_at` and the event all use the one `clock_timestamp()` read after the lock. JavaScript dates drop microseconds. At the exact boundary this can only leave an offer PENDING while the rider gets `OFFER_EXPIRED`, which part 4 of the section file allows. An offer can't be both accepted and expired.
- **`expire()` reading without a lock:** safe, because an ended offer never becomes PENDING again. The conditional `UPDATE` after the lock decides.
- **Repetition:** a repeated decline or expiry writes nothing, sends no message and adds no job. Tests cover this, also after a cancellation.
- **Work after the commit:** the message and the dispatch job share the 1 s limit and can't fail the request. Tests cover a lost Redis connection and a Redis that does not answer.
- **Deduplication:** a decline while a dispatch job still runs keeps the newer job (`keepLastIfActive`).
- **Access:** the role and own-id checks match accept. Another rider's offer and an unknown offer get the same 404.
- **Accept after the refactoring:** same codes and same order of checks as before.
- **Worker only:** `ExpiryProcessor` is loaded only by `DispatchWorkerModule`, so an API-only process takes no expiry jobs.

Not part of this batch, according to the section file:
- The matcher job after a decline or expiry comes in 7.7 (B5).
- The sweeper for missed expiry jobs comes in 7.10 (B6). Until then, an offer whose expiry job is lost or runs too early stays PENDING and blocks its rider and order. The section file accepts this for missed jobs between B5 and B6, and nothing starts dispatch on the live server before B5.

I did not repeat the "broken on purpose" proof for D3 (accept without the check of `expires_at`), because I may not edit files. The section file requires it before the batch is closed, and its notes have no B4 entry yet.

## Summary
The batch does what task 7.6 asks: decline, the expiry job, and tests for both, including D3 and D11. I found no contract, concurrency, security or independence problems, and all checks pass. It is ready to commit once the D3 proof is done and recorded with the usual closing steps.
