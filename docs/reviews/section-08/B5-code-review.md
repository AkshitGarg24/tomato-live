# Code review — docs/sections/08-tracking-eta.md — B5

## Checks run
- `git status`, `git diff`, `git diff --staged`: 7 modified files, nothing staged.
- `npm run lint`, `npm run typecheck`, `npm run format:check`: pass.
- `npm test`: pass (38 script tests, 790 API unit tests).
- `npm run test:integration -- tracking.race dispatch.contract`: pass (6 of 6). T2 printed accepts of 80 ms (median) and 120 ms (slowest).
- `npm run test:integration` (full suite): **fail**, 765 of 766 passed. `tracking.int-spec.ts` › "the regular check › finds changes without a message" failed. That file is not changed in this batch. Run alone four more times, it passed each time (49 of 49), so the failure is intermittent. See finding 1.
- `npm run check:registry`: pass. A search of the diff for company names and tools found nothing.
- `git diff --check` and `git ls-files --eol -m`: pass, all changed files have LF.
- ETA assertions of the contract test: the eval hook places the actors at random, so I simulated 5 million random placements outside the repository, with a flat-map approximation of the ETA formula. `etas[1] < etas[0]` and `etas[2] < etas[1]` held in every one. These assertions should not be flaky.
- Not run: the smoke check against the live server, and the live checks done by hand.

## Findings
1. **Severity:** Minor (existing test, outside this diff, but it blocks "full suite green")
   **Where:** `apps/api/test/integration/tracking.int-spec.ts:745-763`
   **Problem:** The test sets the order to `PICKED_UP` with one statement and adds the `STATUS_CHANGED` row with a second one, without a transaction. The check runs every 50 ms in this test. If it reads between the two statements, it sees the new stage without the event and sends `eta` before `status`. The failed run received exactly this: `snapshot, eta, status, status, end`. The `DELIVERED` step has the same gap, where `end` could come without its `status`. I derived the cause from the code and the received order; I did not reproduce it on purpose.
   **Why it matters:** The full suite, and so CI, can fail at random. The application code is not affected, because it writes the status and its event in one transaction.
   **Suggested fix:** Write the `UPDATE` and the event in one transaction in this test, for both steps. The outage test at about line 853 uses the same pattern and should get the same change, although its assertions are looser.

2. **Severity:** Minor
   **Where:** `apps/api/test/races/tracking.race-spec.ts:19-20` (`MANY_STREAMS_ROUNDS = 10`)
   **Problem:** The definition of done says "race tests pass 50 times each". T2 runs only 10 rounds. The code comment gives the reason (100 connections per round), but the section file does not record the exception.
   **Why it matters:** The definition of done cannot be ticked as written, and the drift check would find the difference.
   **Suggested fix:** Either run 50 rounds (both test files together took about 17 s with 10), or let the owner accept 10 rounds and record it in the section file.

3. **Severity:** Minor
   **Where:** `scripts/smoke.test.mjs`, `beforeEach`
   **Problem:** The diff adds `offers = [];` although the same line already stands two lines below.
   **Why it matters:** No effect on the tests, only a leftover line.
   **Suggested fix:** Remove one of the two.

## Summary
The batch does what tasks 8.9 and 8.10 ask in code, tests and documentation, and I found no blocker and no contract, security or independence problem. T2 checks the event order in all 100 streams and the limit of 3 reads. T3 uses two apps with separate connections, and the smoke test proves that missing, held-back and never-ending streams are detected.

The changed code is ready to commit. Before the batch is closed, fix the intermittent test of finding 1 and decide on the number of rounds in finding 2. The live smoke run and the live checks by hand are still open.
