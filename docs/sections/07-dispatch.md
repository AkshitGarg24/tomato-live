# Section 7 — Dispatch

**Track:** B   **Risk:** high
**Master plan sections:** §12, §11.8–11.9, §21 (plus §5.4 for work after the commit, §8.2–8.3 for offers and Redis keys, §9.3–9.5 for side effects and cleanup, §13.1 step 5 for riders who come online, §23 for metrics)
**Status:** done (2026-12-27)

## Goal

When an order is READY, the nearest available rider gets an offer within a second and has 30 seconds to accept. If they do not, the next rider gets it. No order ever gets two riders, and no rider ever carries more than their capacity, no matter how many requests and workers run at the same time.

## Questions answered before starting

Part 1, all answered by the owner on 2026-12-26:

- Q: Are the messages "offer created" and "rider assigned" published here or in Section 8? → A: Here, because §12.3 and §12.4 make them part of these steps. `status` messages stay in Section 8.
- Q: The worker has no port. Who reports its metrics? → A: The API reports all of them: it measures the time to assign at the accept, reads the queue depth from Redis and counts offers by result in Postgres.
- Q: Does a READY order wait forever for a rider? → A: No. After 30 minutes the system cancels and refunds it. The master plan must be updated (§9.1, §9.3, §9.4, §12.7, §12.8).

Part 2, answered by the owner on 2026-12-26. The master plan must be updated (§5.5):

- Q: May `orders` and `location` add jobs through a shared `queue/jobs.service`, and may `orders` call `location` for the orders that a rider carries? → A: Yes, both.

Part 3, all answered by the owner on 2026-12-26. The master plan must be updated:

- Q: Which code gets a late accept when the offer is already marked EXPIRED? → A: Always `OFFER_EXPIRED`. `OFFER_NOT_PENDING` is only for declined and cancelled offers (§10.4, §11.9).
- Q: Does an accept start the matcher? → A: Yes, if the rider has capacity left (§12.5).
- Q: May a rider who declined get the same order again at once if nobody else is there? → A: Not for 10 seconds. The rest of D6 stays (§12.2).
- Q: Which waiting order does a free rider get? → A: The oldest within 7 km (§12.5). Refined in part 4.

Part 4, answered by the owner on 2026-12-26. The master plan must be updated (§12.5):

- Q: How do we keep READY orders of an earlier test from taking the first offers of new test riders? → A: The eval hook starts no matcher job. Orders that were never offered come first, then the oldest.

Part 5, answered by the owner on 2026-12-26. The master plan must be updated (§21):

- Q: Race test 2 needs 5 open offers for one rider, which the unique index refuses also in SQL. How? → A: The test drops the two PENDING indexes in a database of its own.

Design review, answered by the owner on 2026-12-26 (details in the Notes):

- Q: Which waiting orders come first, and how often are old ones tried again? → A: Orders that are READY for less than 2 minutes, then the older ones, each group oldest first. The sweeper retries the older ones every 60 s instead of every 10 s. This replaces "never offered first" of part 4.

## Part 1 — Scope

### Built in this section

| # | What | Plan § |
|---|---|---|
| 1 | Queues for dispatch, expiry and matcher. The API can add jobs, and a request never fails because Redis is down | 5.4, 6 |
| 2 | The dispatch job: search in rings of 2, 4 and 7 km, choice of the rider, creating the offer in one transaction | 12.2, 12.3, 12.6 |
| 3 | `GET /api/riders/:id/offers` | 11.8 |
| 4 | `POST /api/riders/:id/offers/:offerId/accept`: the atomic transaction with its four error codes | 11.9, 12.4 |
| 5 | `POST /api/riders/:id/offers/:offerId/decline` | 11.9, 12.5 |
| 6 | Expiry after 30 seconds, by a delayed job. The accept checks the time itself, so it never depends on this job | 12.5 |
| 7 | The matcher: finds a waiting order for a rider who has become available | 12.5 |
| 8 | Everything that starts dispatch or the matcher: READY, decline, expiry, DELIVERED, cancelled after assignment, first ping after being offline | 12.5, 13.1 |
| 9 | `rider:{id}:orders`, the orders that a rider carries. From now on, pings are published to real orders | 8.3, 12.4 |
| 10 | Four sweepers: expired offers, stuck orders (also rebuilds no. 9), orders that waited too long, housekeeping (old idempotency keys, mocked refunds) | 12.7 |
| 11 | Two time limits for orders: unpaid for 15 minutes, and READY without a rider for 30 minutes. Both are cancelled by the system | 9.3, 12.7 |
| 12 | Messages on `chan:order:{id}` and `chan:ops`: an order is offered, has no rider, or got one | 12.3, 12.4 |
| 13 | Metrics: time to assign, offers by result, queue depth. Log lines `offer.created`, `offer.expired`, `rider.assigned` | 23 |
| 14 | Race tests 1, 2, 3, 4, 5, 9 and 10 | 21 |
| 15 | The contract test continues from READY to DELIVERED. `npm run smoke` does the same on the live server and leaves no waiting order behind | 21, 25.3 |
| 16 | ADR "Database constraints for dispatch safety", walkthrough answers on double assignment and late accepts | 19.5, 28 |

No migration is expected: the table `offers`, its unique indexes and the index for waiting orders exist since Section 2.

**Race tests that exist already:** 6 (R1, Section 4), 7 (P1, Section 5) and 8 (R3 and R4, Section 4). Part 5 lists all ten.

### Not built in this section

| What | Section | What Section 7 prepares |
|---|---|---|
| `/track`, `status` events, ETA once a rider is assigned | 8 | One place that does all work after a commit |
| `RIDER_OFFLINE` as a delay reason | 9 | — |
| Audit endpoint, stats, list of riders for admins, simulator, measured targets of §1.4 | 10 | `ready_at`, `assigned_at` and the offers, from which these numbers are calculated |
| Rate limits, batching, surge | 11 | The score is a function of its own, which batching and surge extend |

### What works on the live server after this section

- The judges' whole flow, except live tracking and AI support: eval actors → order → webhook → READY → offer → accept → PICKED_UP → DELIVERED.
- Orders that are READY and still waiting on the live database are cancelled and refunded when the worker first runs, if they are older than 30 minutes.
- An eval rider gets new offers only while they send pings, or in the first 60 seconds after they were created (M3, §27).

### Points settled in later parts

| Point | Part |
|---|---|
| A dispatch job that is still finishing blocks a new one with the same id. A very fast decline would then wait up to 10 s for the sweeper. BullMQ can keep the newer job until the running one ends | 3 |
| Two tests a few minutes apart: a waiting order of the first can take the only rider of the second | 4 |
| More than 50 unavailable riders near a restaurant (race test 10, M6 of Section 6) | 3 |
| 20 dispatch jobs at once, but a pool of 10 database connections (note from Section 1) | 3 |
| Only one rider nearby, and they decline: D6 offers them the same order again, because there is nobody else | 4 |

## Part 2 — Files and modules

Paths starting with `src/` and `test/` are in `apps/api/`. No new npm package and no migration are needed.

### New: `src/queue/` (used by all modules)

| File | Responsibility |
|---|---|
| `jobs.module.ts`, `jobs.service.ts` | Names and contents of the three kinds of jobs, and the only place that adds them: dispatch an order, expire an offer, match a rider. Also reads the queue depth. Calls no other module |

### New: `src/modules/dispatch/`

| File | Responsibility |
|---|---|
| `dispatch.service.ts` | One dispatch job: finds a rider for an order and creates the offer |
| `matcher.service.ts` | One matcher job: picks waiting orders near a rider and dispatches them with `dispatch.service`, until this rider has an offer |
| `candidates.ts` | Who can get this order: the search of `location`, then one query in Postgres for capacity, pending offers and cool-down |
| `score.ts` | Order of the candidates. A pure function, which Section 11 extends |
| `offer-response.service.ts` | Accept, decline and expiry: the three transactions that end an offer |
| `rider-offers.controller.ts`, `rider-offers.dto.ts` | `GET /api/riders/:id/offers`, accept, decline |
| `dispatch-messages.ts` | Content of the messages for `chan:order:{id}` and `chan:ops` |
| `dispatch-metrics.ts` | Time to assign, offers by result, queue depth |
| `processors/dispatch.processor.ts`, `expiry.processor.ts`, `matcher.processor.ts` | Take a job from the queue and call the service. No logic of their own |
| `sweepers/expired-offers.sweeper.ts`, `stuck-orders.sweeper.ts`, `order-timeouts.sweeper.ts`, `housekeeping.sweeper.ts` | The four repeating jobs, each based on `RepeatingJob` |
| `dispatch.module.ts` | The services. Loaded by both modules below |
| `dispatch-api.module.ts` | Controller and metrics. Loaded only by `ApiModule` |
| `dispatch-worker.module.ts` | Processors and sweepers. Loaded only by `WorkerModule` |

### New: elsewhere

| File | Responsibility |
|---|---|
| `src/modules/orders/order-dispatch.service.ts` | Everything that dispatch changes in an order: offered, no rider, assigned. Also finds waiting orders. Only `orders` may change its tables (§5.5) |
| `src/modules/orders/after-status-change.ts` | The work after the commit of a status change: start dispatch, run the matcher, update the list of carried orders. Section 8 adds the live message here |
| `src/redis/publish.ts` | Sends messages in one round trip and never throws. Moved out of `LocationService`, because dispatch needs the same |
| `docs/adr/0003-dispatch-safety-in-postgres.md` | ADR |

