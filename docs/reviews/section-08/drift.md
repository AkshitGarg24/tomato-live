# Drift report — 2026-12-27

Scope: Sections 1 to 7, plus Section 8 treated as done, at commit `6afad8c` with a clean working tree. All paths are inside the repository.

## Contract mismatches (BRIEF.md)
- None. `GET /api/orders/:id/track` exists as SSE, needs the order's normal read access, and sends status, rider location and an ETA that updates. The README documents it. The other fixed paths and shapes are unchanged. `POST /api/support/ask` belongs to Section 9 and was not counted.

## Drift

All items are minor. None is a wrong result for a client in production. Item 1 is the only one that could lead to a code change.

1. **Doc:** `docs/sections/08-tracking-eta.md`, part 2 "Points to know" (Shutdown: "The streams must end in the first step") and part 4 "Shutdown and deploy" ("A new stream during the shutdown gets a 503"); `docs/TOMATO_LIVE_MASTER_PLAN.md` §25.3 step 4 (order: stop accepting, close streams, finish jobs)
   **Code:** `apps/api/src/modules/tracking/tracking.service.ts:104-112`, `apps/api/src/queue/queue-processor.ts:48-61`; order of the hooks in `node_modules/@nestjs/core/nest-application-context.js:119-124`
   **Mismatch:** Nest runs all `onModuleDestroy` hooks first, and the workers finish their jobs there. The streams end in the second step, `beforeApplicationShutdown`, and the HTTP server closes after that. In the role `all`, open streams therefore stay open while jobs finish, and a new stream is still accepted in that time. With `PROCESS_ROLE=api`, as on Railway, there are no jobs, so nothing is visible. This comes from reading the source; I did not reproduce it.
   **Fix in:** doc. The behaviour is safe, and production does not use `all`. If the 503 must also hold in `all`, set the shutdown flag in `onModuleDestroy` instead.

2. **Doc:** `docs/TOMATO_LIVE_MASTER_PLAN.md` §25.3 step 4 ("finishes running jobs (for at most 5 s)")
   **Code:** `apps/api/src/queue/queue-processor.ts:9,52`, `apps/api/src/modules/dispatch/dispatch-worker.module.ts:17-20`, `apps/api/src/modules/location/location-worker.module.ts`
   **Mismatch:** the limit is 5 s per module, and Nest closes modules one after the other. With two worker modules, the worst case is 10 s. The section files 7 and 8 both say 10 s.
   **Fix in:** doc. Write "5 s per module, 10 s in total".

3. **Doc:** OpenAPI, `GET /api/orders/{id}/track` ("The first event is "snapshot""); `README.md`, "Try the API", event table ("Once at the start") and the paragraph about `Last-Event-ID`
   **Code:** `apps/api/src/modules/tracking/tracking.controller.ts:57-63`, `apps/api/src/modules/tracking/order-stream.ts:130-146`
   **Mismatch:** with a valid `Last-Event-ID`, the missed events come first and the `snapshot` follows. `/docs` says in one place that `snapshot` is first, and later that you "first get everything you have missed". Neither text says that a new `snapshot` comes after the missed events. §14.1 and the walkthrough are correct.
   **Fix in:** code (Swagger text only) and README. A client author could otherwise wait for `snapshot` and drop the missed events.

4. **Doc:** `docs/TOMATO_LIVE_MASTER_PLAN.md` §10.3 (row 500 / 503), §10.4 (`SERVICE_UNAVAILABLE`), §11.6 (Errors); OpenAPI 503 of `/track`
   **Code:** `apps/api/src/modules/tracking/tracking.service.ts:76-87,110-112,148-165`, `apps/api/src/database/unavailable.ts:54-63`
   **Mismatch:** a new stream also gets a 503 in these cases, which are documented unevenly:

   | Case | Named in | Missing in |
   |---|---|---|
   | Server is shutting down | §11.6, OpenAPI | §10.3, §10.4 |
   | No turn to read within 5 s | §14.1 | §10.3, §10.4, §11.6, OpenAPI |
   | Query got no answer, was stopped, or lost its connection | Section file | §10.3, §10.4 (they name only connection, lock and repeated transactions) |

   **Fix in:** doc, plus "or is too busy" in the Swagger text. §10.4 is the reference for error codes.

5. **Doc:** `docs/TOMATO_LIVE_MASTER_PLAN.md` §5.5, row `orders` ("location (the orders that a rider carries)")
   **Code:** `apps/api/src/modules/orders/orders.service.ts:163-173`
   **Mismatch:** since batch B1, `orders` also reads the latest positions of riders from `location`, for the ETA in every Order JSON.
   **Fix in:** doc. Add "and their latest positions".

6. **Doc:** `docs/TOMATO_LIVE_MASTER_PLAN.md` §27, row "Crash between commit and publish / enqueue" ("SSE snapshot on reconnect"); `docs/adr/0001-order-state-in-postgres.md`, "Consequences" ("Queue jobs and live events … sweepers find the missed work")
   **Code:** `apps/api/src/modules/tracking/order-stream.ts:105-109,154-158`
   **Mismatch:** a missed live event is found by the check of the open stream within 30 s, not only on reconnect, and not by a sweeper. Sweepers repair only jobs and lists. §5.4 was updated for this; these two places were not.
   **Fix in:** doc. Name the 30 s check in both.

