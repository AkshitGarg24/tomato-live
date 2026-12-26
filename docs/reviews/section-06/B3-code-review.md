# Code review — docs/sections/06-locations.md — B3

## Checks run
- `npm run lint`: pass
- `npm run format:check`: pass
- `npm run typecheck`: pass
- `npm run check:registry`: pass (every package comes from https://registry.npmjs.org/)
- `npm test`: pass (35 script tests; 25 suites, 725 unit tests)
- `npm run test:integration`: pass (28 suites, 493 tests, 53 s; includes `offline-sweeper.int-spec.ts`, `process-role.int-spec.ts` and races L1–L3)
- Search for company-internal names in tracked `apps/`, `scripts/`, package files, `.npmrc` and `Dockerfile`, and in the new source and sweeper test files: nothing found
- Not run: `check:image` (it needs an image build) and the "replace the Lua script, L1 and L2 must fail" proof (it needs an edit). The section requires that proof before the batch is closed.

## Findings
No blockers and no major findings.

1. **Severity:** Minor
   **Where:** `apps/api/src/queue/repeating-job.ts`, `CLOSE_LIMIT_MS` and `onModuleDestroy()`, together with `SHUTDOWN_LIMIT_MS` in `apps/api/src/common/shutdown/shutdown.ts`
   **Problem:** In the role `all`, Nest runs `onModuleDestroy` before it closes the HTTP server. The up to 5 s for BullMQ therefore come before the wait for open requests, not in parallel. `shutdown.ts` allows 15 s in total and names 10 s as the slowest query. 5 s + 10 s uses the whole limit.
   **Why it matters:** If Redis is down or a run hangs, and a slow request is accepted late in those 5 s, the process can exit with code 1 and cut that request. This is narrow: a normal sweep takes milliseconds, and the separate `api` and `worker` roles are not affected. If Section 7 adds more sweepers in different modules, their limits can add up, because Nest runs the destroy hooks module by module.
   **Suggested fix:** Nothing is needed for this batch if the owner accepts the limit. Otherwise lower `CLOSE_LIMIT_MS` or raise `SHUTDOWN_LIMIT_MS` (the platform waits 30 s). In either case, add a note for Section 7.

2. **Severity:** Minor
   **Where:** `apps/api/test/integration/offline-sweeper.int-spec.ts`, "refuses to start when BullMQ cannot connect"
   **Problem:** The test requires the start to fail between 9.9 s and 11 s. That leaves about 1 s for app initialisation and scheduling delays, while other test files run in parallel.
   **Why it matters:** It passed here, but on a slow or busy machine it can fail without a bug.
   **Suggested fix:** Keep the lower limit and raise the upper one, for example to 15 s. The test would still prove that the start does not wait forever.

## What I checked and found correct
- **Sweep:** the Lua script reads and removes in one step, uses the same inclusive limit as `isOnline()`, and leaves `rider:{id}:loc` in place. The loop ends because its limit is fixed at the start. A failed publish is logged and does not stop the run.
- **Registering:** I read the BullMQ 6.9.2 source. Registering an existing job with the same interval keeps its next run time, so registering again after a reconnect or from a second worker is safe. Errors are caught and tried again, and a `ready` event during a running registration starts no second one.
- **Shutdown:** the current run ends before the shared connection closes. The forced close works while Redis is down, and the later close calls of `@nestjs/bullmq` do not hang. Tests cover both the open run and the Redis outage.
- **Roles:** only `WorkerModule` loads the sweeper, and a test shows that the role `api` creates no BullMQ keys.
- **Design rules:** the ping path still has no Postgres access. Last-seen times use the server clock, which `CLAUDE.md` allows. The start error does not contain the Redis password.
- **Scope:** I found no unrequested features. The changes to §23 of the master plan and to the section file are recorded as approved by the owner.

## Summary
The batch does what tasks 6.4 and 6.5 ask for, and the tests cover the listed failure cases with a real Redis. All checks that I ran pass. **From the code side, the batch is ready to commit**; both findings are minor and optional. Before closing it, confirm that the L1/L2 proof with separate commands was done, because I could not verify it without editing files.
