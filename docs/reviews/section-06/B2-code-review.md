# Code review — docs/sections/06-locations.md — B2

Scope reviewed (uncommitted changes on `main`, nothing staged):
- `apps/api/src/modules/location/location.service.ts` (`findNearby()`, `NearbyRiders`, `MAX_SEARCH_LAT`)
- `apps/api/test/integration/nearby-riders.int-spec.ts` (new)
- `apps/api/test/integration/setup/test-redis.ts` (comment only)

## Checks run
- `npm run lint`: pass
- `npm run typecheck`: pass
- `npm run format:check`: pass
- `npm test`: pass (35 script tests; 725 unit tests in 25 suites)
- `npm run test:integration`: pass (479 tests in 27 suites, including `nearby-riders.int-spec.ts`)
- CRLF search in the new test file and the service: none found
- `git status` after the test runs: only the three files above are changed

## Findings
None.

What was checked:
- **Task 6.3 and the design (part 3):** the `GEOSEARCH` arguments, their order (`lng` before `lat`), and the unit (metres) match the design. The search reads `ZMSCORE` afterwards and drops riders with no last-seen time or 60 s of silence, using the existing `isOnline()` / `offlineLimit()`. No unrequested features.
- **`isComplete`:** it is calculated from the number of riders that Redis found, before silent riders are filtered out. Silent riders therefore cannot hide online ones from Section 7.
- **Concurrency:** `GEOSEARCH` and `ZMSCORE` are separate commands, as designed. A rider removed in between has no score and is left out. The clock is read after the replies, so the check does not use an outdated time. Postgres remains responsible for dispatch correctness.
- **Errors:** both Redis calls pass their errors on, so an outage does not look like "no riders". Tests cover a closed connection and a wrong key type.
- **Tests:** they cover the cases that part 5 lists for this file: order and distance, radius, silent riders, `isComplete` with exactly `count` riders and with one fewer, a larger `count`, empty results, latitude ±86, and longitude 180. The exact 60.000 s limit cannot be tested here with a running clock; the section file assigns it to the unit test `location.spec.ts`. The file uses its own Redis database number (4), so `flushdb()` does not affect other files.
- **Contract, security, independence:** no endpoint, response shape, dependency, configuration or lock file changes. The change contains no secrets and no company-internal references.

## Summary
The batch does what task 6.3 and the approved design describe, and the tests cover normal, edge and failure cases. All checks pass. **B2 is ready to commit.**
