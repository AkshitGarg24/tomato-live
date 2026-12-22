# Code review — docs/sections/01-foundations.md — B4

## Checks run
- `npm run lint`: pass
- `npm run typecheck`: pass
- `npm run format:check`: pass
- `npm run check:registry`: pass. The 4 new lockfile entries all come from registry.npmjs.org.
- `npm test`: pass (5 script tests; 9 Jest suites, 94 tests)
- `npm run test:integration`: pass (3 suites, 26 tests, about 30 s), including the new `process-role.int-spec.ts`
- Extra in-memory runs of the built app with fake stores (no files written):
  - Silent open connection at `SIGTERM`: exits with code 0 at once.
  - One 1 s request open on a keep-alive connection at `SIGTERM`: the request completes, but the process exits with code 0 only after about 7 s (finding 2).
  - Client disconnects before the response: the request is logged but missing from the metrics (finding 1).

## Findings
1. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/src/common/metrics/http-metrics.ts:28` (`measure`)
   **Problem:** The duration is recorded only on the response's `finish` event. If the client disconnects first, `finish` does not fire and the request is never counted. I reproduced this: the log has a "request aborted" line, but `http_request_duration_seconds_count` has no entry. From reading the code, the same should apply to a crash after the response has started, where the connection is closed instead of finished.
   **Why it matters:** Requests that clients give up on are often the slowest ones. Under load, the histogram would look better than reality and disagree with the logs.
   **Suggested fix:** Record on `close`, which fires in both cases, and give unfinished responses (`!res.writableFinished`) a distinct status label such as `aborted`. Add a test with a client that disconnects. Decide in Section 8 how to treat SSE requests, because their connection lifetime would distort this histogram.

2. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/src/common/shutdown/shutdown.ts:36-40` (`closeConnectionsOnShutdown`) and `:9-11`
   **Problem:** `server.listening` is checked when a request arrives, not when its response is sent. A request already open at `SIGTERM` is therefore answered with `Connection: keep-alive`. If the client then sends nothing more, the server waits for Node's 5 s keep-alive timeout before it finishes closing. I measured about 7 s in total for a request with about 0.8 s left to run.
   **Why it matters:** Normal shutdowns with open keep-alive requests take about 6 s longer than needed. The 15 s limit is justified as "longer than the slowest query (10 s)", but 10 s plus this wait is about 16 s. A request that did complete could then still end in the error log and exit code 1. The existing test does not show this, because its client sends a second request at once.
   **Suggested fix:** When a response finishes and the server is no longer listening, call `server.closeIdleConnections()` (after the connection has become idle, for example in `setImmediate`). Alternatively, set the `Connection` header when the response headers are written. Add a test where the client stays idle after its open request completes.

3. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/package.json:28` and `package-lock.json` (`node_modules/prom-client`)
   **Problem:** The lockfile marks `prom-client` 15.1.3 as deprecated: "prom-client has been replaced by @prometheus-io/client".
   **Why it matters:** It works and is the library named in the master plan, so nothing breaks now. It may get no more fixes, and a judge may ask about the install warning.
   **Suggested fix:** Owner decision. Either keep it and record the reason in the section notes, or approve the replacement and update the plan. Switching is cheapest now, while only `http-metrics.ts` and `metrics.controller.ts` import it.

## Summary
The batch does what tasks 1.9 and 1.10 ask, and I found no blocker or major issue. The three roles, exit codes, startup line (flag and hash, no secret), route-template labels and optional metrics token all work and are tested, including failure cases. I found no contract, security, independence or cross-platform problem.

**The batch is ready to commit.** Findings 1 and 2 are small fixes worth making now, and finding 3 needs only a decision.

Note for later, not a B4 defect: `/metrics` exists only in the `api` and `all` roles. Metrics recorded inside a separate `worker` process, such as time to assign, will not appear there. Section 7 needs to plan for that.
