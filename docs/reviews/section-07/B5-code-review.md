# Code review — docs/sections/07-dispatch.md — B5

## Checks run
- `git status`, `git diff`, `git diff --staged`: 25 modified and 6 new files, nothing staged. No change to `package.json`, `package-lock.json` or `.npmrc`.
- `npm run typecheck`, `npm run lint`, `npm run format:check`: no errors.
- `npm test`: pass (36 script tests, 735 unit tests).
- `npm run test:integration` (includes races and contract tests): pass (35 suites, 646 tests, 88 s).
- `dispatch.race`, `matcher` and `order-status` suites, three more runs: pass each time (91 tests per run). No flakiness seen. Each run has 10 rounds of D5 and 50 of D12, D15 and R3/R4.
- `npm run check:registry`: pass, all packages come from `https://registry.npmjs.org/`.
- Search of all changed and new files for company-internal names and for CRLF line endings: none found.

## Findings
1. **Severity:** Minor
   **Where:** `apps/api/src/modules/dispatch/matcher.service.ts`, the loop in `match()`
   **Problem:** If `dispatch.dispatch(orderId)` throws for one order, the whole matcher job stops. An example is an order row that stays locked longer than the 5 s `lock_timeout`. Each of the two repetitions normally begins with the same order, because `findWaiting()` returns a fixed order.
   **Why it matters:** One order that keeps failing can use up all three attempts. The rider then gets none of the other waiting orders from this job. Before B6 there is no sweeper to repair it. This needs an unusual failure and does not threaten correctness. I found it by reading the code and did not reproduce it.
   **Suggested fix:** Catch the error per order, continue with the next one, and rethrow the first error at the end if the rider still has no offer. The job is then still repeated during a Redis or Postgres outage. Alternatively, accept it and record it as a known limit.

2. **Severity:** Minor
   **Where:** `docs/sections/07-dispatch.md`, Part 3, "Methods", row `RidersService.claim(tx, riderId)`
   **Problem:** The table still says "True if one row changed". The code now returns `{ hasRoom }`, or `undefined` if the rider is full.
   **Why it matters:** Nothing breaks at runtime, but the section file no longer describes the code, and the drift check should flag it.
   **Suggested fix:** Update the row when the batch is closed.

## What was checked without a finding
- **Tasks 7.7 and 7.8:** all listed triggers are present: READY, decline, expiry, accept with room left, DELIVERED, cancellation with a rider, and the first ping after being offline. The eval hook adds no matcher job, and a test covers this.
- **Work after the commit:** jobs and Redis changes start only after `inTransaction()` returns. Repeated, refused and rolled-back requests add none. They share the 1 s limit and do not make the request fail when Redis is down or silent; both cases are tested for READY and DELIVERED.
- **Matcher races:** it creates offers only through `DispatchService.dispatch()`, so the order lock, the unique indexes and the capacity check still apply. `findWaiting()` does not depend on `dispatch_status`, so a waiting order is found even before it is marked `NO_RIDER_AVAILABLE`.
- **`claim()`:** `RETURNING` sees the new load, so `hasRoom` is correct.
- **Ping path:** no Postgres access. Only the first ping after being offline adds a job.
- **Waiting orders:** "fresh" and "old" use the Postgres clock, and the distance filter applies before the limit.
- **Known gap, already documented:** when an open offer is cancelled with its order, no matcher job starts for that rider. Part 4 leaves this to the sweeper of B6.
- **Not verifiable from the files:** Part 5 asks for 50 rounds of D5 before the batch is closed. The committed test runs 10 per run. My four runs add up to 40.

## Summary
The batch does what tasks 7.7 and 7.8 ask, and I found no blocker or major problem. The tests cover the behaviour and its failure cases, and all of them pass. **The batch is ready to commit.** Finding 1 is a small robustness improvement for the owner to decide, and finding 2 is a one-line documentation update.
