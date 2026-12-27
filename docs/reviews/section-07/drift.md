# Drift report — 2026-12-27

Scope: Sections 1 to 6, plus Section 7 treated as done, at commit `4dd0127` with a clean working tree. All paths are inside the repository.

## Contract mismatches (BRIEF.md)
- None. `GET /api/riders/:id/offers` returns `{"offers": [{"offer_id", "order_id", …}]}`, and the accept path is exact. The 30 seconds, the search radius, "never two riders" and "never more than capacity" are all implemented. "Nearest" has one documented exception (D21, busy riders). `/api/orders/:id/track` and `/api/support/ask` belong to Sections 8 and 9 and were not counted.

## Drift

All nine items are minor. None needs a change in behaviour.

1. **Doc:** `docs/TOMATO_LIVE_MASTER_PLAN.md` §28 Q1 ("so they cannot deadlock each other") and §12.4 ("deadlocks cannot form between these paths")  **Code:** `apps/api/src/modules/dispatch/dispatch.service.ts:91-96`, `apps/api/src/modules/dispatch/offers.service.ts:44-64`
   **Mismatch:** two dispatch transactions can deadlock when each has inserted and deleted an offer for a full rider. ADR 0003 ("Consequences") and the section file say so, and a test provokes it. `inTransaction()` repeats the work. §12.4 does not list offer creation among its paths, and the model answer in §28 is too absolute.
   **Fix in:** doc. Say "deadlocks are rare and repeated", because this is a prepared answer for the judges.

2. **Doc:** `docs/TOMATO_LIVE_MASTER_PLAN.md` §12.5, point 4  **Code:** `apps/api/src/modules/dispatch/offers.service.ts:97-101`, `apps/api/src/modules/dispatch/offer-response.service.ts:201-205`
   **Mismatch:** the plan says that at the boundary "exactly one succeeds". Both can fail: the expiry locks first, just before `expires_at`, and the accept locks just after it. The offer then stays PENDING until the sweeper ends it. The walkthrough, race D3 and the section file (part 4) correctly say "at most one".
   **Fix in:** doc. Change it to "at most one", and name the sweeper for the remaining case.

3. **Doc:** OpenAPI, `POST /api/orders/{id}/status` and `OrderDto.cancel_reason`  **Code:** texts in `apps/api/src/modules/orders/orders.controller.ts:113-121` (approximate) and `apps/api/src/modules/orders/orders.dto.ts`; behaviour in `apps/api/src/modules/orders/order-status.service.ts:103-138`
   **Mismatch:** the system cancels unpaid orders after 15 minutes (`PAYMENT_TIMEOUT`) and READY orders without a rider after 30 minutes (`NO_RIDER_AVAILABLE`, with a refund). The generated document mentions neither time limit nor either reason. It only lists "system" as a value of `cancelled_by`.
   **Fix in:** code (Swagger text only). A client otherwise sees an unexplained cancellation.

4. **Doc:** `docs/walkthrough.md`, "How do location writes scale?"  **Code:** `apps/api/src/modules/location/location.service.ts:140-148`
   **Mismatch:** the text says that a second round trip to Redis happens "only if the rider carries orders". Since Section 7, the first ping after being offline also adds a matcher job, and the request waits for it for at most 1 s. §13.1 step 5 is correct.
   **Fix in:** doc. Add this case; it is one of the three announced walkthrough questions.

5. **Doc:** `docs/deployment.md`, "Problems", row `Cannot register the job offline-riders (REDIS_URL)`  **Code:** `apps/api/src/queue/repeating-job.ts` (`onApplicationBootstrap`), `apps/api/src/modules/dispatch/dispatch-worker.module.ts:29-34`
   **Mismatch:** the worker now registers five repeating jobs. The same error can name `expired-offers`, `stuck-orders`, `order-timeouts` or `housekeeping`, so a search for the message may not find this row.
   **Fix in:** doc. Write `Cannot register the job <name> (REDIS_URL)`.

