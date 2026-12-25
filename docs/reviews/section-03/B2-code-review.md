# Code review — docs/sections/03-auth-eval.md — B2

## Checks run
- `npm run lint`: pass
- `npm run typecheck`: pass
- `npm run format:check`: pass
- `npm test`: pass (18 script tests; 12 suites, 166 unit tests)
- `npm run test:integration`: pass (12 suites, 203 tests)
- `npm run check:migrations`: pass (the migrations match the schema)
- `npm run check:registry`: pass (every package comes from the public npm registry)
- Search of the changed and new files for CRLF line endings and for the company-internal names `expedia` and `tarmac`: nothing found. `package-lock.json` is unchanged.
- Read-only Node script against the built DTO and the Drizzle query builder, without a database: confirms the cause of finding 1.

## Findings
1. **Severity:** Major
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/src/modules/admin/admin.dto.ts:20-24` (`NewRiderDto.capacity`), used by `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/src/modules/riders/riders.service.ts:9`
   **Problem:** `POST /api/admin/users` with `{"role": "rider", "rider": {"capacity": null}, ...}` passes validation, because `@IsOptional()` skips all checks for `null` as well as for a missing value. The service then inserts the `null`. Drizzle uses the column default only for `undefined`, so it sends an explicit `NULL` to a `NOT NULL` column.
   I confirmed that validation returns no errors and that the generated SQL is `values ($1, $2, default, default)` with the parameters `['x', null]`. I did not send the full HTTP request.
   **Why it matters:** Postgres will reject the insert, so invalid input gets a 500 instead of a 400 (or the default of 2). The transaction rolls back, so no half-created user remains. The tests cover a missing capacity, `{}`, 0, 6 and 1.5, but not `null`.
   **Suggested fix:** Refuse `null` with a 400, as `is_available` already does: remove `@IsOptional()` and give the field a default (`capacity: number = 2`), or use `@ValidateIf((_, value) => value !== undefined)`. Alternatively, treat `null` as "use the default" in the service. Add a `{ capacity: null }` test case.

No other findings. These points were checked and are correct:
- **3.3 list:** The position is (distance, id), so equal distances neither repeat nor skip a restaurant across pages. The radius filter uses the unrounded distance.
- **3.3 menu item:** The order of checks is 403, then 400, then 404. A foreign and a missing restaurant get the same answer. Prices convert exactly to paise.
- **3.4:** The password is hashed before the transaction. `ON CONFLICT DO NOTHING` handles duplicate emails. Each table is written through the service of its own module. Only an admin can call the endpoint.
- **3.5:** Creation is safe when two programs run in parallel. An existing admin is not changed and another account is never promoted. Setting only one variable stops the program before the database changes. Error messages contain neither the password nor its hash.
- **Contract:** The batch changes no path or shape that is fixed in `docs/BRIEF.md`.

## Summary
The batch does what tasks 3.3, 3.4 and 3.5 describe, and all checks pass. **It is not quite ready to commit:** finding 1 should be fixed first, with a test. It is a small, local change, and nothing else blocks the commit.