7. **Doc:** `docs/TOMATO_LIVE_MASTER_PLAN.md` §8.3, rows `chan:order:{id}` and `chan:ops` (written by "any process that changes the order" / "changes an order")
   **Code:** `apps/api/src/modules/orders/create-order.service.ts:53-68`, `apps/api/src/modules/orders/order-status.service.ts:90-105,184-215`
   **Mismatch:** only status changes and dispatch steps are published. A new order, a late payment of a cancelled order and a refund publish nothing. Customers lose nothing, because the stream of a cancelled order has ended. A reader of `chan:ops` would not see new orders.
   **Fix in:** doc. Write "status changes and dispatch steps". Whether ops needs a message for new orders can be decided with the dashboard (Section 12, which currently plans polling).

8. **Doc:** `docs/TOMATO_LIVE_MASTER_PLAN.md` §14.3, first bullet ("Speed comes from the rider's recent pings") and the bullet about a missing position ("typical times are used")
   **Code:** `apps/api/src/modules/tracking/eta.ts:67-88,126-130`
   **Mismatch:** only the latest ping gives the speed, as a later bullet of the same section says. Without a position, a typical time (300 s) is used only for the ride to the restaurant. After the pickup, it is the calculated ride from restaurant to customer minus the time since the pickup. The section file describes this correctly.
   **Fix in:** doc. The ETA is a likely walkthrough topic.

9. **Doc:** `docs/walkthrough.md`, "How is the ETA calculated?" ("each location moves the shown ETA only by 30 % of the difference")
   **Code:** `apps/api/src/modules/tracking/eta.ts:112-113`, `apps/api/src/modules/tracking/order-stream.ts:222-236`
   **Mismatch:** the first location in a new stage is shown without smoothing, and `eta` and `snapshot` events are never smoothed. So the ETA can jump at these moments; the B4 notes record a jump of about 2 minutes.
   **Fix in:** doc. One more sentence prepares the owner for a jump during the demo.

10. **Doc:** `docs/deployment.md`, "New versions", step 6 ("finishes its open requests and exits")
    **Code:** `apps/api/src/modules/tracking/tracking.service.ts:103-108`
    **Mismatch:** open tracking streams are not finished. They are closed without `end`, and the client must connect again. The live-check table in the same file and the walkthrough say so.
    **Fix in:** doc. Add "and closes the tracking streams".

11. **Doc:** `docs/sections/08-tracking-eta.md`, part 3 "Methods" (`toTrackingEvent(row, rider)`)
    **Code:** `apps/api/src/modules/tracking/tracking-events.ts:10-14`
    **Mismatch:** the function takes `(orderId, row, rider)`.
    **Fix in:** doc.

**Not counted as drift**
- `docs/PROGRESS.md` and the section file still say "in progress", with open boxes for deploy, live checks and drift check. This is expected until the section is closed.
- The `delay` event is in §11.6 and §14.2 but not in the code. §14.2 says that it comes with Section 9, and `/docs` and README correctly do not name it.
- Files of Sections 4 to 7 describe Section 8 as future work, for example "`eta` is `null` with a rider". I treated them as history.
- `OPENAI_API_KEY` and `OPENAI_MODEL` are validated but not used yet (Section 9).

## What was checked

**Run, all passing**
- 790 API unit tests and 38 script tests.
- 275 integration, race and contract tests in the 10 suites whose names match tracking, the listener, contract, reading orders, status changes, the payment webhook and rider offers. I started Jest directly with the existing build. The other integration suites were not run.
- Lint, format check, typecheck, migration check and registry check.

**OpenAPI and metrics**
- I started the built API briefly in the role `api` on port 3999, against the local development stores, and sent only `GET /docs-json` and `GET /metrics`. It exited with code 0 on SIGTERM.
- `/track` lists 200, 400, 401, 404 and 503, with all seven event shapes. `sse_connections` is present.

**By reading**
- Apart from the items above, these match §14, §23 and the section file: the steps of opening a stream, event names and fields, event ids, heartbeat, the 30 s check, the limit of 3 reads, ETA constants and stages, published messages, log lines and the listener's times.
- The SSE headers of the installed Nest 11.2.14 match §11.6.
- `.env.example`, `AppConfig` and §24 list the same variables.
- The smoke check has nine checks and follows the stream, as `docs/deployment.md` and §25.3 say. The documented hash `3842e289` of the webhook secret is correct.

**Not checked**
- The live deployment, including the 15-minute stream and a deploy with an open stream.
- The README commands: compared with scripts and endpoints, but not run from a fresh clone.
- The coverage target of the section, and 50 rounds of race T2 (the suite runs 10).

## Summary
The code matches the brief, and live tracking works as designed. I found 11 minor mismatches, nearly all of them wording that was not updated everywhere after Section 8. Items 3, 8 and 9 matter most for judges, because they affect `/docs`, the README and the ETA explanation. Item 1 is the one to decide on, because the shutdown order in the role `all` differs from the design.
