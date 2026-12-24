# Code review — docs/sections/01-foundations.md — B6

## Checks run
- `npm test`: pass (12 script tests, 7 of them for the smoke script; 95 unit tests)
- `npm run test:integration`: pass (26 tests). This rebuilt the git-ignored `apps/api/dist`.
- `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run check:registry`: pass
- `npm run smoke -- http://localhost:3987` against the real built app (started temporarily as `api`, using the running local Postgres and Redis): pass, 5 of 5. The app then exited with code 0 on SIGTERM.
- SHA-256 of `whsec_aiopen_r2_test` starts with `3842e289`: matches the docs and the real startup line.
- "colima" search: found only in `README.md` and under `docs/`, as the task requires.
- Independence search of the changed files, `package.json` and `package-lock.json`: no company tool, registry or URL. LF line endings throughout.
- **Not checked:** anything on Railway. Nothing is deployed, and I did not run the Redis start command or check Railway's current documentation.

## Findings

1. **Severity:** Major
   **Where:** `docs/deployment.md`, "Uptime monitor"; same assumption in the `docs/PROGRESS.md` change log (2026-12-22, §23) and the comment in `apps/api/src/health/health.controller.ts`
   **Problem:** The document says "Railway restarts a service whose check fails". As far as I know, Railway calls the health check only while a new deployment starts, to decide when it gets traffic. It does not keep monitoring afterwards. This is from my own knowledge, so confirm it in Railway's documentation.
   **Why it matters:** If I am right, an `api` process that hangs without exiting is never restarted; the restart policy only reacts to an exit. The owner would rely on a recovery that does not exist, and could state it wrongly in the walkthrough. Using `/health/live` is still a sound choice.
   **Suggested fix:** Check Railway's health check page. If confirmed, say that the check only gates a deploy, that a hung process needs a manual restart, and that the external monitor is the only continuous check. Correct the other two places too.

2. **Severity:** Minor
   **Where:** `docs/deployment.md`, "First setup" §5 and §6
   **Problem:** §5 creates the shared variables, and §6 lists "the four shared variables" for both services without saying how to attach them. In Railway, a shared variable reaches a service only when it is shared with it or referenced, such as `JWT_SECRET=${{shared.JWT_SECRET}}`.
   **Why it matters:** If this is missed, the first deploy stops with `Invalid configuration`. `EVAL_HOOKS_ENABLED` is worse: it silently falls back to `false`, and only the manual log check would reveal it.
   **Suggested fix:** Add the explicit step or the four reference lines to §6.

3. **Severity:** Minor
   **Where:** `docs/deployment.md`, §4 Redis, start command and table
   **Problem:** The table says `noeviction` makes "a full Redis" refuse new data. That happens only when `maxmemory` is set, and the command does not set it. Without it, Redis grows until the container's memory limit and is killed.
   **Why it matters:** The described protection does not exist, and this is a likely walkthrough question. The policy itself is correct and meets the master plan.
   **Suggested fix:** Either set `--maxmemory` below the service's memory limit (owner's decision), or correct the explanation: `noeviction` guarantees that Redis never deletes queued jobs to free memory.

4. **Severity:** Minor
   **Where:** `CLAUDE.md`, "Tech stack", Deploy line; `docs/PROGRESS.md`, "Decisions"
   **Problem:** Both still say "Railway Hobby plan" for D30, while master plan §25.2 and §26 now say free trial first, then Hobby.
   **Why it matters:** `CLAUDE.md` is read in every session, so a later session could assume Hobby features, such as the "Always" restart policy, are active.
   **Suggested fix:** Update both lines to match §26.

5. **Severity:** Minor
   **Where:** `README.md`, "Run it locally" and "macOS" step 1
   **Problem:** The README says to do the system setup first, then clone. The macOS setup says to run `nvm install` inside the repository, which does not exist yet.
   **Why it matters:** A new user following the order gets stuck at the first step.
   **Suggested fix:** Use `nvm install 26` in the setup step, or move the clone before it.

## Still open in task 1.13 (not defects)
The deploy itself, the live checks, the live URL in `README.md`, `docs/deployment.md` and `docs/PROGRESS.md`, and the "Trial ends on" field. The task cannot be ticked until these are done.

## Summary
The code and documentation are **ready to commit** once finding 1 is checked and corrected; findings 2 to 4 are best fixed before the owner follows the Railway steps. The smoke script does what the task asks, works against the real app, and its tests cover the important failures. Task 1.13 and batch B6 are **not complete** until the Railway deploy and live checks have passed.
