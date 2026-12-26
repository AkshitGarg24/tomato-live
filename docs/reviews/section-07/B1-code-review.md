# Code review — docs/sections/07-dispatch.md — B1

## Checks run
- `git status`, `git diff`, `git diff --staged`: 6 changed and 11 new files, nothing staged. All of them belong to tasks 7.1 and 7.2.
- `npm run lint`: pass
- `npm run typecheck`: pass
- `npm run format:check`: pass
- `npm test`: pass (36 script tests, 732 unit tests in 26 suites)
- Integration, race and contract tests: pass (525 tests in 30 suites, 53 s), including `jobs.int-spec.ts` and `candidates.int-spec.ts`. I ran Jest directly with `jest.integration.config.mjs`, not `npm run test:integration`. That script first rebuilds `apps/api/dist`, and a process I did not start (pid 11848, `node --env-file=.env apps/api/dist/main.js`) is running from that folder. No file in `src` is newer than `dist/main.js`, so the tests that use `dist` ran against the current code.
- `npm run check:registry`: pass, every package comes from `https://registry.npmjs.org/`
- Search of the changed and new files for company-internal names (`expedia`, `tarmac`, `artifactory` in changed files; the first two in new files): no matches
- Line endings of the changed and new files: all LF
- Not run: the 50-round race runs, the coverage measurement, and `npm run check:migrations` (no schema change in this batch)

## Findings
1. **Severity:** Minor
   **Where:** `apps/api/src/modules/dispatch/candidates.ts:51-56` (`Candidates.find`)
   **Problem:** The search stops as soon as the nearest 50 riders contain one available rider, even if that rider is busy and `nearby.isComplete` is false. An idle rider in position 51 or later is never scored, even if they are only a few metres further away. Example: 49 riders with open offers and one busy rider with room are within 500 m, and an idle rider is at 600 m. The busy rider is returned alone, although D21 (master plan §12.2) ranks the idle rider first.
   **Why it matters:** It affects only the preference for idle riders, not safety: no double assignment or over-capacity can follow. It needs more than 50 riders in one ring, which the 100-rider simulation can produce. The code does follow the search steps in the section file ("Anybody not cooling → score them, done"), so this is a gap in the design, not a departure from it. No test covers it: the tests with 60 and 250 riders have no available busy rider among the first 50.
   **Suggested fix:** The owner decides. Either continue with a larger count when the search is incomplete and all available riders found are busy, and add a test for this case. Or record it as an accepted limit in part 4 of the section file.

## What I checked without a finding
- **Deduplication (`jobs.service.ts`):** I read the Lua scripts of the installed BullMQ 6.9.2. With `keepLastIfActive`, a job added while another one runs is stored and queued when that one finishes or finally fails. A job added while a failed one waits for its retry is ignored, which is safe because the retry reads the current state.
- **Adding jobs while Redis is unavailable:** it never throws, and it is limited to 1 s. Tests cover a stopped Redis, a Redis that does not answer, and recovery without a restart.
- **`QueueProcessor` and `RepeatingJob`:** the shutdown order is unchanged after the move to the base class. `job.finishedOn` correctly separates `job.retried` from `job.failed`, because BullMQ sets it only on the final failure. A test covers the takeover of a crashed worker's job.
- **Cool-down fallback:** it uses the last search, which is complete for the largest ring, and the configuration requires increasing radii. No cooling rider is lost.
- **Clocks:** the cool-down uses `clock_timestamp()` in Postgres. The online check uses the server clock, which is an allowed exception.
- **`LocationService`:** moving `publish` and `runCommands` out does not change its behaviour. The ping path still writes nothing to Postgres.

## Summary
B1 does what tasks 7.1 and 7.2 ask, adds nothing unrequested, and does not touch the contract of the brief. I found no blocker and no major problem. The batch is ready to commit once the owner has decided on the one minor finding, which can also be recorded as an accepted limit.