### Changed

| File | Change |
|---|---|
| `src/modules/dispatch/offers.service.ts` | All changes of the table `offers`: create, accept, decline, expire. Also the list of open offers and the number of offers by status. It still calls no other module |
| `src/modules/riders/riders.service.ts` | `claim()`: `active_orders + 1`, only below the capacity. The opposite of `release()` |
| `src/modules/orders/order-status.service.ts` | Does the work after the commit. New: `cancelUnassigned()` for the limit of 30 minutes, `refundPending()` for the mocked refunds |
| `src/modules/orders/transitions.ts` | READY → CANCELLED also by the system |
| `src/modules/orders/idempotency.ts`, `orders.module.ts` | Deleting old keys; the new services |
| `src/modules/location/location.service.ts`, `location.module.ts` | Methods for `rider:{id}:orders`. Adds a matcher job when a ping brings a rider online |
| `src/api.module.ts`, `src/worker.module.ts` | Load the two new modules |
| `scripts/smoke.mjs` | An order goes all the way to DELIVERED |
| `README.md`, `docs/deployment.md`, `docs/walkthrough.md` | Offers in "Try the API", live checks, answers |

`.env.example` does not change: `OFFER_TIMEOUT_SECONDS`, `DISPATCH_RADII_KM`, `UNPAID_ORDER_TIMEOUT_MINUTES` and `WORKER_CONCURRENCY` exist since Section 1. The limit of 30 minutes is a constant in the code, not a setting.

### Tests

| File | Content |
|---|---|
| `test/unit/score.spec.ts` | Order of the candidates |
| `test/unit/transitions.spec.ts` (changed) | The new transition of the system |
| `test/unit/public-routes.spec.ts` | Finds the three new routes without a change |
| `test/integration/jobs.int-spec.ts` | Adding jobs, duplicates, Redis is down |
| `test/integration/candidates.int-spec.ts` | Who can get an order: rings, filter, cool-down |
| `test/integration/dispatch.int-spec.ts` | Choice, offer, no rider |
| `test/integration/rider-offers.int-spec.ts` | List, accept, decline, and every error code |
| `test/integration/offer-expiry.int-spec.ts` | Delayed job, late accept, next rider |
| `test/integration/matcher.int-spec.ts` | Everything that starts the matcher |
| `test/integration/dispatch-sweepers.int-spec.ts` | The four sweepers |
| `test/races/dispatch.race-spec.ts` | Race tests of §21 |
| `test/contract/dispatch.contract-spec.ts` | The judges' flow until DELIVERED, with API and worker, written only from the brief |
| `order-status.int-spec.ts`, `location.int-spec.ts`, `eval-actors.int-spec.ts` (no matcher job), `process-role.int-spec.ts`, `smoke.test.mjs` (changed) | Work after the commit, matcher jobs, shutdown, new steps |

### Who calls whom

```text
API process                                         Worker process
rider-offers.controller ─► offer-response ◄──────── expiry.processor, expired-offers.sweeper
                              │                     dispatch.processor ─► dispatch.service
orders.controller ─► order-status                   matcher.processor ──► matcher.service
                       └► after-status-change              │
location.controller ─► location                            ▼
                                                    candidates ─► location (search)
        all of them add jobs ─► queue/jobs.service

Changes in one transaction, always in this order:
orders (order row) ─► offers ─► riders
```

`orders`, `location` and `dispatch` all use `jobs.service`, and it calls nobody. So `orders` and `location` can start dispatch without calling `dispatch`, and there is no circle.

### Points to know

- **Adding a job uses the shared Redis connection.** It refuses commands at once while Redis is down, which is right for a request: the change is already saved, and a sweeper finds it. The processors and sweepers keep the waiting connections of `QueueModule`. This follows from reading the source of BullMQ 6.9; the first batch must prove it with a test.
- **One queue per kind of job.** Many waiting orders must not delay the expiry of offers.
- **Clean shutdown:** Nest closes the providers of one module at the same time, but modules one after the other. All seven processors and sweepers are therefore in `DispatchWorkerModule`, and need 5 s together, not each. With the offline sweeper of `location`, the worst case is 10 s, below the limit of 15 s.
- **The processors need the same shutdown as `RepeatingJob`:** finish the running jobs before the shared connection closes. This part moves into a common base class in `queue/`.
- **The worker loads `OrdersModule`,** including its controllers, which do nothing without an HTTP server.
- **Two sweeper tasks share one file:** `order-timeouts` handles both time limits of orders, because they do the same with another condition.

## Part 3 — Interfaces and data flow

### Endpoints

| Endpoint | Access | Success | Errors besides 400, 401 and 503 |
|---|---|---|---|
| `GET /api/riders/:id/offers` | rider (own id), admin | `200 { "offers": […] }` as in §11.8 | 403; 404 another rider's id, or an unknown rider for an admin |
| `POST /api/riders/:id/offers/:offerId/accept` | rider (own id) | `200 { offer_id, order_id, status: "ACCEPTED", order }` | 403 also admin; 404; 409 `OFFER_EXPIRED`, `OFFER_NOT_PENDING`, `ORDER_ALREADY_ASSIGNED`, `RIDER_AT_CAPACITY` |
| `POST /api/riders/:id/offers/:offerId/decline` | rider (own id) | `200 { offer_id, order_id, status: "DECLINED" }` | as accept, without the last two codes |

- Both `POST` endpoints ignore the body.
- `expires_in_seconds` is rounded up, so an open offer never shows 0. It is calculated with the clock of Postgres.
- Accepting or declining again gives the same `200` again.

### Jobs

`JobsService` adds all jobs. It waits at most 1 s for Redis and never throws: a failure is logged as `job.add_failed`, and a sweeper finds the missing work.

| Queue | Job | Duplicates | Jobs at once per worker |
|---|---|---|---|
| `dispatch` | `{ order_id }` | Deduplication id `dispatch-<order_id>` | `WORKER_CONCURRENCY` (20) |
| `match-rider` | `{ rider_id }` | Deduplication id `match-rider-<rider_id>` | 10 |
| `expire-offer` | `{ offer_id }`, 30.2 s after the offer was created | Job id `expire-<offer_id>` | 10 |

- **Deduplication instead of a job id** (BullMQ `keepLastIfActive`): while a job waits, another one is ignored, as in §12.3. While it *runs*, the newer one is kept and starts after it. With a plain job id it would be lost: a rider who declines within milliseconds would leave the order waiting for the sweeper. Two dispatch jobs for one order never run at once. The matcher can dispatch the same order at that moment; the order lock then lets only one of them create an offer.
- **0.2 s more than the offer,** so that a small difference between the clocks does not start the job too early.
- A failed job is repeated twice, after 0.5 s and 1 s. Finished jobs are deleted, and the last 100 failed ones are kept.
- **After a crash of a worker,** BullMQ gives its jobs to another worker only when their lock ends. With the default of 30 s, the order would be blocked for up to a minute. The lock lasts 10 s here, and is checked every 5 s.
- **Database connections:** a job uses one connection at a time, never two. Up to 40 jobs share the pool of 10 connections and wait a few milliseconds for each other. The pool stays at 10; the load test of Section 10 checks it.

### Methods

| Method | Contract |
|---|---|
| `OffersService.create(tx, { orderId, riderId, attemptNo, distanceM })` | `INSERT … ON CONFLICT DO NOTHING RETURNING`. Then, in a new statement, it checks `active_orders < capacity` and deletes the new offer if the rider is full. Returns the offer, or nothing if the rider or the order already has one, or the rider is full |
| `OffersService.end(tx, offerId, status, now)` | PENDING → ACCEPTED, DECLINED or EXPIRED. ACCEPTED and DECLINED need `expires_at > now`, EXPIRED needs `expires_at <= now`. True if one row changed |
| `OffersService.listOpen(riderId)`, `countByStatus()` | For the endpoint and the metrics |
| `OrderDispatchService.offered / searching / noRider / assign(tx, locked, …)` | Changes `dispatch_status` and writes the event. `assign()` also sets `rider_id` and `assigned_at`, only if `rider_id IS NULL AND status = 'READY'` |
| `OrderDispatchService.findWaiting({ near?, age?, limit })` | Ids of READY orders without a rider and without a PENDING offer. READY for less than 2 minutes first, then the older ones, each group oldest first. `near` is a position: only orders whose restaurant is within the largest ring (7 km), as a straight line calculated in SQL. `age` is `fresh` or `old`: only one of the groups. All filters apply before the limit |
| `OrderStatusService.refundPending(limit)` | In one transaction: up to `limit` orders REFUND_PENDING → REFUNDED, each with its event. Returns their number. If it fails, the whole group is rolled back, and the next run tries it again |
| `RidersService.claim(tx, riderId)` | `active_orders + 1` if below the capacity. Returns `{ hasRoom }`: whether the rider can carry another order. Nothing if they were full |
| `OrderStatusService.cancelUnassigned(id)` | Cancels if the order is still READY, without a rider, and `ready_at` is 30 minutes old. Reason `NO_RIDER_AVAILABLE`. An open offer is cancelled too |
| `LocationService.positionOf(riderId)` | Position of an online rider, or nothing |
| `LocationService.addCarried(riderId, orderId)`, `removeCarried(riderId, orderId)` | Change `rider:{id}:orders`. They never throw |
| `LocationService.onlineIds()` | Ids of all online riders |
| `LocationService.replaceCarried(Map<riderId, orderIds>)` | Writes all these lists in one round trip. An empty list deletes the key |
| `AfterStatusChange.run(change)` | Takes the existing `StatusChange` (order, from, to, event ids, released rider). READY → dispatch job. Rider released → remove the order from their list, matcher job. The method that owns the transaction calls it once, after its commit: `change()`, `cancelUnpaid()`, `cancelUnassigned()`. A request for the current status has no `StatusChange`, so nothing runs |

