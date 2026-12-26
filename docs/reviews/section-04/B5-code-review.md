# Code review — docs/sections/04-orders.md — B5

## Checks run
- `npm run typecheck`: pass, no errors
- `npm run lint`: pass, no errors or warnings
- `npm test`: pass (24 script tests; 22 suites, 534 unit tests)
- `npm run test:integration` (includes the race tests, with R7 at the file's `ROUNDS` setting): pass (19 suites, 363 tests)
- `git diff --check` and `git ls-files --eol -m`: pass, no whitespace errors, all changed files LF

## Findings
None.

What I checked against task 4.9, parts 3 to 5 of the section file, and master plan §9.2, §9.3 and §15.4:

- **`acceptPaid`:** it runs in the caller's transaction and only uses `tx`. It throws for any order that is not PLACED and unpaid, sets `payment_status`, `accepted_at` and `status` in one guarded `UPDATE`, and writes `PAYMENT_SUCCEEDED` before `STATUS_CHANGED`. The tests cover refused states and a rollback when the caller's later work fails.
- **`cancelUnpaid`:** status, payment and age are checked after the row lock, with the database time read after the lock. No process clock is involved. A payment that commits while it waits is respected; a test forces exactly this order.
- **Existing endpoint:** requests still go through `checkTransition()`, which accepts only user roles. `ACCEPTED` therefore stays unreachable by request, and setting `paymentStatus: 'SUCCEEDED'` in `columnsOf()` cannot mark an unpaid order as paid through the API.
- **Lock order and side effects:** order, then offer, then rider is unchanged. The returned change contains the updated order, `from`, `to`, the event ids in order and the released rider, as part 3 requires.
- **Tests:** the timeout test uses a non-default setting (10 minutes, orders of 9 and 11 minutes), so it proves that the setting is read. The case "ACCEPTED again gives 200" now uses `acceptPaid`, as the B4 notes asked. Both methods are also tested with one free connection.
- **Independence and security:** no new dependency, URL, credential or company-internal reference in the change.

Not proven by the tests: R7 does not check that both outcomes occur across its rounds. This is not a gap in coverage, because separate tests cover a payment that commits first and an order that is already cancelled.

## Summary
The batch does what task 4.9 describes, with no missing parts and no unrequested features. Transaction boundaries, the clock rule and the lock order follow `CLAUDE.md`, and all checks pass. The batch is ready to commit.

Main files: `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/src/modules/orders/order-status.service.ts`, `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/test/integration/order-status.int-spec.ts`, `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/test/races/orders.race-spec.ts`
