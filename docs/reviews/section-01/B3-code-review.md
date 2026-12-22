# Code review — docs/sections/01-foundations.md — B3

## Checks run
- `npm test`: pass. 5 script tests; 85 API unit tests in 8 suites.
- `npm run lint`: pass
- `npm run typecheck`: pass
- `npm run test:integration`: pass. 2 suites, 14 tests, 11.7 s, on Docker Desktop.
  - The first attempt failed before any test ran, with `Error from Docker credential provider: spawn docker-credential-desktop ENOENT`. The Docker credential helper was not on this shell's PATH.
  - The passing run set, for that command only, `DOCKER_HOST` to the Docker Desktop socket, `TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE`, and `DOCKER_CONFIG` to a path that does not exist. The images are public, so no credentials were needed.
  - This is a machine setup issue, not a code defect. The README (task 1.13) could mention it.
- `npm run check:registry`: pass. Every package comes from `https://registry.npmjs.org/`.
- `npx prettier --check .`: pass
- Search for company names, tools and registries in `package-lock.json` and `docker-compose.yml`: nothing found. "Colima" does not appear in `apps/`, the compose file, the root `package.json` or `.env.example`.

## Findings

1. **Severity:** Major (latent: no transaction exists yet, so nothing in B3 fails today)
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/src/database/connect-database.ts`, `query_timeout: QUERY_TIMEOUT_MS`
   **Problem:** `query_timeout` is a timer in the Node client only. It does not cancel the statement in Postgres. I found two consequences by reading the installed `pg`, `pg-pool` and `drizzle-orm` code; I did not reproduce them.
   - A write that waits on a lock for more than 10 s is reported to the caller as failed, but Postgres can still finish and commit it.
   - In a Drizzle transaction, the `rollback` is queued behind the stuck statement and has its own 10 s timer. If the statement is still blocked then, `pg` drops the unsent `rollback`. Drizzle's `finally` calls `client.release()` without an error, so the connection returns to the pool with its transaction still open. The next user's `begin` joins that transaction, and its `commit` can commit the abandoned changes.

   **Why it matters:** The project relies on Postgres transactions for correctness (assignment, capacity, transitions). Later sections will use this pool under lock contention.
   **Suggested fix:** Also set a server-side `statement_timeout` clearly below `query_timeout`, for example 8 s and 10 s. Postgres then cancels the statement and the rollback works. Keep `query_timeout` for a frozen server. Consider `idle_in_transaction_session_timeout` too. Add an integration test in which a blocked statement times out inside a transaction and the pool is still clean afterwards.

2. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/src/redis/connect-redis.ts`, `commandTimeout` with the default offline queue
   **Problem:** While Redis is disconnected, ioredis puts commands in its offline queue. `commandTimeout` rejects the promise after 5 s but does not remove the command. `flushOfflineQueue()` sends it after a reconnect, unless `maxRetriesPerRequest` (default 20) cleared the queue first.
   **Why it matters:** A caller can get an error for a write that is applied later. During an outage, requests also wait 5 s instead of failing at once. This does not affect the health check, but it will matter for location pings and rate limiting.
   **Suggested fix:** Decide this before the first Redis writes. `enableOfflineQueue: false` on this shared connection makes commands fail immediately while Redis is down. The first `connect()` and the health check must be retested with it. BullMQ needs its own connection settings in any case.

3. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/src/health/health.service.ts`, `checkStores()`
   **Problem:** The Postgres check uses the shared pool of 10 connections. If all are busy for more than 2 s, the check times out in the pool's waiting list and the response says `Not reachable: postgres`, although Postgres is up.
   **Why it matters:** The external monitor could report a false outage during the load test. Railway is not affected, because it checks only `/health/live`.
   **Suggested fix:** This is acceptable for now, because a full pool does mean the app is not ready. Remember it when choosing the pool size: `WORKER_CONCURRENCY` defaults to 20 and `MAX_CONNECTIONS` is 10.

## Summary
B3 does what tasks 1.7 and 1.8 ask, with no unrequested features and nothing that contradicts the brief. The tests use real containers and cover wrong passwords, refused and silent servers, outage and recovery, and closing the connections.

There are no blockers, and the batch is ready to commit. I recommend fixing finding 1 first, because the change is small and later transactions depend on it. It must be fixed before the first section that uses transactions. Findings 2 and 3 can be recorded for later sections.
