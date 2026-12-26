# Code review — docs/sections/07-dispatch.md — B6

## Checks run
- `npm run typecheck`: pass
- `npm run lint`: pass
- `npm run format:check`: pass
- `npm test`: pass (36 script tests; 27 suites / 735 unit tests)
- `npm run test:integration`: pass (36 suites / 666 tests, about 81 s, including the new `dispatch-sweepers.int-spec.ts`, D13 and `process-role.int-spec.ts`). Run once, so this says little about rare flakiness.
- `npm run check:migrations`: pass (the migrations match the schema)
- `npm run check:registry`: pass (all packages from registry.npmjs.org)
- Search of the diff for company-internal names, and of changed and new files for CRLF line endings: nothing found. No dependency, lock file or npm script changed.

## Findings
No findings.

What I checked specifically:

- **Task 7.9 (limit of 30 minutes):**
  - `cancelUnassigned()` locks the order, then checks status, rider and age again with the database time read after the lock. It then uses the same `apply()` as every other status change, so the lock order is order → offer → rider.
  - An open offer is cancelled in the same transaction, and a paid order becomes `REFUND_PENDING`.
  - The new system transition READY → CANCELLED does not let `cancelUnpaid()` cancel a READY order: `isWaitingForPayment()` now requires PLACED explicitly, and a test covers it.
  - The race against an accept is covered by D13 and by a test that holds the lock.
- **Task 7.10 (sweepers):**
  - Intervals, limits, age groups and order of steps match part 3 of the section file and master plan §12.7.
  - One failing order or offer is logged and does not stop the others. A shutdown stops the loops between items.
  - The sweepers end offers and cancel orders only through the existing locked transactions, so a sweeper that runs twice, or at the same time as a job, is safe.
- **`refundPending()`:**
  - Selection, update and events are in one transaction. `FOR UPDATE SKIP LOCKED` means it does not wait for a locked order row.
  - Its `UPDATE` does not repeat the condition on `payment_status`. This is safe, because the rows are already locked and were checked under that lock.
- **`rider:{id}:orders`:** it is replaced in one Redis transaction. It can overwrite an accept or delivery that happens between the read and the write. The next run repairs it, and part 4 already documents this as an accepted limit.
- **Idempotency keys:** cleanup uses the database clock and an indexed column. `claimKey()` already handles a key that is deleted during a request.
- **Tests:**
  - They cover both sides of every time limit, locked rows, a forced refund failure with rollback, a single free database connection, recovery without any jobs, and registration after Redis lost its data.
  - Other test apps run without the dispatch sweepers on purpose, so that a sweeper cannot hide a missing job. The new test file and `process-role.int-spec.ts` do run them.

## Summary
The batch does what tasks 7.9 and 7.10 ask, without unrequested features, and I found no conflict with the brief or the core design rules. All checks pass. **The batch is ready to commit.**