### Finding candidates

```text
cooling = []
for each ring (2, 4, 7 km), with count = 50:
  1. location.findNearby(restaurant, ring, count) → online riders, nearest first
  2. One query in Postgres keeps those with active_orders < capacity and without a PENDING offer,
     and tells who declined this order or let it expire in the last 2 minutes
  3. An idle rider who is not cooling → score all who are not cooling, done
  4. isComplete is false → count × 4, same ring again
  5. Only busy riders who are not cooling → score them, done. Nobody → next ring
Nobody in any ring → the cooling riders of the last search whose answer is at least 10 s old
```

- **More than 50 unavailable riders:** step 4 looks further until the ring is complete (race test 10). It also does so if all available riders are busy, because an idle one behind them can be better (D21). In the usual case there is one search.
- **Score** = distance in metres, plus 1,500 for a rider who carries an order. The lowest score wins; with equal scores, the nearer rider.
- **Cool-down:** for 10 s after their answer, a rider never gets the same order. Until 2 minutes, only if there is nobody else (D6). Without the 10 s, a lone rider who declines would get the same order again within milliseconds, again and again.

### Dispatching an order

```text
1. Read the order. Not READY, has a rider, or has a PENDING offer → stop.
2. Find candidates, outside of any transaction. Nobody, and the order is already
   NO_RIDER_AVAILABLE → stop, without a transaction.
3. inTransaction:
   a. orders.lock(): the order and the time. Repeat the checks of step 1.
   b. For each candidate, best score first: offers.create(). The first success ends the loop.
   c. Success: dispatch_status = OFFERED, dispatch_attempts + 1, event OFFER_CREATED.
   d. No candidates at all: dispatch_status = NO_RIDER_AVAILABLE and event DISPATCH_NO_RIDER,
      only if it was not already so.
   e. There were candidates, but all got another offer meanwhile: change nothing.
4. After 3e: again from step 2, at most 3 times, so 4 searches in total. The last one ends as 3d.
5. After the commit: expiry job, messages, log line offer.created.
```

**A rider who fills up at the same moment:** the `INSERT` can wait until an accept of the same rider commits, and then succeeds although the rider is now full. The capacity is therefore checked after the `INSERT`, in a new statement, which sees the committed load. From then on it cannot rise, because the new offer takes the rider's only place for an open offer.

**Deadlocks:** in step 3b, an `INSERT` can wait for another transaction that is creating an offer for the same rider. A transaction commits right after its first success, so it never waits while it holds an open offer. One rare case is left: until the commit, a transaction also holds the offer that it deleted because the rider was full. Two transactions that each did this can wait for each other. Postgres then ends one of them after about 1 s, and `inTransaction()` repeats it.

### Matching a rider

```text
1. location.positionOf(rider). Offline → stop.
2. Full, or has a PENDING offer → stop.
3. orders.findWaiting({ near: the rider's position, limit: 50 }).
4. For each order: the complete "Dispatching an order" above, with its own search.
   Stop as soon as this rider has an offer.
```

**The nearest rider still wins:** the matcher only picks the orders. The search decides who gets them, so a free rider next to the restaurant goes before the rider who started the matcher. Then the next order is tried for this rider. The cool-down (D6) is also applied only there.

**No missed order:** the matcher job is added after the commit that made the rider available, and the dispatch job after the commit that made the order READY. Whichever of the two runs later sees both.

### Accepting an offer

```text
1. Read the offer by id and rider. Missing → 404.
2. inTransaction:
   a. orders.lock(): the order and the time `now`.
   b. Read the offer again, now that nobody can change it:
        ACCEPTED                              → 200, same result, nothing changes, no step 3
        EXPIRED, or PENDING and expires_at <= now → 409 OFFER_EXPIRED
        DECLINED, CANCELLED                   → 409 OFFER_NOT_PENDING
      The order has a rider or is not READY   → 409 ORDER_ALREADY_ASSIGNED
   c. offers.end(ACCEPTED)   (1) claim the offer
   d. orders.assign()        (2) claim the order, event RIDER_ASSIGNED
   e. riders.claim()         (3) claim capacity. No row → rollback, 409 RIDER_AT_CAPACITY
   f. Build the Order JSON.
3. After the commit, all at the same time: add the order to rider:{id}:orders, messages,
   matcher job if the rider has capacity left. Then the log line rider.assigned.
4. The service returns the response, ready_at and assigned_at, and whether it was a repetition.
   The controller records the time to assign, but not for a repetition.
```

- **Why lock first, then check:** as for status changes (Section 4). The conditions in the three `UPDATE`s are a second protection. If (1) or (2) changes no row although the check passed, it is a bug: rollback and 500.
- **One time for everything:** `now` is `clock_timestamp()`, read after the lock. It decides whether the offer is still open, and is saved as `responded_at` and `assigned_at`. With two readings, an offer could be accepted just in time and saved with a time after `expires_at`, and the audit of Section 10 would report it.

### Declining and expiry

```text
1. Find the order of the offer (decline: also by rider, else 404).
2. inTransaction: orders.lock(), check (decline: as in accept), offers.end(DECLINED or EXPIRED),
   dispatch_status = SEARCHING, event OFFER_DECLINED or OFFER_EXPIRED.
   Expiry of an offer that is no longer PENDING, or not yet over → nothing.
   Repeated decline → the same 200, no step 3.
3. After the commit: dispatch job for the order, matcher job for the rider, messages.
   Expiry: also the log line offer.expired.
```

### Work after a commit

All steps start at the same time and share **one limit of 1 s**: jobs, `rider:{id}:orders` and messages. When it is over, the request is answered, and what is missing is logged. None of the steps throws. One helper in `queue/` does this for accept, decline, expiry and `AfterStatusChange`.

### Everything that starts dispatch

| What happened | Job | Added by |
|---|---|---|
| Order READY | dispatch | `AfterStatusChange` |
| Offer declined or expired | dispatch, matcher | `offer-response.service` |
| Offer accepted, capacity left | matcher | `offer-response.service` |
| DELIVERED, or cancelled with a rider | matcher | `AfterStatusChange` |
| First ping after being offline | matcher | `LocationService.recordPing()` |
| Any of these was missed | dispatch, every 10 s; every 60 s for orders that are READY for 2 minutes or longer | sweepers `stuck-orders` and `order-timeouts` |

### Sweepers

| Sweeper | Every | Each run |
|---|---|---|
| `expired-offers` | 10 s | PENDING offers that ended more than 1 s ago, at most 500: the expiry above, one by one |
| `stuck-orders` | 10 s | Dispatch job for every fresh waiting order (`age: fresh`), at most 500. Then `rider:{id}:orders` is written again for all online riders and all riders with an order, with `replaceCarried()` |
| `order-timeouts` | 60 s | `cancelUnpaid()` and `cancelUnassigned()` for the orders that are old enough, one by one. Then a dispatch job for every other old waiting order (`age: old`), at most 500 |
| `housekeeping` | 1 h | `refundPending(500)` until nothing is left. Then deletes idempotency keys older than 24 h |

If one order or offer fails, it is logged, and the run continues with the next. Refunds are one transaction per group, so there a failure ends the run.

### Events in `order_events`

| Type | Actor | Payload |
|---|---|---|
| `OFFER_CREATED` | system | `offer_id`, `rider_id`, `attempt`, `dispatch_status: OFFERED` |
| `OFFER_DECLINED` | the rider | `offer_id`, `rider_id`, `attempt`, `dispatch_status: SEARCHING` |
| `OFFER_EXPIRED` | system | as `OFFER_DECLINED` |
| `DISPATCH_NO_RIDER` | system | `attempt`, `dispatch_status: NO_RIDER_AVAILABLE` |
| `RIDER_ASSIGNED` | the rider | `offer_id`, `rider_id`, `attempt`, `dispatch_status: ASSIGNED` |
| `PAYMENT_REFUNDED` | system | empty |

- **`attempt`** is the `attempt_no` of the offer, which is `dispatch_attempts + 1` when it is created. For `DISPATCH_NO_RIDER` it is the number of offers so far.
- **Customers never see `offer_id`, and `rider_id` only after the accept.** The timeline of the Order JSON shows only type and time. When Section 8 replays events, it must copy only `dispatch_status` and `attempt`.

### Messages

