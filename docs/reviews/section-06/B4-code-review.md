# Code review — docs/sections/06-locations.md — B4

## Checks run
- `git status`, `git diff`, `git diff --staged`: five changed files, nothing staged: `README.md`, `docs/deployment.md`, `docs/walkthrough.md`, `scripts/smoke.mjs`, `scripts/smoke.test.mjs`. These are the files that task 6.6 names.
- `npm test`: pass. 36 script tests (including the new location test in `smoke.test.mjs`) and 725 unit tests.
- `npm run test:integration`: pass. 28 suites, 493 tests.
- `npm run lint`: pass
- `npm run typecheck`: pass
- `npm run format:check`: pass
- Search of the diff for CRLF line endings and company-internal names: none found. No dependency, lockfile or config change.
- Not run: `npm run smoke` against a real server, local or live. The smoke script was only exercised against the fake server in `smoke.test.mjs`. I compared its expectations with the source code instead (see below).

## Findings
No blocker, major or minor findings.

What I compared:
- **Smoke check against the real endpoint:** the 202 body (`accepted`, `online`, `server_time`), the 400 with `details.fields[].field`, the 404 `NOT_FOUND` for another id, and the 403 for a customer match `location.controller.ts`, `location.dto.ts` and the shared validation pipe. A random UUID as "another rider" is valid, because the controller compares the id only with the token.
- **Smoke tests:** each of the four steps is broken at least once, and the output must name the step. The happy path also checks that exactly one location was stored, for the right rider. If the eval hook fails, the location check fails with a clear message and the other checks still run. The counts of 8 checks are consistent in the script tests and the deployment guide.
- **Secrets:** the new check prints response bodies only through `excerpt()`, which hides tokens.
- **`docs/walkthrough.md`:** the statements on the single round trip, the `MULTI` transaction, the Lua script, the 503, the search that ignores silent riders, and registering the job again after a reconnect match `location.service.ts` and `repeating-job.ts`. The named tests exist. The throughput numbers match master plan §13.3 and are labelled as calculated, not measured.
- **`docs/deployment.md`:** the error text `Cannot register the job offline-riders (REDIS_URL)`, the log names, the metric names, the 60 to 65 s window and the limit of 20 logged ids match the code.
- **`README.md`:** the path, body and log line of the new example are correct.

## Summary
The batch does what task 6.6 asks for in code and documentation, with no missing or unrequested parts, and all checks pass. It is ready to commit. The live part of task 6.6 is still open and cannot be judged from the diff: after the deploy, run `npm run smoke` against the live URL and do the manual check of a rider who goes offline before the section is marked done.
