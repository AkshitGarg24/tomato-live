# Code review — docs/sections/06-locations.md — B1

## Checks run
- `npm run typecheck`: pass
- `npm run lint`: pass
- `npm run format:check`: pass
- `npm test`: pass (35 script tests; 25 suites / 725 unit tests, including `location.spec.ts` and the unchanged `public-routes.spec.ts`)
- `npm run test:integration`: pass (26 suites / 465 tests, 34 s, including `location.int-spec.ts`, race L3 with 50 rounds, and `location.contract-spec.ts`)
- CRLF scan of all changed and new files: none found
- Scan of the changed and new files for company-internal names: none found. `package.json`, `package-lock.json` and config files are not changed in this batch.
- `git status` after the checks: the same 16 files as before

I read the installed `ioredis` 6.2.0 pipeline and transaction code to check the error handling. I did not measure coverage, and I did not run any mutation of the code.

## Findings
1. **Severity:** Minor
   **Where:** `apps/api/src/modules/location/location.service.ts`, `putOnline()`. The gap is in the tests `location.int-spec.ts` and `eval-actors.int-spec.ts`.
   **Problem:** Task 6.1 includes "`putOnline()` as a transaction", but no test proves it. The `MONITOR` test covers only `recordPing()`. The `putOnline()` tests check the stored result, `wasOffline`, and the 500 on failure. From reading them, all would still pass if `multi()` were changed back to `pipeline()`.
   **Why it matters:** The implementation is correct today, but a later change could remove the guarantee that a rider is never stored by half, and nothing would fail. This matters once the sweeper of B3 runs at the same time.
   **Suggested fix:** Extend the `MONITOR` test to call `putOnline()` for one rider, and expect `multi, geoadd, zadd, hset, exec`.

I found no Blocker or Major problems. Points I checked specifically:
- **Contract and validation:** the path, the `202` body, both coordinate names, the ±85 limit, unknown `heading`/`speed`, stripped fields and the check order (401, 403, 400, 404) match the section file and master plan §11.7.
- **Authorisation:** only the rider role with their own id is accepted. The id is compared in lowercase.
- **Ping path:** one `MULTI … EXEC` and no Postgres. The integration tests use a fake database that answers no query.
- **503 or 500:** connection errors, timeouts and `LOADING` give 503. Other Redis errors give 500 with the real cause in the log, also when Redis discards the transaction (`previousErrors`). The eval hook keeps its 500.
- **No late writes:** `autoResendUnfulfilledCommands: false` is tested by cutting the connection while a ping is unanswered.
- **Publishing:** it runs after the ping is stored, and a failure is logged without failing the ping.
- **Metrics:** only stored pings are counted. Both gauges become not-a-number without Redis, and the other metrics are still returned.

## Summary
The batch does what tasks 6.1 and 6.2 describe, matches the brief and the core design rules, and adds nothing that was not requested. All checks pass. **It is ready to commit**; the one finding is a small test gap that can be closed now or together with the sweeper in B3.