| Channel | Message |
|---|---|
| `chan:order:{id}` | `{ "type": "dispatch", "event_id", "dispatch_status", "attempt", "at" }` after `OFFER_CREATED`, `OFFER_DECLINED`, `OFFER_EXPIRED` and `DISPATCH_NO_RIDER`. Never names the rider (§14.2) |
| `chan:order:{id}` | `{ "type": "assignment", "event_id", "rider": { "id", "name", "vehicle" }, "at" }` after `RIDER_ASSIGNED`, instead of a `dispatch` message |
| `chan:ops` | `{ "type": "OFFER_CREATED" \| "OFFER_DECLINED" \| "OFFER_EXPIRED" \| "RIDER_ASSIGNED" \| "DISPATCH_NO_RIDER", "order_id", "offer_id", "rider_id", "attempt", "at" }`. `offer_id` and `rider_id` are `null` for `DISPATCH_NO_RIDER` |

`event_id` is the id of the row in `order_events`, which Section 8 needs as the SSE id. If publishing fails, one line `dispatch.publish_failed` is logged.

### Metrics

| Name | Detail |
|---|---|
| `dispatch_time_to_assign_seconds` | Histogram, from `ready_at` to `assigned_at`, including the time that riders need to decide. Measured at the accept |
| `dispatch_offers` | Number of offers by `status`, counted in Postgres. The result is kept for 10 s, and simultaneous requests share one query, so that requests of `/metrics` cannot use up the connections |
| `queue_jobs` | Jobs per `queue` and `state` (waiting, active, delayed) |

The last two are read at each request of `/metrics` and are the same in every API process. If Postgres or Redis does not answer, they are `NaN`, like the metrics of Section 6.

## Part 4 — Edge cases and failure modes

### Requests

| Request | Result |
|---|---|
| An id that is no UUID | 400 |
| Offer of another rider, or an unknown offer | The same 404 |
| Accept again, or 5 times at once | Every answer is 200 with the same offer; the order is assigned once, the load goes up by 1 |
| Accept again after the order was delivered or cancelled | 200 with the current order. The accept itself did happen |
| Accept after decline, decline after accept | 409 `OFFER_NOT_PENDING` |
| Accept or decline after 30 s | 409 `OFFER_EXPIRED`, whether the expiry job has run or not |
| Accept while offline | 200 (D19) |
| Accept after the order was cancelled | 409 `OFFER_NOT_PENDING` (§12.8) |
| Accept while the rider is full | 409 `RIDER_AT_CAPACITY`. The offer stays open until its time is over |
| List of offers when the time of the offer is over, but the expiry has not run | Empty |
| A body with any content on accept or decline | Ignored |

### Riders and orders

| Situation | Result |
|---|---|
| Nobody within 7 km, or everybody is full or has an offer | `NO_RIDER_AVAILABLE`, one event. A free rider starts the matcher; otherwise the sweeper tries every 10 s |
| All candidates get another offer between the search and the transaction | Search again, at most 3 times |
| A rider fills up between the search and the offer | The capacity is checked again after the `INSERT`; the offer is deleted and the next candidate gets it |
| Rider goes offline between the search and the offer | They get the offer, and it expires if they do not answer |
| Lone rider who declines | Nothing for 10 s, then the same order again |
| A rider near the restaurant is cooling, another one is 6 km away | The other one: all rings are searched first |
| Restaurant beyond latitude 85.05 | Nobody is ever found; the order is cancelled after 30 minutes |
| Order cancelled while it is offered | Offer CANCELLED in the same transaction. The rider can get another order when the sweeper runs: within 10 s, or 60 s if only orders that are READY for 2 minutes or longer wait |
| Rider goes offline with an order | The order stays with them (§12.8) |
| READY for 30 minutes while an offer is open | Cancelled, and the offer too. The accept then gets `OFFER_NOT_PENDING` |

### At the same moment

The order lock lets these run one after the other. The second one sees the result of the first.

| Pair | Result |
|---|---|
| Accept and expiry | At most one wins. Both use a time read after the lock, and both need PENDING. If the expiry comes just too early and the accept just too late, the offer stays PENDING until the sweeper ends it |
| Accept and cancellation by an admin | Accept first: assigned, then cancelled, and the load is released. Cancellation first: accept gets a 409 |
| Accept and the limit of 30 minutes | Accept first: the limit does nothing. The limit first: accept gets a 409 |
| Accept and decline | The first wins, the other gets `OFFER_NOT_PENDING` |
| Dispatch and matcher for the same order | Both search in the same way. One creates the offer, the other finds it and stops |
| Dispatch of two orders with the same nearest rider | One gets the rider, the other takes its next candidate |
| Two accepts of one rider for different orders | Cannot happen, because a rider has one open offer. If it did, the `UPDATE` and the CHECK in Postgres keep the limit (race test 2) |

### Failures

| Failure | Result |
|---|---|
| Redis is down at READY, accept, decline or DELIVERED | The request succeeds: at once if the connection is lost, after at most 1 s if Redis does not answer. The work after the commit is found by a sweeper after Redis is back |
| Redis is down during a dispatch job | The search throws, and the job fails. It never counts as "no riders" |
| Redis loses its data | Riders return with their next ping, sweepers are registered again (Section 6), and they find all orders and offers. Nothing in Postgres is lost |
| Postgres is down or busy | Requests get 503. Jobs are repeated twice, then the sweeper adds them again |
| The worker is down | Accept, decline and late accepts still work, because the API does them. No new offers. Offers that are over stay PENDING and block their riders until a worker runs |
| The worker crashes after the offer was saved, before the expiry job was added | The sweeper ends the offer within about 11 s after its time |
| The worker crashes during a job | Another one takes it over within about 15 s. Every step checks the state again |
| The API crashes between commit and job | The sweeper finds the order within 10 s, or within 60 s if it is READY for 2 minutes or longer |
| A message cannot be published | Logged. Section 8 sends the current state on reconnect |
| The last job of an order fails three times | `job.failed` in the log. The sweeper adds a new one |
| The worker stops during a deploy | Running jobs get 5 s. Delayed jobs stay in Redis for the next worker |
| Old and new version run together during a deploy | The old API adds no jobs. The sweeper of the new worker finds these orders |

### Accepted limits

- **`rider:{id}:orders` can be wrong for up to 10 s** when an accept and a cancellation follow each other closely, or when the sweeper writes the list at the moment of an accept. The customer then misses at most two positions.
- **A sweeper handles at most 500 orders in one run.** With more waiting orders, the rest must wait for a rider who becomes free.
- **During a long overload, orders that are READY for more than 2 minutes wait behind new ones.** After 30 minutes they are cancelled and refunded.
- **Counting offers for `/metrics` reads the whole table.** This is fast for the competition. A real system would keep a counter.
- **Riders who never accept keep orders waiting** until the limit of 30 minutes.
- **One order that fails stops the matcher job of a rider,** and its repetitions usually start with the same order. The sweeper adds a job of its own for each order, so the others are still served.

### Orders that an earlier test left behind

A test of the state machine can leave a READY order without a rider. The next test creates riders at the same place. If the matcher ran for them at once, they would get the old order first and hold it for 30 s, and the new order would be the last in the queue. The limit of 30 minutes only helps between runs. Two rules reduce the risk:

1. **No matcher job when the eval hook creates riders.** §12.5 names only the first ping. The sweeper serves waiting orders within 10 s anyway, but a new order that is READY within a few seconds finds the new riders free.
2. **Fresh orders come first,** and orders that are READY for 2 minutes or longer are retried only every 60 s. A leftover order therefore rarely meets the free riders of a new test, and never goes before its order when a rider becomes free.

The risk is not gone: a leftover order that is younger than 2 minutes counts as fresh, and once a minute an older one can take a rider who is free at that moment.

## Part 5 — Test cases

Integration, race and contract tests use a real Postgres 16 and Redis 7 (Testcontainers). Every file has its own Postgres database and its own Redis database number, because dispatch reads all riders. Tests do not wait 30 s: they write old times into the tables, or start the app with `OFFER_TIMEOUT_SECONDS=2`. Most tests call the services directly; tests that name the *worker* start a real one.

### Unit tests (no Docker)

| File | Cases |
|---|---|
| `score.spec.ts` | Nearer wins; an idle rider at 1,400 m beats a busy one at 0 m, but not at 1,600 m; equal scores → the nearer rider; empty list |
| `transitions.spec.ts` | The table written by hand gets READY → CANCELLED for the system. No other combination changes |
| `public-routes.spec.ts` | No change: finds the three new routes, checks the token and the documented 403 |

### Integration tests

**`jobs.int-spec.ts`**

- The same order added twice while its job waits → one job. Added while it runs → it runs once more afterwards.
- An expiry job starts after its delay, not before.
- Redis stopped → adding returns at once, logs `job.add_failed`, and works again after the return of Redis without a restart. No answer (small TCP proxy, as in Section 6) → returns after 1 s.
- A job that fails is repeated twice, then logged as `job.failed`, and a new job for the same order can be added.
- A worker is killed during a job → another one finishes it within 20 s.

**`dispatch.int-spec.ts`**

