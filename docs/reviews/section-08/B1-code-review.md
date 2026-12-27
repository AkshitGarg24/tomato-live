# Code review — docs/sections/08-tracking-eta.md — B1

Reviewed: the uncommitted changes for tasks 8.1 and 8.2. Nothing was staged.

**The working tree changed during the review.** Two files that were not in the first `git status` appeared while I was working: `apps/api/test/races/dispatch.race-spec.ts` and `docs/sections/07-dispatch.md`. I reviewed both. After they appeared I ran typecheck, lint and the dispatch race file again, but not the full integration suite or the format check.

## Checks run
- `npm run typecheck`: pass (also after the two late changes)
- `npm run lint`: pass (also after the two late changes)
- `npm run format:check`: pass (before the two late changes were seen)
- `npm test`: pass. 37 script tests; 27 suites with 768 unit tests
- `npm run test:integration`: pass. 38 suites, 689 tests, 99 s. The late race-test edit may not have been included in this run
- `npm run test:integration -w apps/api -- dispatch.race`: pass. 17 tests, with the edited D5 test
- Search of the full diff for company-internal names, and for CRLF line endings: none found. `package.json` and `package-lock.json` are unchanged

## Findings
1. **Severity:** Minor
   **Where:** `apps/api/test/integration/read-orders.int-spec.ts` ("comes from the position, before and after the pickup"), `apps/api/test/integration/rider-offers.int-spec.ts` ("calculates the ETA from the position of the rider"), `apps/api/test/unit/to-order-dto.spec.ts`
   **Problem:** No test shows that the speed of a ping reaches the ETA in the Order JSON. These tests use `speed: 0`, no speed, or `speed: null`, and all of them give the city speed of 20 km/h. The parts are tested separately: `eta.spec.ts` covers the speed calculation, and `nearby-riders.int-spec.ts` covers reading a speed of 6.2 from Redis.
   **Why it matters:** The code is correct today. If a later change dropped `speed` between `latestPositions()` and `etaOf()`, every test would still pass. Batches B3 and B4 build on this path.
   **Suggested fix:** In the first `read-orders` test, send one ping with a speed that changes the result, for example `speed: 10` (36 km/h, limited to 30), and check the exact `eta_seconds`.

2. **Severity:** Minor
   **Where:** `docs/PROGRESS.md`, change log entry "Section 8, batch B1"; `docs/sections/07-dispatch.md` line 565; `apps/api/test/races/dispatch.race-spec.ts`, test D5
   **Problem:** The batch removes an assertion from race test D5 (the second offer of a rider starts after the answer to the first) and changes the expected result in the closed Section 7 file. The B1 entry in `PROGRESS.md` mentions only the §23 log line. Neither file is in the file lists of 8.1 and 8.2.
   **Why it matters:** The removal is technically justified. `OffersService.create()` reads `clock_timestamp()` before the insert can wait on the unique index, so `created_at` can be slightly earlier than the `responded_at` of the previous offer. The rule itself is still protected by the index `offers_one_pending_per_rider`, and D5 still checks that a rider never sees more than one open offer. But a weaker race test for double assignment should be easy to trace, because judges may ask about it.
   **Suggested fix:** Add the D5 change and its reason to the B1 entry in `PROGRESS.md`, or commit it separately as `test(dispatch): ...`. Confirm that the owner has approved it.

## Points checked without a finding
- **ETA (8.1):** stages, constants, speed bounds, 60 s minimum, times without a position and smoothing match part 3 of the section file and §14.3. The first-stage formula gives the same values as before, so promises do not change. `smooth()` has no caller in the app yet, which is expected: the stream in B4 uses it.
- **Transactions (8.2):** Redis is read only after the commit, for reads, lists, status changes and accepts. Tests prove with `FOR UPDATE NOWAIT` that the order is not locked at that moment. Creating an order still builds its answer inside the transaction, without Redis.
- **Redis failures:** the position read is limited to 1 s, runs at the same time as the other work after the commit, and never makes a saved change fail. Tests cover a lost connection and a Redis that does not answer.
- **Lists:** one pipeline for all riders, each rider asked once, and no read for orders that have ended.
- **Contract and security:** field names and shapes are unchanged. `eta` now has a value where it was `null` with a rider, as decided in Q3. Access checks are unchanged. No secrets in code or logs.

## Summary
The batch does what tasks 8.1 and 8.2 say, and I found no blocker or major problem. It is ready to commit. The two minor points are a missing test for the speed in the Order JSON, and a missing record of the weakened D5 race test. Because files changed during the review, run the full integration suite and `npm run format:check` once more on the final state before the commit.
