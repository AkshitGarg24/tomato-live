# Code review — docs/sections/04-orders.md — B4

## Checks run
- `npm run typecheck`: pass
- `npm run lint`: pass
- `npm run format:check`: pass
- `npm test`: pass (24 script tests; 22 Jest suites, 533 tests)
- `npm run test:integration`: pass (19 suites, 352 tests, including races R1 to R6)
- `npm run check:registry`: pass; every package comes from the public npm registry
- `npm run check:migrations`: pass
- Line endings of the new files (`git ls-files --eol`): LF
- Company-internal names: a search of the diff of tracked files and a read of the new files found none. `package.json` and `package-lock.json` are unchanged.

## Findings

None. I found no Blocker, Major or Minor problem.

What I checked by reading the code:

- **Transition table (4.7):** `transitions.ts` matches master plan §9.3 and §9.4. The unit test compares all 144 combinations with a hand-written table that is not derived from the code.
- **Order of checks:** the 403 for the role comes before any database access. The order lock comes next, then visibility (404), then the transition checks, as in part 3 of the section file.
- **Concurrency:** the order row is locked first, and `clock_timestamp()` is read in a second query after the lock. The `UPDATE` also requires the old status. Side effects run in the order offer, then rider. Visibility is checked after the lock, so a rider who loses the order while waiting gets a 404; a test covers this.
- **Transaction:** order, offer, rider load, event and response use the same `tx`. Tests with only one free connection confirm that no second connection is needed. A failed rider release undoes the whole change, also tested.
- **Side effects:** the timestamps, `REFUND_PENDING`, `dispatch_status`, the default reason and keeping the accepted offer all match the plan. R5 and R6 prove that the rider is released exactly once.
- **Request body:** `to`, lowercase values, `null`, arrays, a missing body and broken Unicode are handled and tested.
- **API documentation:** the four 409 errors share one status. The installed `@nestjs/swagger` joins their descriptions, so none is lost in `/docs`.
- **Deferred parts:** the returned *change* object, `acceptPaid`, `cancelUnpaid` and R7 are not in this batch. The section file assigns them to B5, so this is not a gap.

## Summary
The batch does what tasks 4.7 and 4.8 ask, and follows the brief and the design rules in `CLAUDE.md`. The tests cover the success paths, every documented 409 error, rollback and the planned races, and all checks pass. **The batch is ready to commit.**
