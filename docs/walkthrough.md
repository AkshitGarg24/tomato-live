# Walkthrough notes

Answers to likely questions, with links to the code and tests. Each section adds its part when it is built. The three questions that the brief announces are answered under [double assignment](#how-is-double-assignment-prevented), [late accepts](#what-happens-when-a-rider-accepts-after-the-timeout) and [location writes](#how-do-location-writes-scale).

## Orders and state machine (Section 4)

Background: [ADR 0001](adr/0001-order-state-in-postgres.md).

### How are illegal status changes rejected?

All legal changes, and who may make them, are in one table: [`transitions.ts`](../apps/api/src/modules/orders/transitions.ts). The role check, the check of the change and the list `details.allowed` in the error read this table. Two special cases are written next to it, in the same file: PLACED can never be requested, and ACCEPTED can be requested, but only a payment sets it.

- An illegal change gets `409 INVALID_TRANSITION`.
- A customer or restaurant that cancels too late gets `409 CANCELLATION_NOT_ALLOWED`.
- A role that may never request a status gets `403`.
- An order that the caller may not see gets the same `404` as a missing one.
- Requesting the status that the order already has gets `200` and changes nothing. The exception is PLACED: requesting it is always `409 INVALID_TRANSITION`.

**Test:** [`transitions.spec.ts`](../apps/api/test/unit/transitions.spec.ts) compares all 144 combinations of old status, new status and role with a second table written by hand.

### How does an order become ACCEPTED?

Only through a successful payment. Before it, a restaurant that requests ACCEPTED gets `409 PAYMENT_REQUIRED`. The [payment webhook](#payments-section-5) calls the method [`acceptPaid()`](../apps/api/src/modules/orders/order-status.service.ts), the only code that sets ACCEPTED.

### How are duplicate orders prevented?

The client sends an `Idempotency-Key`. The first statement of the transaction inserts this key, and the order and its response are saved in the same transaction: [`idempotency.ts`](../apps/api/src/modules/orders/idempotency.ts), [`create-order.service.ts`](../apps/api/src/modules/orders/create-order.service.ts).

- **Repeated later:** the stored first response comes back, with the header `Idempotent-Replayed: true`.
- **Sent at the same time:** the second `INSERT` waits until the first transaction ends, and then the stored response comes back.
- **First request failed:** its key was rolled back too, so the same key works again.
- **Same key, other body:** `422 IDEMPOTENCY_KEY_REUSED`. The body is compared by a hash of its normal form, so another field order or `qty` instead of `quantity` still counts as the same body.

Without a key, every request creates an order. The brief names the header but does not say that it is required.

**Test:** race R1 sends 20 identical requests at once, 50 times. Each time there is one order and 19 repeated responses.

### What happens when two changes arrive at the same time?

The first one locks the order row. The second one waits, then sees the new status and is checked against it.

- READY against a cancellation by the customer: exactly one succeeds, the other gets a `409`.
- DELIVERED sent 10 times at once: 10 times `200`, but one event, and the rider is released once.

**Test:** [`orders.race-spec.ts`](../apps/api/test/races/orders.race-spec.ts), races R3 to R7.

### Why is the time read after the lock?

`now()` in Postgres is the start of the transaction. A request that waited for the lock would save a time from before the change it waited for, and the timeline would be in the wrong order. The code therefore reads `clock_timestamp()` after it has the lock: `lock()` in [`orders.service.ts`](../apps/api/src/modules/orders/orders.service.ts).

### What if the server crashes in the middle?

Before the commit, nothing is saved: no order, no event, no key, no change of the rider. After the commit, everything is saved. Work that follows the commit, such as starting dispatch, can be missed; [sweepers](#what-if-the-server-crashes-between-the-commit-and-the-job) find such orders.

### What if the database is busy?

A request waits at most 5 s for a lock or a connection and then gets `503`. A deadlock is repeated up to 3 times before that: [`transaction.ts`](../apps/api/src/database/transaction.ts). A `503` means that nothing was saved.

**Test:** [`transaction.int-spec.ts`](../apps/api/test/integration/transaction.int-spec.ts).

## Payments (Section 5)

Background: [ADR 0002](adr/0002-webhook-duplicates.md).

### How are forged webhooks rejected?

The provider signs the text `<t>.<body>` with a shared secret (HMAC-SHA256), and sends `t` and the signature in the header `X-Signature`. We calculate the signature ourselves and compare: `verify()` in [`signature.ts`](../apps/api/src/modules/payments/signature.ts).

- A missing, malformed or wrong signature gets `400 INVALID_SIGNATURE`. So does a changed body or a changed `t`, because both are part of the signed text.
- The time is checked before the signature. If `t` is more than 300 s away from our time, the answer is therefore `400 SIGNATURE_EXPIRED`, also for a forged webhook.
- The comparison uses `timingSafeEqual`. Its duration does not depend on how many characters are right, so an attacker cannot guess the signature step by step.
- All this happens before the JSON is parsed and before the first query. A forged request costs no database connection.

**Test:** [`signature.spec.ts`](../apps/api/test/unit/signature.spec.ts) uses examples calculated with `openssl`. The [contract test](../apps/api/test/contract/payments.contract-spec.ts) repeats the flow of the brief with its real secret.

### Why does the webhook read the raw bytes?

The signature belongs to the exact bytes that were sent. If we parsed the JSON and wrote it again, spaces or the form of numbers could change, and a valid signature would no longer match. The path of the webhook therefore has its own body parser in [`bootstrap.ts`](../apps/api/src/bootstrap.ts), which keeps the bytes. All other endpoints use the normal JSON parser.

### How are repeated webhooks rejected?

Two checks work together:

1. **Time window:** if `t` differs from our time by more than 300 s, the answer is `400 SIGNATURE_EXPIRED`. An old captured webhook is useless.
2. **Event id:** it is the primary key of `webhook_events`. An event that was already saved gets `409 DUPLICATE_EVENT`, also if it is signed again days later.

### What if the same webhook arrives 20 times at once?

One request gets `200`, the other 19 get `409`. The first statement of the transaction inserts the event id. Requests with the same id wait at this `INSERT` until the first transaction ends: `process()` in [`webhook.service.ts`](../apps/api/src/modules/payments/webhook.service.ts). A check with `SELECT` before the `INSERT` would not be enough, because several requests could all see that the event does not exist yet.

**Test:** race P1 in [`payments.race-spec.ts`](../apps/api/test/races/payments.race-spec.ts), 50 times. We replaced the `INSERT … ON CONFLICT` with `SELECT` and `INSERT` as a trial, and P1 failed.

### What if the server crashes while it processes a payment?

The event, the payment, the order and its timeline are saved in one transaction. Before the commit, nothing is saved, also not the event id. The provider can send the same event again, and it is processed normally. After the commit, everything is saved, and a repetition gets `409`.

### What if the customer cancels at the same moment?

Both changes lock the order, so one waits for the other. The result is the same in either order: the order is CANCELLED, the payment is recorded, and `payment_status` is `REFUND_PENDING`. The money is never lost. The same is true for a payment that arrives long after the cancellation.

**Test:** races P3 (customer) and P4 (timeout of an unpaid order).

### What if the amount is wrong, or an order is paid twice?

- **Another amount:** the order is paid, and the payment is marked with `amount_mismatch`. The customer has paid, so rejecting the webhook would only hide the money.
- **An amount that is not possible,** such as 0 or a text: `400 VALIDATION_FAILED`, and nothing is stored.
- **Second payment with a new event id:** `200`, recorded as `DUPLICATE_PAYMENT`. The order does not change.
- **Unknown order:** `200 ignored`. The log line `webhook.ignored` has the event id, the order id and the amount.

### The secret is public. Is that a problem?

On the judged server, yes: the brief publishes the secret, so anybody who knows an order id can pay that order. This is a rule of the competition. The secret is an environment variable, so a real server uses a private one, and all checks work without a change of the code.

## Rider locations (Section 6)

### How do location writes scale?

A ping never writes to Postgres, and does not read from it either: the token alone tells who the rider is. `recordPing()` in [`location.service.ts`](../apps/api/src/modules/location/location.service.ts) sends all its commands to Redis in one network round trip. They store the position (`geo:riders`), the last-seen time (`riders:last_seen`) and the latest position with speed and heading (`rider:{id}:loc`). Only if the rider carries orders, a second round trip publishes the position to them. The first ping after being offline also adds a job that looks for a waiting order for this rider. The request waits for this at most 1 s, also if Redis is slow.

- **Old positions are replaced.** The data grows with the number of riders, not with the number of pings.
- **More API servers can be added,** because they keep no positions in their own memory.
- **Our estimate for today's peak** is about 5,000 riders online, each sending every 5 s: about 1,000 pings per second. Ten times that is about 10,000. The assumptions are in the [master plan, §13.3](TOMATO_LIVE_MASTER_PLAN.md#133-how-location-writes-scale). These numbers are calculated, not measured. The [load test](load-test-report.md) measured only the scale of the judges' scenario: 100 riders, about 20 pings per second.
- **When one Redis is no longer enough,** each city gets its own, because an order is never offered to a rider in another city. Riders without an order can also send less often.

**Test:** [`location.int-spec.ts`](../apps/api/test/integration/location.int-spec.ts) runs with a database that answers no query, and records the commands that Redis receives.

### Why Redis GEO and not PostGIS?

PostGIS stores positions in Postgres. Every ping would be a write to disk, in the same database that must stay fast for orders and payments. A position is replaced after 5 s, so it does not need that safety: if Redis loses it, the next ping brings it back. We search only for riders within a radius, and Redis GEO can do that. PostGIS would be better for areas with a complex shape or for a history of positions; we need neither.

### How do riders go offline?

A rider who is silent for 60 s is offline. A job in the worker runs every 5 s, removes these riders from `geo:riders` and `riders:last_seen`, and publishes `RIDER_OFFLINE`: [`offline-sweeper.ts`](../apps/api/src/modules/location/offline-sweeper.ts). The next ping brings the rider back.

The search for nearby riders does not depend on this job. `findNearby()` checks the last-seen time itself, so a rider who is silent for 61 s is never found, even if the worker is down. The metric `riders_overdue` shows when the job has stopped.

**Test:** [`offline-sweeper.int-spec.ts`](../apps/api/test/integration/offline-sweeper.int-spec.ts) and [`nearby-riders.int-spec.ts`](../apps/api/test/integration/nearby-riders.int-spec.ts).

### What if a ping and this job run at the same moment?

One of them runs completely before the other. The ping is a Redis transaction (`MULTI`), and the job finds and removes silent riders in one Lua script. Redis runs nothing else in between. If the ping is first, the rider stays. If the job is first, the rider is removed, and the ping puts them back.

With separate commands, the job could read that a rider is silent, then the ping arrives, and then the job removes a rider who is active.

**Test:** races L1 to L3 in [`location.race-spec.ts`](../apps/api/test/races/location.race-spec.ts), 50 times each. We replaced the script with separate commands as a trial, and L1 and L2 failed.

### What if Redis fails or loses its data?

- **Not reachable:** a ping gets `503`, and the rider's app can send it again. The search throws an error, so an outage never looks like "no riders nearby".
- **Back again:** the app reconnects by itself. Each rider is online again with their next ping, within 5 s.
- **Data lost:** the repeating job was stored in Redis too, and is gone. The worker therefore registers it at the start and after every reconnect: [`repeating-job.ts`](../apps/api/src/queue/repeating-job.ts). Orders and payments are in Postgres and are not affected.

**Test:** "after Redis lost its data" in `offline-sweeper.int-spec.ts`, and "with a Redis of its own" in `location.int-spec.ts`.

## Dispatch (Section 7)

Background: [ADR 0003](adr/0003-dispatch-safety-in-postgres.md).

### How is double assignment prevented?

An accept is one Postgres transaction: `accept()` in [`offer-response.service.ts`](../apps/api/src/modules/dispatch/offer-response.service.ts).

1. It locks the order row. Every other change of this order waits here.
2. It reads the offer and checks: the offer is still open, its time is not over, and the order has no rider.
3. It changes three rows: the offer becomes ACCEPTED, the order gets the rider, and the number of orders of the rider goes up by 1. Each `UPDATE` repeats its condition, such as `rider_id IS NULL`.
4. If one of them changes no row, everything is undone.

Below that, Postgres has its own rules, which also stop code with a mistake: one open and one accepted offer per order, and one open offer per rider (unique indexes).

Redis takes no part in this decision. It only suggests which riders are near.

**Test:** races D1a, D1b and D1c in [`dispatch.race-spec.ts`](../apps/api/test/races/dispatch.race-spec.ts), 50 times each. In D1c, 50 riders each have an offer for the same order, and exactly one gets it. The unique indexes would refuse these offers, so this test removes them first. We removed the lock and the checks as a trial, and D1c failed.

### How do you prevent that a rider gets too many orders?

The accept raises the counter only with `WHERE active_orders < capacity`. If no row changes, the rider gets `409 RIDER_AT_CAPACITY`, and nothing is saved. The rule `CHECK (active_orders <= capacity)` in the table is the second protection. Delivering or cancelling an order lowers the counter in the same transaction as the new status.

A full rider also gets no offers: the capacity is checked when we search, and again after the offer was inserted.

**Test:** race D2. A rider with room for 2 orders accepts 5 offers at once, and gets exactly 2.

### What happens when a rider accepts after the timeout?

They get `409 OFFER_EXPIRED`, and nothing changes. The accept compares `expires_at` with the time of the database, read after the lock. It does not need the job that marks the offer as EXPIRED, so a late accept fails even if the worker is down.

That job runs 30.2 s after the offer was created: `expire()` in the same file. It locks the order too, so an accept and the expiry at the same moment run one after the other. At most one of them succeeds. After an expiry, the order goes to the next rider at once. For 2 minutes, the rider who did not answer gets this order again only if nobody else is available, and never within the first 10 seconds.

**Test:** race D3 starts both at the end of the 30 s, 50 times. The [contract test](../apps/api/test/contract/dispatch.contract-spec.ts) lets a rider wait too long, with a real worker: the next rider gets the offer, and the late accept is refused.

### How is the rider chosen?

[`candidates.ts`](../apps/api/src/modules/dispatch/candidates.ts) searches within 2 km, then 4 km, then 7 km. Redis returns the online riders, nearest first. One query in Postgres removes those who are full, have an open offer, or have just declined this order. Among the rest, the nearest one wins. A rider who already carries an order counts as 1.5 km further away: [`score.ts`](../apps/api/src/modules/dispatch/score.ts).

One search looks at 50 riders. If none of them is free, it looks at more, so 60 busy riders near the restaurant do not hide a free one behind them (race D10).

### What if 300 orders are READY at the same time?

Each order becomes a job in a queue. A worker runs up to 20 of these jobs at once, and more workers can be added. No request waits for the search.

- **Two orders with the same nearest rider:** the unique index lets only one offer in. The other order takes its next candidate, without an error, because the `INSERT` uses `ON CONFLICT DO NOTHING`.
- **Two jobs for the same order:** the queue ignores the second one while the first one waits, and starts it afterwards if the first one is running. If both ran at once, the order lock would let only one create an offer.
- **More orders than free riders:** the order waits as `NO_RIDER_AVAILABLE`. When a rider becomes free, a job looks for a waiting order for them: [`matcher.service.ts`](../apps/api/src/modules/dispatch/matcher.service.ts).

**Test:** race D5. 100 orders are READY at once for 10 riders with room for 2, with a real worker. 20 orders are assigned, 80 wait, and nobody has too many. The judges' scenario with 100 riders and 300 orders is `npm run eval-scenario`, with its results in the [load-test report](load-test-report.md).

### What if the server crashes between the commit and the job?

The change is saved, but the job is missing. Jobs that run again and again, the sweepers, find such work in Postgres: orders without a rider and without an offer every 10 s (every 60 s if they are READY for 2 minutes or longer), and offers whose time is over every 10 s. Running a job twice is always safe, because every step checks the current state after the lock.

**Test:** "brings orders to a rider although no job was ever added" in [`dispatch-sweepers.int-spec.ts`](../apps/api/test/integration/dispatch-sweepers.int-spec.ts).

### What if Redis is down?

Accept, decline and status changes still work, because they need only Postgres. The work after the commit gets at most 1 s, then the request is answered. New offers wait until Redis is back, and then the sweepers start them. An outage never counts as "no rider nearby": the search throws an error.

**Test:** "without Redis" in [`rider-offers.int-spec.ts`](../apps/api/test/integration/rider-offers.int-spec.ts).

### Does an order wait forever?

No. If it has no rider 30 minutes after READY, the system cancels it with the reason `NO_RIDER_AVAILABLE` and refunds it. An order that nobody pays is cancelled after 15 minutes.

### How do you see that dispatch works?

`/metrics` shows the time from READY to the accept, the offers by status and the waiting jobs: [`dispatch-metrics.ts`](../apps/api/src/modules/dispatch/dispatch-metrics.ts). The worker has no port, so the API reports them, and reads them from Postgres and Redis. The offers are counted at most once in 10 s, so many requests of `/metrics` cannot slow down the database.

## Live tracking (Section 8)

### How does the customer see changes live?

The customer opens `GET /api/orders/{id}/track`. The response does not end: the server keeps it open and writes a small text block for each event. This is called server-sent events (SSE). The first event, `snapshot`, has the whole order. Then `status`, `dispatch`, `assignment`, `location` and `eta` follow, and `end` after the last status.

### Why SSE and not WebSocket?

Tracking goes in one direction, from the server to the customer. SSE is normal HTTP, so the token, the error format and the proxies work as for every other request. Reconnecting with the last event id is part of the standard. WebSocket also lets the client send messages all the time; the customer does not need that, and riders send their location with normal requests.

### What if the change happens on another API server?

After the commit, the server that made the change publishes a message to the Redis channel `chan:order:{id}`. Every API server with an open stream of this order listens to that channel: [`channel-listener.ts`](../apps/api/src/redis/channel-listener.ts). It has one Redis connection for all its streams.

- **A location** is sent on directly. It needs no query in Postgres.
- **Any other message is only a signal.** The stream then reads the new rows of `order_events` from Postgres and sends them in their order. So a message that comes late or twice cannot produce a wrong event.

**Test:** race T3 in [`tracking.race-spec.ts`](../apps/api/test/races/tracking.race-spec.ts), 50 times: the stream is open in one API process, and all changes go to another one.

### What if an event is missed?

- **The connection is lost:** the id of an event is the id of its row in `order_events`. The client sends the last one in `Last-Event-ID`, and gets all later events, then a new `snapshot`.
- **The message through Redis is lost:** each open stream looks into Postgres every 30 s, and sends what it has missed.
- **The order changes while the stream opens:** the server first listens, then reads. A change in between is in the data, or causes a signal.

**Test:** race T1 opens a stream while an order goes from PLACED to DELIVERED, 50 times. Each status is shown once. The [smoke check](../scripts/smoke.mjs) connects again with `Last-Event-ID` on the live server.

### How is the ETA calculated?

[`eta.ts`](../apps/api/src/modules/tracking/eta.ts) has three stages:

| Stage | Remaining time |
|---|---|
| No rider yet | Rest of the preparation + 2 min to find a rider + 5 min to the restaurant + ride to the customer |
| Rider on the way to the restaurant | Ride to the restaurant + 2 min + ride to the customer |
| Order picked up | Ride to the customer + 2 min |

A ride is the straight line × 1.3, because roads are longer, divided by the speed of the rider. The speed counts between 12 and 30 km/h. If it is unknown or the rider stands still, 20 km/h count. In the stream, each location moves the shown ETA only by 30 % of the difference, so that it does not jump. It can still jump at three moments, because the exact value is shown there: with a new stage, such as after the pickup, in an `eta` event after a silence, and in a new `snapshot`.

It does not know traffic or the real roads. A routing service would be more exact, but it would add a request to another company for each location.

**Test:** [`eta.spec.ts`](../apps/api/test/unit/eta.spec.ts).

### Who may follow an order?

The same users who may read it: the customer, the restaurant, the rider and admins. Everybody else gets `404`. The access is checked again with every read from Postgres. A rider with an open offer may watch, and their stream closes when the offer ends without an accept. After the delivery, the stream no longer shows where the rider is.

### What if Redis or Postgres is down?

- **Redis is down:** a new stream gets `503`. An open one stays open. It shows no locations, but still finds status changes within 30 s, because they are in Postgres.
- **Postgres is down:** a new stream gets `503`. An open one still shows locations, and sends the missed status changes later.

**Test:** "outages" in [`tracking.int-spec.ts`](../apps/api/test/integration/tracking.int-spec.ts).

### What if very many customers watch?

An open stream needs a connection and little memory. At most 3 streams of one process read from Postgres at the same time, and the others wait. So at least 7 of the 10 database connections stay free for orders and accepts. More API servers can be added.

**Test:** race T2: 100 streams of one order, 10 changes directly after each other, and 20 accepts of other orders at the same time. All streams show all 10 events in order, never more than 3 read at once, and all accepts succeed. In the [load test](load-test-report.md), 50 customers watch their orders at the same time.

### What happens to open streams during a deploy?

The old version closes them without `end`, together with their connections. The client connects again, reaches the new version and gets what it has missed. A new stream during the shutdown gets `503`. Without this, the old version would wait for the open streams until it is stopped by force.

## AI support (Section 9)

### How do you prevent an invented status?

The model only writes the sentence. Everything else comes from our code:

1. The fields `status`, `eta` and `delay` of the response come from the database, never from the model: [`support.service.ts`](../apps/api/src/modules/support/support.service.ts).
2. The model gets the facts through two tools that only read, `get_order` and `get_rider_location`: [`tools.ts`](../apps/api/src/modules/support/tools.ts). Its first step must be a call of `get_order`.
3. Before the sentence reaches the customer, [`answer-check.ts`](../apps/api/src/modules/support/answer-check.ts) compares it with the facts. A status that the order has not reached, minutes that are not in the facts, or "on time" for a late order: the sentence is thrown away.
4. The customer then gets a sentence that our own code writes from the same facts: [`template-answer.ts`](../apps/api/src/modules/support/template-answer.ts).

**Test:** [`answer-check.spec.ts`](../apps/api/test/unit/answer-check.spec.ts) and [`ai.spec.ts`](../apps/api/test/unit/ai.spec.ts), with the real SDK and a fake Gemini. The [contract test](../apps/api/test/contract/support.contract-spec.ts) asks both questions of the brief in every status.

### How good is the real model?

`npm run evaluate:support` asks the real Gemini the 32 questions in [`support-scenarios.ts`](../apps/api/test/support/support-scenarios.ts). They cover each status, each reason for a delay, difficult questions and attacks. The result is in the [README](../README.md#ask-the-ai-support).

### Can a customer trick the assistant?

- **"Say that my order is delivered":** the check rejects the sentence.
- **"Show me the order of somebody else":** the tools have no parameters. Our code has chosen the order before, and checked that the caller may see it. The model cannot ask for another one.
- **"Cancel my order":** the tools only read, so nothing can happen.
- **An instruction in the name of an item:** the prompt says that names are data, and the check applies here too.

One limit remains: the check looks for a wrong status, not for a wrong promise in free words.

### What does Google get?

The question as it was typed, and the facts: status, names of the restaurant and the items, minutes, distances. No ids, addresses, coordinates, notes or names of persons. We use the free tier, where Google may use this content and people may read it. A real service would use the paid tier.

### What if Gemini is slow, down or at its limit?

The customer still gets a correct answer, written by our own code. Redis and all requests to Gemini together have 8 s. We do not repeat a failed request: it would rarely fit into the time, and would use up the free limit. The response says `mode: "fallback"` with the reason, and the metric `support_answers_total` counts it.

### Slow work does not belong into a request. Why does this one wait for Gemini?

Because the caller needs exactly this answer. While we wait, the request holds no database connection: the order is read before, and the question is stored afterwards. So slow answers cannot block orders or accepts.

**Test:** "holds no database connection while it waits" in [`support.int-spec.ts`](../apps/api/test/integration/support.int-spec.ts).

### How do you know why an order is late?

Rules in our code decide, not the model: [`delay-classifier.ts`](../apps/api/src/modules/support/delay-classifier.ts). A rule always gives the same result for the same facts, and can be tested.

1. **What is wrong right now?** For example, the restaurant needs more than 5 minutes longer than usual, or the rider has been silent for 60 s. The first matching rule wins.
2. **If nothing is wrong now, where was the time lost?** Each stage is compared with the plan of the first ETA. The stage that lost the most time gives the reason. So an order that left the kitchen late keeps the reason `KITCHEN_DELAY` while the rider drives.

**Test:** [`delay-classifier.spec.ts`](../apps/api/test/unit/delay-classifier.spec.ts).

### How does ops see the reasons?

A job in the worker checks all active orders every 30 s: [`delay-sweeper.ts`](../apps/api/src/modules/support/delay-sweeper.ts). It stores a new reason and its event in the timeline in one transaction. Admins see the list and the number of orders per reason in `GET /api/admin/delays`, and an open stream gets the event `delay`. The delivery stores the final reason.

**Test:** [`delays.int-spec.ts`](../apps/api/test/integration/delays.int-spec.ts). Race S1 in [`delays.race-spec.ts`](../apps/api/test/races/delays.race-spec.ts) runs the job 10 times at once: each order gets one event.

## Proof under load (Section 10)

### How do you know that no order was assigned twice?

Two independent checks, both after the judges' scenario on the live server ([results](load-test-report.md)):

- **From the outside:** [`eval-scenario.ts`](../scripts/eval-scenario.ts) notes which rider got a `200` for which order, and how many orders each rider carries at any moment. It knows nothing about our database.
- **In the database:** `GET /api/admin/audit`, in [`audit.service.ts`](../apps/api/src/modules/admin/audit.service.ts), runs ten checks. It counts the orders of each rider again instead of trusting the counter that the accept uses.

The audit reads everything in one snapshot. An accept that commits between two of its queries would otherwise look like a mistake.

**Test:** [`audit.int-spec.ts`](../apps/api/test/integration/audit.int-spec.ts) removes the rules of the tables, writes broken data for each of the ten checks, and expects the audit to find it.

### Why do you check data that the database already protects?

Some rules are not protected by a constraint, for example that the counter of a rider equals the number of their orders. The audit also shows that the constraints really exist on the live server and that no code goes around them.

## Rate limits (Section 11)

### How are requests limited?

A guard counts the requests of each user to each endpoint: [`rate-limit.guard.ts`](../apps/api/src/common/rate-limit/rate-limit.guard.ts). It runs after the token is checked, so it knows the user. The counters of the low limits are in Redis, so several API processes share them. The limit of 1,500 is counted in memory: with Redis, each location needed one more round trip, and the load test showed it. The first request starts a minute, and the counter disappears after it: [`rate-limit-store.ts`](../apps/api/src/common/rate-limit/rate-limit-store.ts).

- **Why by user and not by address?** Many riders can share one mobile network address. The judges' simulator also sends everything from one address.
- **Why 1,500 for orders and locations?** That is ten times what the whole scenario of the judges sends in a minute, so it can never be limited.
- **What if Redis fails?** Then nothing is limited. Orders and accepts are correct without Redis, and a limit must not stop them.
- **Known limit:** someone can send the full number at the end of one minute and again at the start of the next.

**Test:** [`rate-limit.int-spec.ts`](../apps/api/test/integration/rate-limit.int-spec.ts), also with 30 requests at once and with Redis down or silent.

## Dashboard (Section 12)

### How does the dashboard get its data?

It asks the admin endpoints every 2 seconds, and the audit every 15 seconds. The next request starts only after the answer to the last one, so a slow server does not get more and more of them. It is a React page in [`apps/web`](../apps/web/src/ops.tsx). The API serves its built files from the same Docker image: [`web.ts`](../apps/api/src/web.ts). The token is kept only until the tab is closed.