- The nearest of several riders gets the offer: row, `attempt_no`, `distance_m`, exactly 30 s between `created_at` and `expires_at`, `dispatch_status`, event, both messages, one expiry job, log line. The message for the order does not name the rider.
- Rings: a rider at 1.5, 3, 6 and 8 km alone → found, found, found, not found.
- Not offered to riders who are full, silent for 60 s, or have an open offer.
- A busy rider is chosen only if no idle one is less than 1.5 km further away in the same ring.
- Cool-down: declined 5 s ago → never; 30 s ago → only if nobody else is in any ring; 121 s ago → normal.
- Order PLACED, cancelled, assigned or already offered → nothing happens. The same if it changes between the search and the lock.
- Nobody → `NO_RIDER_AVAILABLE` and one event, also after five more jobs.
- All candidates are taken between the search and the transaction (forced) → a new search finds the next rider.
- A rider who fills up after the search → no offer for them. Also when the test holds their accept open while the `INSERT` waits: no offer remains, and the next candidate gets it.
- Nobody, and the order is already `NO_RIDER_AVAILABLE` → no lock is taken.
- Redis is down → the job fails and the order does not become `NO_RIDER_AVAILABLE`.

**`rider-offers.int-spec.ts`**

- List: exactly the fields of §11.8; empty without offers and when the time is over; own id → 200, another → 404, admin → 200, unknown rider for an admin → 404, customer and restaurant → 403, no token → 401.
- Accept: response with the Order JSON; offer, order, load and event in Postgres, all with the same time; `rider:{id}:orders`; both messages. A ping afterwards reaches the channel of the order.
- Every row of the request table in part 4. After each error, offer, order, load and events are unchanged.
- Late accept: expiry not yet run and already run → the same `OFFER_EXPIRED`.
- Rider with capacity left → matcher job; full rider → none.
- Decline → the next rider has the offer within 2 s (with a worker).
- Redis stopped, and Redis that does not answer (TCP proxy) → accept, decline, READY and DELIVERED still answer 200, in the second case in less than 2 s.
- Accept and decline repeated → no second message, no second value in the metric, no new job, and a delivered order does not return to `rider:{id}:orders`.
- Payload and actor of every event, as in the table of part 3.
- With `withOneConnection()`: accept and decline work, so no query inside a transaction needs a second connection.

**`offer-expiry.int-spec.ts`**

- With a worker and a timeout of 2 s: nobody answers → EXPIRED, event, message, and the second rider has the offer. The first one does not get it again.
- The expiry of an accepted, declined or cancelled offer, or of one whose time is not over → no change.
- Two riders who never answer → the offers alternate, never two at once.

**`matcher.int-spec.ts`**

- A waiting order gets its offer after each of: DELIVERED, cancelled with a rider, accept with capacity left, first ping after being offline. One test each, with a worker and without the sweeper.
- READY for 1 minute goes before READY for 3 minutes; within a group, the oldest first; an order 8 km away is not offered.
- A nearer idle rider gets the order, and the rider who started the matcher gets the next one.
- Nothing for a rider who is offline, full or has an open offer. An order that they declined 30 s ago goes to another free rider.
- 60 waiting orders 20 km away do not hide one that is near.
- `POST /api/eval/actors` adds no job. A ping of an online rider adds none.

**`dispatch-sweepers.int-spec.ts`**

- Each sweeper with rows just before and just after its limit: offer over for 0.5 s and 2 s; unpaid for 14 and 16 minutes; READY without a rider for 29 and 31 minutes; key of 23 and 25 hours.
- 31 minutes with an open offer → order and offer cancelled, `REFUND_PENDING`, reason `NO_RIDER_AVAILABLE`, `cancelled_by` system. With a rider → no change.
- Refund → `REFUNDED` and one event; the second run changes nothing. A failure (forced) saves nothing, and the next run works.
- An order that is READY for 1 minute gets a job from `stuck-orders`, one of 3 minutes only from `order-timeouts`.
- A leftover order of 3 minutes, two new eval riders, one run of `stuck-orders`, then a new READY order → the new order is offered to the nearest rider.
- `rider:{id}:orders`: a missing order is added, an old one is removed.
- One order whose lock is held by the test → logged, and all others are handled.
- **No jobs at all:** READY orders and expired offers are inserted by SQL → the worker alone brings them to an offer within 15 s.
- After Redis lost its data, all four jobs are registered again.

**Changed files**

- `order-status.int-spec.ts`: READY adds one dispatch job, repeated READY adds none, and a rolled back change adds none.
- `process-role.int-spec.ts`: the worker with all queues exits with code 0 on SIGTERM, also while Redis is down, in less than 12 s.
- `/metrics`: the three new metrics after one accepted and one expired offer. Without Redis or Postgres, all other metrics are still there.

### Race tests

All ten of §21. New ones are in `test/races/dispatch.race-spec.ts`. Each runs 50 times in one test run, except D5.

| §21 | Test | Race | Expected every time |
|---|---|---|---|
| 1 | D1a | 50 riders accept the same offer | One 200, 49 times 404, because the offer belongs to one rider |
| 1 | D1b | Its rider accepts it 50 times | 50 times 200, one event, one message, load + 1 |
| 1 | D1c * | 50 riders, each with an own offer for the same order | One 200, 49 times `ORDER_ALREADY_ASSIGNED`. One rider on the order, load + 1 for them only |
| 2 | D2 * | A rider with capacity 2 accepts 5 offers for 5 orders | Two 200, three times `RIDER_AT_CAPACITY`, `active_orders = 2`, exactly two orders have this rider |
| 3 | D3 | Accept against expiry, `expires_at` from 5 ms before to 5 ms after now | Accepted and assigned, or EXPIRED and `OFFER_EXPIRED`, or still PENDING and `OFFER_EXPIRED`; then the next expiry makes it EXPIRED. Never both. An accepted offer has `responded_at < expires_at` |
| 4 | D4 | 20 dispatch attempts for one order, 5 free riders | One PENDING offer, one event, `dispatch_attempts = 1` |
| 5 | D5 | 100 orders READY at once, 10 riders with capacity 2, a real worker, riders accept everything | 20 orders assigned, all others waiting. Nobody over capacity. A rider never has two open offers (the times are not compared since Section 8, batch B1: an offer reads the clock before it waits for the accept of the one before). 10 rounds per run, and 50 before the batch is closed |
| 6 | R1 | Same `Idempotency-Key`, 20 times | Exists since Section 4 |
| 7 | P1 | Same webhook event, 20 times | Exists since Section 5 |
| 8 | R3, R4 | READY against CANCELLED, by the customer and by an admin | Exist since Section 4. They now also check that a cancelled order never gets an offer |
| 9 | D9 | Cancellation by an admin against accept | Always CANCELLED at the end. Accept gets 200 or `OFFER_NOT_PENDING`. The load is as before |
| 10 | D10 | 60 riders with open offers near the restaurant, one free rider further away in the same ring | The free rider gets the offer. The same with 250 |

\* These two tests need offers that Postgres refuses: two PENDING offers for one order or for one rider. They use a database of their own, in which the test drops the two unique indexes for PENDING offers. This shows that the accept is safe even without these indexes.

Five more:

| Test | Race | Expected every time |
|---|---|---|
| D11 | Accept against decline of the same offer | One 200, one `OFFER_NOT_PENDING` |
| D12 | Dispatch and matcher for the same order and rider | One PENDING offer |
| D13 | Accept against the limit of 30 minutes | Assigned and READY, or CANCELLED with `REFUND_PENDING`. The load fits |
| D15 | The matcher of a rider 6.5 km away against the dispatch of a new order with an idle rider at 100 m | The near rider gets the offer |
| D14 | 20 orders with the same nearest rider, 20 riders | 20 offers, each rider has one |

No race may produce a 5xx.

**Proof that the races find mistakes.** Before the batch is closed, the code is broken on purpose, one change at a time, and then restored:

| Broken | Must fail |
|---|---|
| Accept without the order lock and without its checks and conditions on the order | D1c |
| `riders.claim()` without the condition on the capacity | D2: the CHECK answers with a 500 |
| Accept without the check of `expires_at` | D3 |
| Dispatch without the lock and the second check, and with a plain `INSERT` | D4 |
| Cancellation that does not release the rider | D9 |
| Search that never looks further than 50 riders | D10 |

### Contract and end-to-end test (`test/contract/dispatch.contract-spec.ts`)

Written only from `docs/BRIEF.md`, with the API and a real worker, all steps through HTTP: eval actors → order → signed webhook → READY → `GET /api/riders/:id/offers` is asked until `{ "offers": [{ "offer_id", "order_id" }] }` contains the order → accept → `GET /api/orders/:id` → PICKED_UP → DELIVERED. A second test: the first rider does not answer, and after the timeout another rider has the offer; the late accept of the first gets a 4xx. Section 8 adds the live events of §21.

### Script tests and live checks

- `npm run smoke`: the order of the check is no longer cancelled. It becomes READY, its rider gets the offer within 10 s, accepts it twice, and brings it to DELIVERED. The check of a cancellation gets an order of its own, which is never READY. `smoke.test.mjs` breaks each new step once.
- By hand after the deploy: two eval riders, the first does not answer, and the second gets the offer after 30 s. Then in the logs of the worker: `offer.created`, `offer.expired`, no `job.failed`.

