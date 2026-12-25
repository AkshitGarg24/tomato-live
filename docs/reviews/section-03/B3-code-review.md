# Code review — docs/sections/03-auth-eval.md — B3

## Checks run
- `npm run lint`: pass
- `npm run format:check`: pass
- `npm run typecheck`: pass
- `npm test`: pass (18 script tests, 172 unit tests)
- `npm run test:integration`: pass (13 suites, 239 tests, including `eval-actors.int-spec.ts`)
- `npm run check:registry`: pass, every package comes from the public npm registry
- `npm run check:migrations`: pass, the migrations match the schema
- `git diff --check`, plus searches of the changed and new files for CRLF and for company-internal names: nothing found

## Findings
1. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/src/modules/location/location.service.ts`, `putOnline()`, and the comment on `createActors()` in `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/src/modules/eval/eval.service.ts`
   **Problem:** The comment says a Redis failure leaves behind users "which nobody can use". That is not always true. A pipeline is not atomic, so `GEOADD` and `ZADD` can succeed while a later `HSET` fails. A command can also hit the 5 s client timeout and still be executed by Redis. The caller then gets a 500 and no tokens, but the riders are committed in Postgres and look online in Redis. I found this by reading the code; I did not reproduce it.
   **Why it matters:** Once dispatch exists (Section 7), these riders can receive offers that nobody can accept. Each such offer costs an order up to 30 s, until the riders go offline after 60 s. Postgres stays correct, and this needs a partial Redis failure during an eval call, so the impact is small. Until Section 6 adds the offline sweeper, the entries stay in Redis.
   **Suggested fix:** Either correct the comment and accept the risk, or try to remove the new ids from `geo:riders` and `riders:last_seen` when `putOnline()` fails. `MULTI` alone would not solve it: Redis does not roll back after a command error, and the timeout case remains.

No Blocker or Major findings. What I checked:
- **Contract:** the path, request fields and response key sets match the brief. The 201 status, 404 `EVAL_DISABLED`, the limit of 500, the default capacity of 2 and the ±85 latitude limit match the section file and master plan §11.11.
- **Tokens:** a restaurant's `id` is the restaurant row, and its token belongs to the owner with the right `restaurant_id`. The tests use the tokens on real endpoints.
- **Transaction:** all Postgres rows are created in one transaction through the owning modules' services, and Redis is written after the commit. The rollback test checks that no users remain.
- **Redis:** `exec()` results are checked for errors of single commands. The keys and the use of the server clock for last-seen follow master plan §8 and §8.3.
- **Positions:** the formula is correct near the ±85 limit and across the 180° meridian. The furthest rider from latitude 85 stays inside the Redis GEO limit.
- **Validation and security:** the flag guard runs before validation, `null` and text counts are refused, and the endpoint is public only because the brief requires it. No token reaches the log.
- **Tests:** they cover the cases listed for task 3.6, plus rollback, a failing Redis command and a closed connection.

## Summary
The batch does what task 3.6 asks, with no missing pieces or unrequested features, and all checks pass. **It is ready to commit**; the one Minor finding can be settled by correcting a comment. When closing the batch, record the master plan §8.3 change in `docs/PROGRESS.md`, as `CLAUDE.md` requires; that file is not changed yet.
