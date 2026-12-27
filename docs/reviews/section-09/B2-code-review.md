# Code review — docs/sections/09-ai-support.md — B2

## Checks run
- `npm run lint`: pass
- `npm run typecheck`: pass
- `npm run format:check`: pass
- `npm test`: pass (38 script tests, 819 unit tests)
- `npm run test:integration`: pass (44 suites, 815 tests, including the new stream and `GET /api/admin/delays` tests)
- `npm run check:registry`: pass, every package comes from the public npm registry
- `npm run check:migrations`: pass, the migrations match the schema
- Search of the diff for company-internal names and CRLF line endings, plus reading the two new files: nothing found
- Edge values of `since`, run through a copy of the validator's regex and `isISO8601`, then the resulting timestamp through a read-only `SELECT` in the local Postgres: one accepted value is refused by Postgres (finding 1)

## Findings
1. **Severity:** Minor
   **Where:** `apps/api/src/modules/admin/delays.dto.ts`, `isTimeWithZone`; used in `delays.service.ts`, `list()` (`new Date(since)`)
   **Problem:** The validator checks the text, but not the resulting UTC time. `since=9999-12-31T23:59:59-23:00` passes. In UTC it falls in the year 10000, so `toISOString()`, which Drizzle uses for this column, gives `+010000-01-01T22:59:59.000Z`. Postgres refuses that text with "time zone displacement out of range".
   **Why it matters:** The endpoint would answer 500 `INTERNAL_ERROR` instead of 400 `VALIDATION_FAILED` for invalid client input. I confirmed the validator result and the Postgres error separately, and derived the 500 from the exception filter; I did not send the HTTP request. The impact is small: only admins can call this, and only with a time at the very end of the year 9999.
   **Suggested fix:** In the validator, also require that the UTC year of the parsed date is at most 9999. Add this value to the `refuses %s = %j` test cases.

## What I checked without a finding
- **Task 9.4:** `DELAYED` becomes `delay` with the id of the timeline row. Only `reason_code` is taken from the payload. Live delivery, replay with `Last-Event-ID` before the snapshot, and the order of events are tested. The stream test sets the periodic check to 10 minutes, so it does depend on the published message.
- **Task 9.5, access and shape:** The admin role is enforced on the controller, and the other three roles are tested for 403. The response fields match the section file and master plan §11.13.
- **Task 9.5, queries:** The counts and the page are read in one read-only snapshot, and the default period and the minutes use the database clock. Paging is stable for equal creation times, and for a cursor order that has lost its reason. All values are bound parameters.
- **Module dependencies:** `tracking.dto.ts` and `delays.dto.ts` import only the constants and types of `delay-classifier.ts`, which does not import `orders`. There is no import circle.
- **Scope:** No unrequested features. The README and plan changes match the code.

## Summary
The batch does what tasks 9.4 and 9.5 ask, and the tests cover the main behaviour and the failure cases. I found no blocker or major problem, and one minor input-validation gap. The batch is ready to commit; the fix for finding 1 is small and can be made before the commit if the owner wants it.