Goal: at least 85 % coverage (statements) of `src/modules/dispatch/` (§21) and `src/queue/`.

## Part 6 — Comparison with the brief and the master plan

**`docs/BRIEF.md`: no mismatch** since the design review; before it, the matcher could pass over the nearest rider (K1). Paths, `{ "offers": [{ "offer_id", "order_id" }] }`, 30 seconds, the radius, "never two riders for one order" and "never more than capacity" are as required. "Nearest" has one exception, which D21 has already decided: an idle rider goes before a busy one who is less than 1.5 km nearer.

**Changes that the answers to parts 1 to 5 already decided**

| Where | Change |
|---|---|
| §5.5 | `orders` and `location` use `queue/jobs.service`; `orders` calls `location` |
| §9.1, §9.3, §9.4, §12.7, §12.8 | READY → CANCELLED by the system after 30 minutes without a rider, reason `NO_RIDER_AVAILABLE`, refund |
| §10.4, §11.9 | A late accept always gets `OFFER_EXPIRED` |
| §12.2 | 10 s pause before the same rider can get the same order again |
| §12.5 | Matcher after an accept with capacity left; order of the waiting orders |
| §21 | Race test 2 drops the PENDING indexes in its own database |

**Twelve more mismatches.** None changes a decision of §26. The owner accepted all recommendations on 2026-12-26. M10 is left to Section 10.

| # | Where | Mismatch | Recommendation |
|---|---|---|---|
| M1 | §12.4, §12.5 | The SQL reads the clock inside each `UPDATE`, sets `assigned_at = now()`, and finds the reason only after an `UPDATE` changed no row. The design reads `clock_timestamp()` once after the lock, checks, and then runs the same guarded `UPDATE`s. With two readings, an offer accepted in the last microsecond could be saved with a time after `expires_at`, and the audit would report it | Update the plan |
| M2 | §12.3, §12.5 | Job id `dispatch-<order_id>`: a job that is added while the first one runs is lost. The design uses BullMQ's deduplication, which keeps it | Update the plan |
| M3 | §12.3, §12.6 | `COUNT 50` per ring is not enough with more than 50 busy riders, as race test 10 requires (left open by Section 6) | Four times as many in the same ring, until it is complete |
| M4 | §12.3, §12.5 | `dispatch_status` after a decline or expiry is not defined. It would stay OFFERED although nobody has an offer | SEARCHING, in the same transaction |
| M5 | §12.3 | Not defined: all candidates get another offer meanwhile, or a rider fills up | Search again, at most 3 times; the `INSERT` checks the capacity again |
| M6 | §11.9 | Decline has no response body and no errors | `{ offer_id, order_id, status }`, same 404 and 409 as accept, repeated decline → 200 |
| M7 | §21, race test 1 | 50 riders accept "the same offer", but an offer belongs to one rider. 49 get a 404 without any race | Keep it, and add the real race: 50 riders with an own offer for one order (D1c) |
| M8 | §19.3 | The same accept 5 times in parallel "expects exactly one success". §11.9 answers every repetition with 200 | Correct §19.3: every answer 200, exactly one assignment |
| M9 | §5.4, §12.5 | "Recovered within 10 s" is not true when a worker crashes during a job: BullMQ first waits for the job's lock | Lock of 10 s instead of 30 s, and name this case with about 15 s |
| M10 | §1.4 | READY to assignment below 2 s cannot be reached by orders that wait for a free rider: 300 orders, 200 places | Section 10 decides how to measure it. No change now |
| M11 | §12.7, §8.2 | The unpaid-orders sweeper also handles the 30-minute limit. A refund writes no event, although every change of an order must | Update §12.7; new event `PAYMENT_REFUNDED` in §8.2 |
| M12 | §23, §25.3 | New log lines `job.add_failed` and `dispatch.publish_failed`; the API reports the metrics of the worker; the smoke check goes to DELIVERED | Add them. The audit in the smoke check follows with Section 10 |

## Tasks

| ID | Task | Plan § | Files | Test | Risk |
|---|---|---|---|---|---|
| 7.1 | `JobsService` with three queues, common base for processors, `publish.ts` | 5.4, 6 | `src/queue/*`, `src/redis/publish.ts`, `src/modules/location/location.service.ts` | `jobs.int-spec.ts` | medium |
| 7.2 | Candidates: search in rings, filter, cool-down, score | 12.2, 12.3 | `src/modules/dispatch/{candidates,score}.ts` | `score.spec.ts`, `candidates.int-spec.ts` (rings, filter, cool-down, 60 and 250 busy riders) | medium |
| 7.3 | Dispatch job: offer in one transaction, no rider, messages | 12.3, 12.6 | `src/modules/dispatch/{dispatch.service,offers.service,dispatch-messages,dispatch.module,dispatch-worker.module}.ts`, `processors/dispatch.processor.ts`, `src/modules/orders/order-dispatch.service.ts`, `src/worker.module.ts` | `dispatch.int-spec.ts`, D4, D10, D14 | high |
| 7.4 | `GET /api/riders/:id/offers` | 11.8 | `src/modules/dispatch/{rider-offers.controller,rider-offers.dto,offers.service,dispatch-api.module}.ts`, `src/api.module.ts` | `rider-offers.int-spec.ts`, `public-routes.spec.ts` | low |
| 7.5 | Accept, `rider:{id}:orders` | 11.9, 12.4 | `src/modules/dispatch/{offer-response.service,offers.service,rider-offers.*}.ts`, `src/modules/riders/riders.service.ts`, `src/modules/orders/order-dispatch.service.ts`, `src/modules/location/location.service.ts` | `rider-offers.int-spec.ts`, D1a–c, D2, D9 | high |
| 7.6 | Decline, expiry job | 11.9, 12.5 | `src/modules/dispatch/{offer-response.service,rider-offers.*}.ts`, `processors/expiry.processor.ts` | `rider-offers.int-spec.ts`, `offer-expiry.int-spec.ts`, D3, D11 | high |
| 7.7 | Matcher, and its start after a ping, accept, decline and expiry | 12.5, 13.1 | `src/modules/dispatch/{matcher.service,offer-response.service}.ts`, `processors/matcher.processor.ts`, `src/modules/location/*` | `matcher.int-spec.ts`, `location.int-spec.ts`, `eval-actors.int-spec.ts`, D12, D15 | medium |
| 7.8 | Work after a status change: READY starts dispatch, a released rider starts the matcher | 5.4, 9.3 | `src/modules/orders/{after-status-change,order-status.service,orders.module}.ts` | `order-status.int-spec.ts`, `matcher.int-spec.ts`, D5, R3, R4 | medium |
| 7.9 | Limit of 30 minutes for orders without a rider | 9.3 | `src/modules/orders/{transitions,order-status.service}.ts` | `transitions.spec.ts`, `dispatch-sweepers.int-spec.ts`, D13 | medium |
| 7.10 | Four sweepers, `refundPending()` | 12.7, 9.5 | `src/modules/dispatch/sweepers/*`, `src/modules/orders/*`, `src/modules/location/location.service.ts` | `dispatch-sweepers.int-spec.ts`, `process-role.int-spec.ts` | medium |
| 7.11 | Metrics, also the time to assign in the controller of the accept | 23 | `src/modules/dispatch/{dispatch-metrics,rider-offers.controller}.ts` | `/metrics` tests | low |
| 7.12 | Contract test, smoke check, README, deployment guide, live checks, ADR, walkthrough answers | 21, 25.3, 28 | `test/contract/dispatch.contract-spec.ts`, `scripts/smoke.mjs` and its test, `README.md`, `docs/*` | `smoke.test.mjs`, live run | low |

## Batches

- [x] **B1** — 7.1, 7.2: queues and the choice of the rider. Both work without changing an order.
- [x] **B2** — 7.3, 7.4: an offer is created and can be read.
- [x] **B3** — 7.5: accept. Alone, because it is the most important transaction of the project.
- [x] **B4** — 7.6: decline and expiry. High risk; needs B2 for the next rider and B3 for the race against the accept.
- [x] **B5** — 7.7, 7.8: everything that starts dispatch by itself.
- [x] **B6** — 7.9, 7.10: time limits and sweepers. The sweeper calls the time limit.
- [x] **B7** — 7.11, 7.12: delivery. Separate because it can fail for reasons outside the code.

Every batch can be pushed when it is closed. Nothing starts dispatch on the live server before B5, so no offer exists there before accept, decline and expiry work. After B5 and before B6, a missed job is not repaired, and a READY order from before B5 stays waiting unless a rider near it becomes free.

## Definition of done

- [x] All batch tests green, full suite green; race tests pass 50 times each
- [x] Coverage of `src/modules/dispatch/` and `src/queue/` at least 85 % (statements)
- [x] Code review report saved in `docs/reviews/section-07/` and resolved for every batch
- [x] Deployed; live check passed, including an offer that moves to the next rider
- [x] Drift check run and resolved
- [x] PROGRESS.md updated
- [x] Owner given explanation + judge questions
- [x] ADR `docs/adr/0003-dispatch-safety-in-postgres.md` and walkthrough notes written

## Notes and review findings

(One line per completed task and per review finding accepted / rejected, with date.)

