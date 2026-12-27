# Code review — docs/sections/09-ai-support.md — B1

## Checks run
- `npm run typecheck`: pass
- `npm run lint`: pass
- `npm run format:check`: pass
- `npm test`: pass (38 script tests; 29 suites with 818 unit tests)
- `npm run test:integration` (full suite, including contract and race tests): pass (44 suites, 793 tests). S1 and S2 in `delays.race-spec.ts` are set to 50 rounds each.
- `npm run check:migrations`: pass
- `npm run check:registry`: pass, every package comes from the public registry
- Search for company names and tools in `apps/api/src`, `apps/api/test`, both `package.json` and `package-lock.json`: nothing found
- CRLF check on the new files: none found

## Findings
1. **Severity:** Minor
   **Where:** `apps/api/src/modules/location/rider-stops.service.ts`, `track()` and `secondsAt()`
   **Problem:** Silence is excluded only while the rider stays silent. Every check renews the expiry of the `:stop` key, also when there is no new ping, and `since` stays the same. If a rider is silent for 5 minutes and then pings within 50 m of the stored place, the standing time includes those 5 minutes. The comment in the code ("so silence does not count") and part 3 of the section file say otherwise. The test "does not count silence" only repeats the same ping and never tests the first ping after a gap.
   **Why it matters:** A late order can change from `RIDER_OFFLINE` to `RIDER_STATIONARY` at the first ping after the gap, although nobody knows where the rider was in between. Only the displayed reason is affected, not the order state.
   **Suggested fix:** Either accept this and correct the comment and the section text, or store the time of the last ping seen and restart `since` after a gap longer than `RIDER_OFFLINE_SECONDS`. Add a test for the chosen behaviour.

2. **Severity:** Minor
   **Where:** `apps/api/test/integration/delays.int-spec.ts`, "leaves out orders with a rider when Redis %s"
   **Problem:** Both cases replace `LocationService.latestPositions`. No test lets the second part, `RiderStopsService.track()`, fail or hang inside `DelayService`. The code handles it correctly today, because both calls are inside the same time limit and `catch`.
   **Why it matters:** A later change could move `track()` out of that block. A failure there would then fail the whole run, and no test would notice.
   **Suggested fix:** Add one case in which `latestPositions` succeeds and `track` rejects, with the same expectations.

**Checked without a finding:**
- **Concurrent runs:** `setReason()` locks the order first and compares status, rider and stored reason with what was read. Two overlapping runs therefore write one event.
- **Transaction boundaries:** The reason and its `DELAYED` event are in one transaction, and publishing happens after the commit. The final reason is written in the delivery's own `UPDATE`, under the same lock and with the same time.
- **Clocks:** The order rules use the database time. Only the rider's silence uses the server clock, which is the documented exception.
- **Ping path:** Unchanged, with no Postgres write.
- **Tracking stream:** It ignores the new `DELAYED` event type until B2, as the section file says.
- **Shutdown:** Nest closes modules one after the other and the providers of one module together. So 3 s for each of the three worker modules gives 9 s for running jobs, below the 15 s limit.

## Summary
The batch does what tasks 9.1, 9.2 and 9.3 describe, and I found no difference from the brief and no violation of the core design rules. All checks pass, including the full integration and race suites. **The batch is ready to commit**; both findings are minor, and the first needs a short decision by the owner on whether to accept the behaviour or change it.
