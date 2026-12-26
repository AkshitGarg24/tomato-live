# Code review — docs/sections/07-dispatch.md — B3

## Checks run
- `npm run typecheck`: pass
- `npm run lint`: pass
- `npm run format:check`: pass
- `npm test`: pass (36 script tests, 735 unit tests)
- `npm run test:integration`: pass (33 suites, 582 tests, including races D1a, D1b, D1c, D2 and D9)
- `dispatch.race-spec.ts` and `rider-offers.int-spec.ts`, three more times: pass each time (35 of 35)
- Search for carriage returns in the diff, and for company names or tools in `apps/`, `package.json`, `package-lock.json` and `.npmrc`: nothing found. No dependency changed.

I did not break the code on purpose to see whether the races fail (the "Proof that the races find mistakes" table), because a reviewer may not edit files.

## Findings
1. **Severity:** Minor
   **Where:** apps/api/test/races/dispatch.race-spec.ts, test D9, last assertion `expect(new Set(results).size).toBe(2)`
   **Problem:** The test requires that the accept and the cancellation each win at least once in 50 rounds. That depends on timing. The head start of the accept begins at 0 ms and changes by 2 ms per round. If the accept already wins every round at 0 ms, the head start cannot go lower. If the accept needs more than about 100 ms of head start, it never wins.
   **Why it matters:** On a slow or heavily loaded CI machine, the test could fail although the code is correct. I did not see this in four runs.
   **Suggested fix:** Let the adjustment go negative, by delaying the accept instead of the cancellation, and use a larger first step that shrinks after each change of winner. Alternatively, force each order once with a held lock (`waitForLocks()` exists), and keep the random race without this assertion.

## What I checked without finding a problem
- **Transaction:** The order is locked first, then the time is read once from Postgres, and the offer is read again under the lock. The offer, order and rider are then changed in that order, each with a guarded `UPDATE`. A full rider rolls everything back, and the offer stays PENDING.
- **Time precision:** Both times are cut to milliseconds in JavaScript, while Postgres stores microseconds. An offer that is already over cannot be accepted because of this.
- **Error codes and response:** They match master plan §11.9 and §12.4. A late accept gets `OFFER_EXPIRED`, whether or not the offer is already marked EXPIRED. The path matches the brief.
- **Repetition:** A repeated accept returns 200 with the current order. It writes no event, sends no message, and does not put a delivered order back into `rider:{id}:orders`.
- **Access:** The rider id must equal the id in the token, and the offer is searched by id and rider. A foreign offer and an unknown offer get the same 404. An admin gets 403.
- **After the commit:** Redis work starts only after the commit, shares the 1 s limit, and never fails the request. This is tested with a lost connection and with a Redis that does not answer.
- **Fake Redis in the unit tests:** The client is a real one that is already closed. From BullMQ's source, it is recognised as a Redis client, and a closed client is refused instead of being connected again.
- **Scope:** The matcher after an accept (7.7), the removal from `rider:{id}:orders` (7.8), and the time-to-assign metric (7.11) are missing here, as the section file plans.

## Summary
The accept transaction does what task 7.5 asks, follows the core design rules, and its tests cover the failure cases and the races. There are no blockers or major findings, only one minor risk of an unstable test. The batch is ready to commit; the proof by breaking the code should still be recorded in the section notes when the batch is closed.