**B1 (2026-12-26)** — report: `docs/reviews/section-07/B1-code-review.md`

- 7.1 done: `JobsService` adds the three kinds of jobs, `QueueProcessor` with `@JobProcessor()` is the base of all processors and of `RepeatingJob`, `publish()` and `runCommands()` moved out of `LocationService`. Tests: `jobs.int-spec.ts` (Redis database number 6); the existing tests of the location and the offline sweeper pass with the same expectations.
- 7.2 done: `Candidates.find()` searches the rings, filters in Postgres and applies the cool-down; `byScore()` sorts. Tests: `score.spec.ts`, `candidates.int-spec.ts` (Redis database number 7).
- Proven: adding a job through the shared Redis connection fails at once while Redis is down, and works again without a restart.
- Finding 1 (with more than 50 riders nearby, a busy rider could go before an idle one): accepted, fixed with a test. The search goes on while all available riders are busy; steps in part 3 and master plan §12.3 updated.
- Differences from this file, approved by the owner with the batch plan (2026-12-26):
  - Two more files: `queue/queue-processor.ts` and `redis/run-commands.ts`.
  - The queue depth is built with its metric in 7.11, not in 7.1.
  - The helper for the shared limit of 1 s for all work after a commit is built in 7.3, its first use.
  - Cooling riders come from the last search, which is the largest one.
  - A failure that is repeated is logged as `job.retried` (warn), and only the last one as `job.failed` (§23).
- Changed while building: the crash of a worker is tested by holding back its connection to Redis, not by cutting it for good. With a permanent cut, BullMQ never stopped trying, and the test run did not end.
- Measured: another worker takes over the job of a crashed one after 10.0 to 15.0 s (five runs).
- Proof that the tests find mistakes, then undone: with a job id instead of deduplication, without the limit of 1 s, without the larger search, and without the pause of 10 s, the matching tests fail.
- Tried by hand with the built app: a rider went offline 60.8 s after the only ping, and Ctrl+C ended the app with code 0.
- For B2: load `JobsModule` and `Candidates` in `DispatchModule`. Processors use `@JobProcessor()` and extend `QueueProcessor`; do not override `onFailed()` or `onConnectionError()`, because BullMQ finds them by their decorator.
- For the first batch in which the API loads `JobsModule` (B3 at the latest): `fakeStores()` has a Redis that BullMQ does not recognise. BullMQ would then connect to `localhost:6379` in the unit tests.

**B2 (2026-12-26)** — report: `docs/reviews/section-07/B2-code-review.md`

- 7.3 done: `DispatchService.dispatch()` offers an order to the best rider in one transaction, `OrderDispatchService` changes the order, `afterCommit()` limits the work after the commit to 1 s, `DispatchProcessor` takes the jobs. Tests: `dispatch.int-spec.ts` (Redis database number 8), `after-commit.spec.ts`, races D4, D10 and D14 (number 9).
- 7.4 done: `GET /api/riders/:id/offers`. Tests: `rider-offers.int-spec.ts`, `public-routes.spec.ts` (unchanged).
- Finding 1 (a failing test leaves its worker open): accepted, fixed with `finally`.
- Finding 2 (no test for the rare deadlock of two dispatches): accepted, test added. It checks that Postgres reported `40P01`.
- Answers of the owner with the batch plan (2026-12-26): the deadlock is repeated, without savepoints; 4 searches in total; `offer_id` and `rider_id` are `null` in the ops message `DISPATCH_NO_RIDER`. Part 3 is updated.
- Differences from this file, approved by the owner with the batch plan:
  - The API does not load `DispatchModule` yet, only `OffersModule` and `RidersModule`.
  - More files: `queue/after-commit.ts`, `RidersService.exists()` for the 404 of an admin.
  - The shutdown limit of 12 s in `process-role.int-spec.ts` moved here from B6.
  - Rings, cool-down and busy riders are tested only in `candidates.int-spec.ts`.
- Changed while building: workers in tests take no dispatch jobs unless they ask for it (`dispatches: true`), because the real processor would take the jobs of `jobs.int-spec.ts`. `createTestModule()` loads one module to call its services directly.
- Proof that the tests find mistakes, then undone: without the lock, the second check and `ON CONFLICT`, D4 and D14 fail; with a search that stops at 50 riders, D10 fails; without the capacity check after the `INSERT`, two tests fail; without the repetition after a deadlock, its test fails.
- Tried by hand with the built app: the nearer of two eval riders got the offer after a job was added.
- For B3: the API then needs `DispatchModule`, so solve the fake Redis of the unit tests first (note of B1). `DispatchEvent` in `order-dispatch.service.ts` has only the two types of B2; `RIDER_ASSIGNED` needs another message for the order channel.
- For B4: add the expiry processor to `DispatchWorkerModule`. Until then, an offer stays PENDING when its time is over.

**B3 (2026-12-27)** — report: `docs/reviews/section-07/B3-code-review.md`

- 7.5 done: `OfferResponseService.accept()` ends the offer, assigns the order and raises the load in one transaction, then adds the order to `rider:{id}:orders` and publishes. Tests: `rider-offers.int-spec.ts` (now with Redis database number 10), races D1a, D1b, D1c, D2 and D9.
- Finding 1 (D9 could fail on a slow computer although the code is correct): accepted, fixed. Either side can get the head start, and its step doubles until the other side wins.
- Answer of the owner with the batch plan (2026-12-26): a failed write of `rider:{id}:orders` is logged as `location.carried_failed` (§23).
- Differences from this file, approved by the owner with the batch plan:
  - The matcher job after an accept, with its test, comes in 7.7, and `removeCarried()` in 7.8.
  - The accept does not return `ready_at`, `assigned_at` and whether it was a repetition. 7.11 adds what the metric needs.
  - `OffersService.end()` takes only ACCEPTED. 7.6 adds DECLINED and EXPIRED.
  - `DispatchMessages` is a service, which publishes and logs a failure itself.
  - A body that is not valid JSON gets the 400 of every endpoint (§10.4). Any other body is ignored.
- Changed while building:
  - Two classes for offers were renamed (`OfferPickupDto`, `OfferDropoffDto`). Since B2 they had the same names as those of the Order JSON, so `/docs` showed wrong fields for `pickup` and `dropoff` of an order. The API documentation needs a different class name for every shape.
  - D9 gives the accept a head start instead of starting each side first in half of the rounds: the cancellation always won. The test now checks that both results happen.
- The fake Redis of the unit tests (note of B1) is now a real client that is already closed. BullMQ accepts it and opens no connection.
- Proof that the races find mistakes, then undone: without the lock, checks and conditions on the order, D1c fails; without the condition on the capacity, D2 fails; without the release after a cancellation, D9 fails. In the first two cases Postgres still refused the wrong rows, with a 500.
- Tried by hand with the built app: offer, accept twice, ping, PICKED_UP, DELIVERED. The order channel got one `assignment` and the position.
- For B4: `accept()` shows the pattern for decline and expiry. `needsAccept()` has the checks that a decline shares.
- For B5: `riders.claim()` returns only whether it worked. The matcher job needs to know whether there is room left. Until `removeCarried()` exists, a delivered order stays in `rider:{id}:orders`.

**B4 (2026-12-27)** — report: `docs/reviews/section-07/B4-code-review.md`

- 7.6 done: `OfferResponseService.decline()` and `expire()` end an offer, set the order back to `SEARCHING` in the same transaction, then publish and add a dispatch job. `ExpiryProcessor` takes the delayed jobs. Tests: `rider-offers.int-spec.ts`, `offer-expiry.int-spec.ts` (Redis database number 11), races D3 and D11.
- Review: no findings.
- Differences from this file, approved by the owner with the batch plan (2026-12-27):
  - "The offers alternate" is tested without a worker, and the test moves the saved times 31 s into the past. With a timeout of 2 s, both riders would still be in their pause of 10 s.
  - D3 has no fixed window of 5 ms. The time that is left is adjusted after each round, like the head start in D9, and the test checks that both sides win. D9 and D11 share the same helper (`Balance`).
  - The matcher job after a decline and an expiry comes in 7.7.
- Proof that the races find mistakes, then undone: without both checks of `expires_at` in the accept, D3 fails; with a decline without the lock, the second read and the conditions, D11 fails.
- Tried by hand with the built app: after a decline, the next rider had the offer after 73 ms. Nobody answered it, `offer.expired` came 30.2 s after the offer, and a late accept got `OFFER_EXPIRED`.
- For B5: add the matcher job in `searchAgain()`, which decline and expiry share, and in `announceAssignment()` for the accept.
- For B6: the sweeper for expired offers can call `expire()` for each offer. It does nothing if the offer has already ended.

**B5 (2026-12-27)** — report: `docs/reviews/section-07/B5-code-review.md`

