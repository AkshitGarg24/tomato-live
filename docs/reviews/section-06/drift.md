# Drift report — 2026-12-26

Scope: Sections 1 to 5, plus Section 6 treated as done, including the uncommitted B4 changes in the working tree. All paths are under the repository root.

## Contract mismatches (BRIEF.md)
- None. `POST /api/riders/:id/location` has the required path. Pings go to Redis GEO, and riders silent for 60 seconds go offline (M3). The brief names neither the fields nor the status code of the ping. Contract endpoints of Sections 7 to 9 (offers, accept, track, support) are not built yet and were not counted.

## Drift

All three items are minor. None needs a change in behaviour.

1. **Doc:** OpenAPI, summary of `POST /api/eval/actors`  **Code:** `apps/api/src/modules/eval/eval.controller.ts:22` (text); `apps/api/src/modules/location/offline-sweeper.ts:29` and `apps/api/src/modules/location/location.service.ts:36-37` (behaviour)
   **Mismatch:** `/docs` says "Create riders (online)" and nothing more. Since this section, the worker takes these riders offline after 60 s without a ping. The ping endpoint and master plan §27 say so, but the eval endpoint, which the judges call first, does not.
   **Fix in:** code (Swagger text only). Add that riders stay online only while they send locations; the behaviour is as designed.

2. **Doc:** `docs/TOMATO_LIVE_MASTER_PLAN.md` §25.3, step 4  **Code:** `apps/api/src/queue/repeating-job.ts:14` and `:62-76`
   **Mismatch:** the plan says that on `SIGTERM` the app "finishes running jobs, then exits". The code waits at most 5 s for the current run, then cuts the BullMQ connections. The section file (part 3, "Shutdown") describes this limit correctly.
   **Fix in:** doc. Add "for at most 5 s"; without the limit, closing hangs while Redis is down.

3. **Doc:** `docs/TOMATO_LIVE_MASTER_PLAN.md` §7, line for `queue/`  **Code:** `apps/api/src/queue/repeating-job.ts`
   **Mismatch:** the plan describes the folder as "BullMQ connection, shared by all queues". It also contains `RepeatingJob`, the base class that registers, re-registers and closes repeating jobs, and that Section 7 is meant to reuse.
   **Fix in:** doc. Add "and the base of all repeating jobs".

**Not counted as drift**
- `docs/PROGRESS.md` and `docs/sections/06-locations.md` still say "in progress", with open boxes. This is expected until the section is closed. The section file also lists the check by hand on Railway as open.
- A ping does not start the matcher yet (§13.1 step 5), and nothing fills `rider:{id}:orders`. The section file assigns both to Section 7.
- §23 lists a "queue depth" metric. The first queue now exists, but the metric does not, and the section file does not mention it. Decide in Section 7 where it belongs.

## What was checked

**Run, all passing**
- 725 API unit tests and 36 script tests.
- 86 integration, race and contract tests in the 6 suites matching location, nearby riders, offline sweeper and eval actors, against real containers. I did not run the other integration suites, including `process-role.int-spec.ts`.
- Lint, format check, typecheck, migration check and registry check.

**OpenAPI**
- I generated `/docs-json` from the existing build, which is as new as the source. For the ping, I compared the body, limits, response and status codes (202, 400, 401, 403, 404, 503) with the code and §11.7. For the other endpoints, I only listed the documented status codes.

**By reading**
- The Redis commands, the Lua script, the 503 or 500 decision, messages, metrics, log lines and job registration match §8.3, §12.7, §13 and the section file.
- The variables in `.env.example`, `AppConfig` and §24 match. Those for dispatch and AI are validated but not used until later sections.
- The smoke check has eight checks, as `docs/deployment.md` says, and covers what §25.3 lists.
- The new parts of the README, deployment guide and walkthrough match the code. Neither ADR is affected by Section 6.

**Not checked**
- The live deployment and the Railway settings.
- The README commands: compared with the scripts and endpoints, but not run from a fresh clone.
- The coverage numbers and the "tests find mistakes" trials in the section notes.

## Summary
The code matches the brief, and Section 6 is implemented as documented. I found three minor mismatches: one Swagger text and two lines in the master plan. Item 1 is the most useful to fix before closing, because the judges will read `/docs`.