6. **Doc:** `docs/sections/07-dispatch.md`, part 4, "Order cancelled while it is offered"  **Code:** `apps/api/src/modules/orders/after-status-change.ts` (`run`), `apps/api/src/modules/dispatch/sweepers/order-timeouts.sweeper.ts`
   **Mismatch:** the file says that the rider of the cancelled offer can get another order "within 10 s". No matcher job is added here, because no rider is released. If only orders that are READY for 2 minutes or longer are waiting, the next attempt comes from the 60 s sweeper. Master plan §12.8 does not mention the delay at all.
   **Fix in:** doc. Add "60 s for older orders", as in the other rows. A matcher job here would be a design change for the owner to decide.

7. **Doc:** `README.md`, "Try the API" ("the same one gets a new offer after about 10 to 20 seconds")  **Code:** `apps/api/src/modules/dispatch/sweepers/stuck-orders.sweeper.ts` (`age: 'fresh'`), `apps/api/src/modules/dispatch/sweepers/order-timeouts.sweeper.ts` (`age: 'old'`)
   **Mismatch:** this is true only while the order is READY for less than 2 minutes. After that, a retry can take about 60 s or a little more. A reader who misses several offers by hand reaches this.
   **Fix in:** doc. Add "up to about a minute once the order has been READY for 2 minutes".

8. **Doc:** `docs/TOMATO_LIVE_MASTER_PLAN.md` §12.4 ("lock the order row first through one method of `orders`") and §12.7 (Housekeeping)  **Code:** `apps/api/src/modules/orders/order-status.service.ts:179-210`; the comment on `lock()` in `apps/api/src/modules/orders/orders.service.ts` ("Every change of an order starts here")
   **Mismatch:** `refundPending()` does not use `lock()`. It locks up to 500 orders with its own `FOR UPDATE SKIP LOCKED`, and leaves locked orders for the next run. The method is safe, and the B6 notes describe it, but the plan and the comment do not.
   **Fix in:** doc, plus the code comment. Name refunds as the exception.

9. **Doc:** two small inaccuracies  **Code:** as listed
   - `docs/adr/0003-dispatch-safety-in-postgres.md`, "Proof": "Races D1 to D15 in `dispatch.race-spec.ts`". There is no D6, D7 or D8. Those rows of §21 are R1, P1 and R3/R4, in other files or under other names.
   - `docs/TOMATO_LIVE_MASTER_PLAN.md` §5.5: `riders` calls `location`. `apps/api/src/modules/riders/riders.module.ts` and `riders.service.ts` import no other module.

   **Fix in:** doc.

**Not counted as drift**
- `docs/PROGRESS.md` and the section file still say "in progress", with open boxes for deploy, drift check and explanation. This is expected until the section is closed.
- Parts 2, 3 and 5 of the section file differ from the code in places where its own batch notes record the change, such as the smoke check, `accept()` and `claim()`.
- Files of earlier sections describe Section 7 as future work. I treated them as history.

## What was checked

**Run, all passing**
- 735 API unit tests and 37 script tests.
- All 676 integration, race and contract tests in 38 suites, against real containers. I started Jest directly, using the existing build, which is as new as the source.
- Lint, format check, typecheck, migration check and registry check.

**OpenAPI and metrics**
- I started the built API for a few seconds on port 3999, in the role `api`, against the local development stores. I sent only `GET /docs-json` and `GET /metrics`.
- Status codes and error codes of the three offer endpoints match the code, §11.8 and §11.9. The three new metrics are there with the documented labels.

**By reading**
- These match §12, §13.1, §23, ADR 0003 and the section file, except for the items above: rings, cool-down, score, offer creation, accept, decline, expiry, matcher, sweepers, events, messages, job options and log lines.
- `.env.example`, `AppConfig` and §24 list the same variables. The dispatch variables are now used; those for AI wait for Section 9.
- The smoke check has nine checks, as `docs/deployment.md` says, and covers what §25.3 lists.

**Not checked**
- The live deployment and the Railway settings, including whether `4dd0127` is deployed.
- The README commands: compared with scripts and endpoints, but not run from a fresh clone.
- The coverage number, and the trials with broken code in the section notes.

## Summary
The code matches the brief, and dispatch is implemented as designed. I found nine minor mismatches, all in wording. Items 1 to 4 matter most, because they affect prepared walkthrough answers and `/docs`, which the judges will see.