- 7.7 done: `MatcherService.match()` finds waiting orders for a rider and runs the normal dispatch for them. It starts after the first ping after being offline, an accept with room left, a decline and an expiry. Tests: `matcher.int-spec.ts` (Redis database number 12), `location.int-spec.ts`, `eval-actors.int-spec.ts`, `rider-offers.int-spec.ts`, `offer-expiry.int-spec.ts`, races D12 and D15.
- 7.8 done: `AfterStatusChange` starts dispatch for a READY order. After DELIVERED, or a cancellation with a rider, it removes the order from `rider:{id}:orders` and starts the matcher. Tests: `order-status.int-spec.ts`, `matcher.int-spec.ts`, races D5 and "R3 and R4" with a worker (Redis database number 13).
- Finding 1 (one order that fails stops the matcher job): **not fixed**, documented as a limit in part 4. Going on after a failure could take minutes while Redis does not answer.
- Finding 2 (`claim()` in part 3 was outdated): accepted, corrected.
- Differences from this file, approved by the owner with the batch plan (2026-12-27):
  - `findWaiting()` has no `age` yet, and `near` is required. 7.10 adds what the sweepers need.
  - `claim()` returns `{ hasRoom }`.
  - R3 and R4 are unchanged. Their check with offers is a test of its own in `dispatch.race-spec.ts`, because it needs a worker. After a cancellation by an admin, an offer can exist, but it is CANCELLED.
  - More files: `database/distance.ts` (the distance in SQL, now shared with the restaurant list) and `Candidates.isAvailable()`.
  - Decline, expiry and READY are also tested with a worker.
- Proof that the tests find mistakes, then undone: a matcher that passes over the search fails D15; the distance checked after the limit, no matcher job after an accept, and jobs added inside the transaction each fail their tests. D5 does not notice a missing matcher job after an accept, because its many READY orders fill the riders anyway.
- D5 ran 50 rounds in five extra runs without a failure.
- Tried by hand with the built app: one rider, three orders. The next offer came about 30 ms after an accept and after a delivery, and `rider:{id}:orders` was empty at the end.
- For B6: until then, a missed job is not repaired, a lone rider who declines does not get the order again, and READY orders are not cancelled after 30 minutes. Redis database numbers 14 and 15 are the last free ones for tests.

**B6 (2026-12-27)** — report: `docs/reviews/section-07/B6-code-review.md`

- 7.9 done: `OrderStatusService.cancelUnassigned()` cancels and refunds an order that is READY for 30 minutes without a rider, also while an offer is open. Tests: `transitions.spec.ts`, `order-status.int-spec.ts`, `dispatch-sweepers.int-spec.ts`, race D13.
- 7.10 done: the four sweepers in `dispatch/sweepers/`, `refundPending()`, and the rebuild of `rider:{id}:orders`. Tests: `dispatch-sweepers.int-spec.ts` (Redis database number 14), `process-role.int-spec.ts` (number 15).
- Review: no findings.
- Answers of the owner with the batch plan (2026-12-27): three new log lines (§23); housekeeping refunds first and then deletes the keys, so that a problem with the keys never delays a refund.
- Differences from this file, approved by the owner with the batch plan:
  - More methods: `findUnpaid()`, `findUnassigned()`, `findOverdue()`, `findCarried()`, `addOrderEvents()`, `CreateOrderService.deleteOldKeys()`, and `RepeatingJob.forEach()`, which logs a failure and goes on.
  - Refunds skip orders that are locked. The next run finds them.
  - Tests with a worker run without these sweepers unless they ask for them (`sweeps: true`), because a sweeper would hide a missing job.
  - `process-role.int-spec.ts` uses a database with tables, because the sweepers start at once.
- Changed while building:
  - `isWaitingForPayment()` now requires PLACED. Before, it asked the transition table, and the new transition would have let `cancelUnpaid()` cancel a READY order.
  - `findCarried()` was `carriedOrders()` in the batch plan. One test covers both the shared sweepers of two workers and the loss of the data of Redis.
- Proof that the tests find mistakes, then undone: without the lock and the check of the rider, D13 fails; with the old `isWaitingForPayment()`, with a `forEach()` that stops at a failure, and with a `stuck-orders` that ignores the age, the matching tests fail.
- Tried by hand with the built app: a READY order without a job had an offer after 5 s, and an order of 31 minutes was cancelled 44 s after it was added.
- For B7: the test Redis has no free database number left, so start it with more (`--databases`) for the contract test with a worker. After the first deploy with B6, the worker cancels and refunds old waiting orders on the live database.

**B7 (2026-12-27)** — report: `docs/reviews/section-07/B7-code-review.md`

- 7.11 done: `DispatchMetrics` reports the time to assign, the offers by status and the jobs by queue and state. The controller of the accept records the time, once per order. Tests: `dispatch-metrics.int-spec.ts` (Redis database number 17).
- 7.12 done: contract test with a separate worker (`dispatch.contract-spec.ts`, number 16), ninth smoke check from READY to DELIVERED (`smoke.test.mjs`; each new step is broken at least once), ADR 0003, walkthrough answers on dispatch, README and deployment guide.
- Finding 1 (in the live check with two riders, the second one can go offline before the offer moves): accepted, the guide says to send the location again.
- Finding 2 (the walkthrough left out that the cool-down lasts 2 minutes): accepted, corrected.
- Answers of the owner with the batch plan (2026-12-27): the smoke check uses a random place in the Atlantic in every run, because the rider of the last run can still be online; buckets of the time to assign from 0.5 s to 30 minutes.
- Differences from this file, approved by the owner with the batch plan:
  - The cancelled order of the smoke check stays as it was, and a second order is delivered, as §25.3 says.
  - More files: `common/metrics/value-or-nothing.ts`, shared with the metrics of the location, and a test file for the metrics.
  - `accept()` returns the finished duration instead of both times and a flag.
  - Each read for `/metrics` has a limit of 5 s.
- The test Redis now has 32 databases. Numbers from 18 are free.
- Proof that the tests find mistakes, then undone: a repeated accept that is recorded and counts that are not kept each fail their test; without the limit of 5 s, the test run hangs. The contract test does **not** notice a missing dispatch job after an expiry, because the matcher job for the first rider finds the order too. Without both jobs it fails.
- Coverage (statements), measured with the integration, race and contract tests: `src/modules/dispatch/` and `src/queue/` together 99.7 %.
- Tried by hand with the built app: the smoke check twice in a row, and all commands of the README.
- Live, on commit `1912d40` (B1 to B6): smoke check 9 of 9. With two riders, the second one had the offer 30.7 s after READY, and the late accept got `OFFER_EXPIRED` (order `99bbd04f-e553-43c5-a440-b0d81e49292e`).

**Live check (2026-12-27)**, on commit `813330f` (all batches)

- Smoke check 9 of 9. With two riders, the second one had the offer 31.9 s after READY, and the late accept got `OFFER_EXPIRED` (order `d01a6d6e-80ec-4faf-b8eb-b31f5a9e585c`).
- `/metrics` counted exactly these checks: 2 more accepted offers, 1 more expired, 2 times to assign. No job was stuck.
- The owner checked the log of `worker` on Railway: the lines `offer.created` and `offer.expired` are there, and no `job.failed`.

**Drift check (2026-12-27)** — report: `docs/reviews/section-07/drift.md`

- No mismatch with the brief. All 9 items accepted and fixed, only texts: master plan §5.5, §12.4, §12.5, §12.7, §28 (rare deadlocks, at most one of accept and expiry, refunds), `/docs` (both time limits that cancel an order), walkthrough (first ping after being offline), deployment guide, README, ADR 0003 and part 4 of this file. No endpoint behaves differently.
- A matcher job for a rider whose offer was cancelled with its order: **not added**. The sweepers find an order for them.

**Design review (2026-12-26)** — reports: `docs/reviews/section-07/design-comprehension.md` (C) and `design-critic.md` (K). All decided by the owner. No finding contradicts the brief. The new rule for K2 and K4 did not fit D31 in §26 ("within 10 s"); the owner extended D31: 60 s for an order that is READY for 2 minutes or longer.

- K1, C1 (the matcher passes over the nearest rider; its cool-down is unclear): accepted. The matcher only picks orders, and the normal dispatch decides who gets them. Race D15 added.
- K2, K4 (leftover orders that were never offered come first; declined orders always come last): accepted, new rule: READY for less than 2 minutes first, older ones retried every 60 s. Reading more than 500 orders per run **rejected**, documented as a limit.
- K3 (a full rider can get an offer): accepted, capacity checked after the `INSERT` in a new statement.
- K5 (retries of the sweeper slow down new orders): no transaction for an order that is already `NO_RIDER_AVAILABLE`: accepted. Priorities for jobs **rejected**, because a waiting job with a low priority would swallow an urgent one for the same order. Section 10 measures it.
- K6, C8 (limit of 1 s only for adding jobs): accepted, one shared limit for all work after a commit.
- K7 (`/metrics` counts all offers every time): accepted, kept for 10 s.
- C2 (`findWaiting()` not defined): accepted.
- C3 (race D3 can fail with correct code): accepted, third result allowed.
- C4 (repeated accept or decline): accepted, no work after the commit.
- C5 (content of the events): accepted, table in part 3.
- C6 (who records the time to assign): accepted, the controller.
- C7 (no method for refunds): accepted, `refundPending()`.
- C9 (tests of 7.2 need code of 7.3): accepted, `candidates.int-spec.ts` added.
- C10 (messages of an accept): accepted.
- C11 (input and callers of `AfterStatusChange`): accepted.
- C12 (`replaceCarried()`): accepted.
