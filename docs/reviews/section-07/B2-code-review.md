# Code review — docs/sections/07-dispatch.md — B2

## Checks run
- `npm run typecheck`: pass
- `npm run lint`: pass
- `npm run format:check`: pass
- `npm test`: pass (36 script tests, 735 unit tests)
- `npm run test:integration`: pass (33 suites, 557 tests, 58 s). Includes `dispatch.int-spec.ts`, `rider-offers.int-spec.ts` and races D4, D10 (60 and 250 riders) and D14, 50 rounds each
- `npm run check:registry`: pass. `package-lock.json` is unchanged
- Search for company-internal names in `apps/`, `scripts/`, `package-lock.json` and `.npmrc`: nothing found
- Search for CR line endings in the new files: nothing found

I did not break the code on purpose to see whether the races fail (the "proof" table for D4 and D10), because I may not edit files.

## Findings

No Blocker or Major findings.

1. **Severity:** Minor
   **Where:** `apps/api/test/integration/dispatch.int-spec.ts:477-498` ("a running worker takes the job and creates the offer")
   **Problem:** `worker.close()` runs only if everything before it succeeds. If `waitUntil()` throws after 5 s, the worker and its Postgres and Redis connections stay open. `jobs.int-spec.ts` avoids this by registering each worker in a list.
   **Why it matters:** One failing assertion can also leave open handles, and a worker that still takes jobs from Redis database 8. The real failure is then harder to see.
   **Suggested fix:** Put the work in `try { … } finally { await worker.close(); }`, or close the worker in an `afterEach`.

2. **Severity:** Minor
   **Where:** `OffersService.create()` in `apps/api/src/modules/dispatch/offers.service.ts`, and the new "Deadlocks" paragraph in `docs/sections/07-dispatch.md`
   **Problem:** The section file now says that two transactions which each deleted an offer of a full rider can deadlock, and that `inTransaction()` repeats one of them. From reading the code this is correct: the failed query is a `DrizzleQueryError` with code `40P01`, which `canRepeat()` accepts. No test in this batch produces this case through the dispatch code.
   **Why it matters:** It is the only known deadlock in dispatch, and its recovery rests on reasoning only. A later change to the error handling or to `create()` could turn it into a failed job without a test noticing.
   **Suggested fix:** Add one test with two orders and two riders who become full after the search, tried in opposite order. Check that both dispatches finish without an error. Or record in the notes that only the general retry of `inTransaction()` covers it.

## What I checked without finding a problem
- **Task 7.3:**
  - The order is locked first, and its state is checked again after the lock.
  - Offers use `ON CONFLICT DO NOTHING RETURNING`, with one `clock_timestamp()` for both times.
  - The capacity is checked in a new statement after the `INSERT`. The test that holds an accept open while the `INSERT` waits really covers this race.
  - There are 4 searches at most, and only one `DISPATCH_NO_RIDER` event.
  - The event row is in the same transaction. Messages and the expiry job follow after the commit, with a shared limit of 1 s.
- **Task 7.4:**
  - Fields and shape match the brief and §11.8.
  - A rider sees only their own offers, and another id gets 404. An admin gets 404 for an unknown rider. Customers and restaurants get 403.
  - Offers whose time is over are left out by the clock of Postgres.
- **Connections:** no query inside the transaction uses the pool, and a test with one free connection confirms it.
- **Privacy:** the message for the customer does not name the rider.
- **Modules:** there is no circle, and the API process loads no processor.
- **Shutdown:** the test limit was raised from 10 s to 12 s. This matches the section file and stays below the limit of 15 s.

## Summary
Tasks 7.3 and 7.4 are implemented as the section file describes, and all checks pass. I found no correctness, contract or security problem. The batch is ready to commit; both findings are about tests and can be fixed now or recorded. When closing the batch, record the clarification in master plan §12.3 (4 searches in total) in `docs/PROGRESS.md`, which is not changed yet.
