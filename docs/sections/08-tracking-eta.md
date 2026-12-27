# Section 8 — Live tracking & ETA

**Track:** B   **Risk:** medium
**Master plan sections:** §14, §11.6 (plus §4.3 for who may track, §5.4 for work after the commit, §8.3 for the channels, §10.5 for `eta` in the Order JSON, §23 for metrics, §25.3 for shutdown and smoke check)
**Status:** done on 2026-12-27 (the last live check was done with Section 9)

## Goal

A customer opens one connection to their order and sees every status change, the moving rider and an ETA that updates, without asking again. After a lost connection, they get everything they missed. The ETA covers the whole order, from the payment to the delivery.

## Questions answered before starting

Part 1, all answered by the owner on 2026-12-27. The master plan is updated (§14.2):

- Q1: Who builds the `delay` event of §14.2? It needs the delay classifier of Section 9. → A: Section 9 publishes it and adds it to the stream, together with the classifier.
- Q2: What does a customer see when nothing is published for a while, for example while the kitchen cooks or when the rider is silent? → A: Every 30 s, each open stream checks its order in Postgres, sends events that it has missed, and sends an `eta` event if the arrival time has moved. This extends §14.2.
- Q3: Which Order JSONs get the ETA once a rider is assigned? → A: All of them, also the lists, so that `eta` and `is_late` mean the same everywhere.

Part 2, answered by the owner on 2026-12-27. The master plan is updated (§14.1):

- Q4: §14.1 says that `location` and `eta` events carry no `id`. Nest's own SSE support gives every event without an id a number of its own (1, 2, 3, …; tested on 2026-12-27). A client would send such a number back as `Last-Event-ID`, and get the wrong events. What do we do? → A: Use Nest's support, and repeat the id of the latest timeline event in `location` and `eta` events. For a client this is the same as no id: its last id always points at the latest timeline event, which is the goal of §14.1.

Part 3, all answered by the owner on 2026-12-27. The master plan is updated (§14.1, §14.2); the values of §14.3 stay in the code:

- Q5: What does a client get that reconnects with `Last-Event-ID`? §14.1 says the missed events, then the latest position and ETA. §14.2 and §5.4 say a `snapshot` on every connect. → A: Both, first the missed events, then a `snapshot`, which contains the latest position and ETA. A client can then treat every connect in the same way.
- Q6: Which shape has the `snapshot`? §14.2 only names its content. → A: The Order JSON itself with two more fields, `order_id` and `rider_location`. A test that looks for `id`, `status` or `eta` finds them at the top level, as in `GET /api/orders/:id`.

Part 4, all answered by the owner on 2026-12-27. The master plan is updated (§10.3, §10.4, §11.6, §14.1):

- Q7: A rider may track an order while they have an open offer for it (§4.3). What happens to their stream when the offer ends and they do not get the order? → A: The server closes it, without `end`. Otherwise they would see the name and the position of the rider who got the order.
- Q8: What happens to an open stream when its token expires? → A: Nothing, the token is checked only when the stream opens. A token lasts 24 hours, and Railway ends every stream after 15 minutes, so the next connect checks it again.
- Q9: What does a new stream get while Redis is not reachable? → A: `503 SERVICE_UNAVAILABLE`, like a location ping. Without Redis there are no positions and no live messages. Streams that are already open stay open.

Design review, approved by the owner on 2026-12-27 (details in the Notes):

- Q: Does anything limit how many streams read from Postgres at once? → A: Yes, at most 3 reads at a time in each process. No limit of streams per user, and no shared reads.
- Q: Does a stream of an order that has ended show the rider's position? → A: No, `rider_location` is `null`.

## Part 1 — Scope

### Built in this section

| # | What | Plan § |
|---|---|---|
| 1 | `GET /api/orders/:id/track`: a stream of server-sent events (SSE), for everyone who may read the order. The token comes only from the `Authorization` header | 11.6, 14.1, 4.3, D7, D34 |
| 2 | The first event `snapshot`: Order JSON, latest position of the rider, ETA | 14.1, 14.2 |
| 3 | Live events `status`, `dispatch`, `assignment`, `location` and `eta`, a heartbeat every 15 s, and `end` after DELIVERED or CANCELLED | 14.1, 14.2 |
| 4 | One Redis connection per API process that only listens, shared by all its streams. Several API processes work side by side, because each one listens for its own customers | 5.1, 14.1 |
| 5 | Publishing every status change after its commit, to `chan:order:{id}` and `chan:ops`: changes by users, by the payment webhook and by the system | 5.4, 8.3 |
| 6 | Reconnecting with `Last-Event-ID`: missed events come from `order_events`, then the latest position and ETA | 14.1 |
| 7 | A check of each open stream every 30 s (Q2). It also finds events whose message was lost, for example after a crash between commit and publish or while Redis was down | 14.2, extended |
| 8 | The ETA stages `TO_RESTAURANT` and `TO_CUSTOMER`, speed from the rider's pings within fixed bounds, smoothing, never below 1 minute | 14.3 |
| 9 | `eta` and `is_late` in the Order JSON also after a rider is assigned (Q3) | 10.5, 14.3 |
| 10 | Closing all streams at shutdown, so that a deploy does not wait for them | 25.3 |
| 11 | Metric: number of open streams. Streams are left out of the request durations, where one connection of 10 minutes would look like a slow request | 23 |
| 12 | The end-to-end test of §21 with live events, and `npm run smoke` reads a stream on the live server, which also proves that Railway does not hold events back | 21, 25.3, 27 |
| 13 | `/docs` and README: how to open the stream, how to authenticate, all events. Walkthrough notes | 11.6, D34 |

No migration is expected. `order_events` already has the ids, and the index `(order_id, id)` that a reconnect needs.

### Not built in this section

| What | Section | What Section 8 prepares |
|---|---|---|
| `delay` event, `delay_reason`, delay classifier (Q1) | 9 | The stream, to which one more event type can be added |
| How exact the ETA is (median and p90 error), and "ping to customer in under 500 ms" (§1.4) | 10 | `at` in every event, from which the simulator calculates both |
| Rate limit of `/track` | 11 | — |
| ETA for a rider with two orders on one route | 11, with batching | The ETA is calculated for each order as if the rider went there directly |
| Map, and a client that reconnects by itself | 12 | `Last-Event-ID` works with `fetch` |
| ADR "SSE (vs WebSocket)" | 13, as §19.5 says | The walkthrough notes |

Not planned at all: WebSocket (D7), a token in the URL (D34), a stream for riders or for ops, replaying old positions (§14.1), and a limit of streams per user.

### What exists already

| What | Since | Where |
|---|---|---|
| Messages `location`, `dispatch` and `assignment` on `chan:order:{id}`. Nobody listens yet | Sections 6, 7 | `location.service.ts`, `dispatch-messages.ts` |
| The list of orders that a rider carries, which routes pings to orders | Section 7 | `rider:{id}:orders` |
| One place for the work after a status change. It knows the ids of the new events | Section 7 | `after-status-change.ts` |
| `acceptPaid()` returns its change, but the webhook ignores it | Section 5 | `webhook.service.ts` |
| The ETA stage `BEFORE_ASSIGNMENT` | Section 4 | `tracking/eta.ts` |
| An error after a response has started closes the connection instead of writing JSON into the stream | Section 1 | `api-exception.filter.ts` |

### What works on the live server after this section

- Anyone with a token can follow an order with `curl -N -H "Authorization: Bearer <token>" <live URL>/api/orders/<id>/track` from PLACED to DELIVERED.
- `GET /api/orders/:id` shows an ETA that follows the rider.
- **Railway ends every request after 15 minutes** (note from Section 1). A longer delivery needs a new connection, and no. 6 makes sure that nothing is lost.
- `/docs` describes the stream, but its "Try it out" button is not a good way to watch it, because it can wait for the end of the response. The README shows the `curl` command.

## Part 2 — Files and modules

Paths starting with `src/` and `test/` are in `apps/api/`. No migration is needed.

### New package, only for tests

`eventsource` 3, the SSE client that §21 names. It lets a test send the `Authorization` header and reconnects by itself, like a browser. Not version 4 or 5: they are published only as ES modules, and Jest uses CommonJS here (the same reason as for `@nestjs/bullmq` 11).

The app itself needs no new package. Nest 11 has SSE built in, with comments for the heartbeat and a limit for clients that read too slowly. It sends its headers right after the handler has returned the stream, also without an event. So the handler returns the stream only when everything that can fail has succeeded (steps 1 to 5 of "Opening a stream"). Until then, an error such as a 404 gets our normal error format.

### New: `src/`

| File | Responsibility |
|---|---|
| `redis/channel-listener.ts` | The second Redis connection, which only listens. One subscription per channel, no matter how many streams need it. Tells its users when a lost connection is back |
| `modules/tracking/tracking.controller.ts` | `GET /api/orders/:id/track`, with its documentation in `/docs` |
| `modules/tracking/tracking.service.ts` | Opens a stream: checks who asks, listens to the order, starts the stream. Limits the reads from Postgres. Knows all open streams, ends them at shutdown, and closes the connection after the last event of every stream |
| `modules/tracking/order-stream.ts` | One open stream: what it has already sent, and what it sends next |
| `modules/tracking/tracking-events.ts` | Turns a row of `order_events` into a `status`, `dispatch` or `assignment` event, or into nothing. A pure function, and the only place that decides which details a customer may see |
| `modules/tracking/tracking.dto.ts` | The content of all events, for `/docs` |
| `modules/tracking/tracking-metrics.ts` | Number of open streams |
| `modules/tracking/tracking-times.ts` | Heartbeat, longest wait for a turn to read, check and longest random wait, as one object that Nest injects. The two times of `channel-listener.ts` (interval of the `PING`, limit for its answer) are in that file, because `redis` must not depend on `tracking` |
| `modules/tracking/tracking.module.ts` | Loaded only by `ApiModule` |
| `modules/orders/status-messages.ts` | Content of the messages about a status change for `chan:order:{id}` and `chan:ops`, like `dispatch-messages.ts` for dispatch |

### Changed

| File | Change |
|---|---|
| `src/modules/tracking/eta.ts` | The stages `TO_RESTAURANT` and `TO_CUSTOMER`, the choice of the stage, speed, minimum and smoothing. It stays pure and imports nothing from `orders` |
| `src/modules/orders/to-order-dto.ts` | Gets the rider's position and calculates `eta` and `is_late` for all stages |
| `src/modules/orders/orders.service.ts` | Reads the positions of the riders of all orders in one step, after the transaction. New: the order together with its events after a given id, for the stream |
| `src/modules/orders/order-status.service.ts`, `src/modules/dispatch/offer-response.service.ts` | Build their answer after the commit, see "Points to know" |
| `src/modules/orders/create-order.service.ts` | Only adapted to the new methods: it builds its answer inside the transaction as before, without a position. The stored answer for a repeated key does not change |
| `src/modules/orders/after-status-change.ts`, `orders.module.ts` | Publishes the status change. Exported, because the webhook needs it |
| `src/modules/orders/orders.dto.ts` | Description of `eta`, which is no longer `null` with a rider |
| `src/modules/payments/webhook.service.ts` | Passes the change of `acceptPaid()` out of the transaction, and calls `after-status-change` after the commit |
| `src/modules/location/location.service.ts` | Reads the latest positions of several riders, also of riders who are offline |
| `src/common/metrics/http-metrics.ts` | Leaves out streams. A refused request to `/track`, such as a 404, still counts |
| `src/redis/redis.module.ts` | Provides the listener to the whole app |
| `src/api.module.ts` | Loads `TrackingModule` |
| `apps/api/package.json`, `package-lock.json` | `eventsource` for tests |
| `scripts/smoke.mjs` | Reads the stream of the order that it delivers |
| `README.md`, `docs/deployment.md`, `docs/walkthrough.md` | How to follow an order, live checks, answers |

`.env.example` does not change. The intervals of 15 s and 30 s are constants in the code, not settings.

### Tests

| File | Content |
|---|---|
| `test/unit/eta.spec.ts` (changed) | All stages, speed, minimum, smoothing |
| `test/unit/tracking-events.spec.ts` | Every type of `order_events`, and that no rider or offer is shown before the accept |
| `test/unit/to-order-dto.spec.ts` (changed) | `eta` and `is_late` with a rider |
| `test/unit/public-routes.spec.ts` | Finds the new route without a change |
| `test/unit/metrics.spec.ts` (changed) | Streams are not in the request durations |
| `test/integration/channel-listener.int-spec.ts` | Several streams for one channel, lost connection |
| `test/races/tracking.race-spec.ts` | Changes at the moment when a stream opens, many streams at once |
| `test/integration/tracking.int-spec.ts` | The endpoint: access, snapshot, live events, `end`, reconnect, check every 30 s, shutdown |
| `test/integration/read-orders.int-spec.ts`, `order-status.int-spec.ts`, `rider-offers.int-spec.ts`, `payment-webhook.int-spec.ts` (changed) | ETA in all Order JSONs, messages after the commit |
| `test/contract/dispatch.contract-spec.ts` (changed) | The judges' flow with an open stream, which is the end-to-end test of §21 |
| `test/support/event-stream.ts` | Opens a stream in a test and waits for events |
| `scripts/smoke.test.mjs` (changed) | The new steps |

### Who calls whom

```text
API process
tracking.controller ─► tracking.service ─► order-stream ─► tracking-events
                            │                   ├──► eta
                            │                   ├──► orders.service      (order + new events)
                            │                   └──► location.service    (latest position)
                            └─► channel-listener ◄── Redis: chan:order:{id}

orders.controller ─► order-status ─┐
webhook.service ───────────────────┴─► after-status-change ─► status-messages ─► Redis

Worker process
order-timeouts.sweeper ─► order-status ─► after-status-change ─► status-messages ─► Redis
```

`tracking` calls `orders` and `location` (§5.5). `orders` uses only `eta.ts` of `tracking`, a file without imports from `orders`, so there is no circle.

### Points to know

- **A message about a status change or a dispatch step is only a signal.** The stream does not copy it to the customer. It reads all events after the last one it has sent from Postgres, and sends those. The same step serves a live message, a reconnect, the check every 30 s and a Redis connection that is back. So there is one code path, no event is sent twice, and the order is always right, because changes of one order wait for each other (§12.4). It costs a few short queries for each change and open stream. Only `location` messages go directly to the customer, without Postgres.
- **The listener has a Redis connection of its own.** It subscribes again itself after a loss, and when it is dead, it can be closed without breaking the commands of all requests. (With ioredis 6, one connection could do both; corrected in batch B2.) It is a copy of the shared connection with the same settings, and opens with the first stream. So the worker never opens it, and unit tests still need no Redis.
- **Order JSON after the commit:** today, a status change and an accept build their answer inside the transaction, while the order is locked. With the ETA, this needs Redis. If Redis is slow, the lock would be held for up to 5 s, and other requests for the order would wait. So the rows are read inside the transaction as before, and position and ETA are added after the commit. This runs at the same time as the other work after the commit, so both together take at most about 1 s when Redis hangs. A new order has no rider, so creating one needs no Redis.
- **Shutdown:** Nest first lets the workers finish their jobs, then tells the modules that the app stops, then closes the HTTP server and waits for open requests, then closes the stores. The streams must end before the HTTP server closes, otherwise the server would wait for them until the limit of 15 s.
- **The log has one line per stream,** written when it ends, with its duration.

## Part 3 — Interfaces and data flow

### Endpoint

| Endpoint | Access | Success | Errors |
|---|---|---|---|
| `GET /api/orders/:id/track` | The same as `GET /api/orders/:id` (§4.3) | `200`, `Content-Type: text/event-stream`, stays open | 400 the id is no UUID; 401; 404 missing or not visible; 503 Redis or Postgres is not reachable, or the server is shutting down |

Errors before the first event have the normal error format. The token is checked once, when the stream opens.

**Header `Last-Event-ID`:** optional, a positive whole number. Anything else, or a number above the last event of this order, is ignored, and the client gets a normal new stream.

### Events

Every event has `order_id` and `at` (ISO text). In `snapshot`, `at` is missing, because the Order JSON has its own times. `at` is the time of the change (`order_events.created_at`) in `status`, `dispatch` and `assignment`, the time of the ping in `location` and `rider_location`, the time of the calculation in `eta`, and the time of the final status in `end`.

| Event | Sent | Content besides `order_id` and `at` |
|---|---|---|
| `snapshot` | Once per connection | The complete Order JSON, and `rider_location`: `{ lat, lng, heading, at }`, or `null` without a rider or a known position, and for an order that has ended |
| `status` | For each new `STATUS_CHANGED` | `status` |
| `dispatch` | For each new `OFFER_CREATED`, `OFFER_DECLINED`, `OFFER_EXPIRED`, `DISPATCH_NO_RIDER` | `dispatch_status`, `attempt` |
| `assignment` | For each new `RIDER_ASSIGNED` | `rider: { id, name, vehicle }` |
| `location` | For each ping of the assigned rider, and once right after `assignment` if a position is known | `lat`, `lng`, `heading`, `eta` |
| `eta` | Once after each read that has sent a `status` or `assignment`, unless a `location` with the ETA follows instead or the order has ended. By the check every 30 s. Not for missed events on connect, because the `snapshot` has the ETA | `eta` |
| `end` | Last event, then the server closes | `status` |

- `eta` is always `{ eta_at, eta_seconds, stage }`, as in the Order JSON.
- **Every event has an id:** the id of the latest row of `order_events` that the stream has handled. Only `status`, `dispatch` and `assignment` have a new one.
- `ORDER_PLACED`, `PAYMENT_SUCCEEDED`, `PAYMENT_REFUNDED` and unknown types send nothing. The customer sees a payment as `status: ACCEPTED`.
- `dispatch` copies only `dispatch_status` and `attempt` from the payload. `offer_id` and `rider_id` never leave the server before the accept.
- A comment `: ping` every 15 s.

```text
id: 1040
event: snapshot
data: {"order_id":"…","id":"…","status":"READY","total":426,…,"eta":{…},"rider_location":null}

id: 1043
event: assignment
data: {"order_id":"…","rider":{"id":"…","name":"Asha","vehicle":"bike"},"at":"…"}

id: 1043
event: location
data: {"order_id":"…","lat":12.9712,"lng":77.5903,"heading":90,"eta":{"eta_at":"…","eta_seconds":986,"stage":"TO_RESTAURANT"},"at":"…"}

id: 1047
event: status
data: {"order_id":"…","status":"PICKED_UP","at":"…"}

id: 1047
event: eta
data: {"order_id":"…","eta":{…,"stage":"TO_CUSTOMER"},"at":"…"}
```

### Opening a stream

```text
1. Token and id are checked → 401, 400. The server is shutting down → 503
2. Listen to chan:order:{id}. Fails → 503
3. Read the order from Postgres, only if the user may see it. Not found → stop listening, 404
4. Read the rider's latest position from Redis, only if there is a rider and the order has not
   ended. Fails or takes longer than 1 s → stop listening, 503
5. The server has started to shut down in the meantime → stop listening, 503
--- the handler returns the stream, and Nest sends the headers ---
6. With a valid Last-Event-ID: send the missed timeline events, oldest first
7. Send the snapshot. From now on, last id = id of the newest event of the order
8. The order has already ended → send "end", close
9. Start the heartbeat (15 s) and the check (30 s, the first one after a random part of it)
```

**Why listening comes before reading:** a change between the two steps is then either in the data or causes a message. In the other order, it could be missed. Messages that arrive during steps 3 to 7 wait until the snapshot is sent.

**At most 3 reads from Postgres at a time** in each process, for opening and for signals together. The others wait for their turn. A stream that is opening gets a 503 after 5 s of waiting, and at once when the server shuts down. Nothing is read for a client that has left. So at least 7 of the 10 database connections stay free for all other requests, also when many clients reconnect after a deploy.

### Signals: status, dispatch, assignment

A stream looks into Postgres when one of these happens: a message that is not a `location`, the check every 30 s, or a Redis connection that is back.

```text
1. In one snapshot of the database: the order, its events with an id above the last id, the database time
   The user may no longer see the order → close, without "end"
2. For each event, oldest first: send status, dispatch, assignment or nothing. last id = its id
3. The order has ended → send "end", close
4. An assignment was sent → read the latest position from Redis. Known → send "location"
5. A status or assignment was sent, but no "location" in step 4 → send "eta"
6. Only for the check every 30 s and after a lost connection:
     a. If there is a rider: read the latest position from Redis. Newer than the last position
        → send "location"
     b. Otherwise, if no location was sent since the last check: calculate the ETA, without
        smoothing. It differs from the shown arrival by 30 s or more, in whole seconds → send "eta"
```

- **One at a time:** a signal that arrives while a stream is reading starts one more reading afterwards, no matter how many signals arrived.
- **Reading a position in step 4 or 6a takes at most 1 s.** If it fails, the stream logs `tracking.read_failed` and goes on with the position in memory, if there is one. So the ETA also moves while Redis is down, and a slow Redis does not hold back status changes for long.
- **Last position** = the newest one that the stream has sent, in a `snapshot` or a `location`.
- Step 6a helps when the list of carried orders was not updated in time, or messages of pings were lost.
- Step 6b shows the customer that a silent rider or a slow kitchen makes the order later.

### Positions

```text
Message { type: "location", lat, lng, heading, speed, at } arrives:
1. The stream has not sent its snapshot yet → keep only the newest position, handle it afterwards
2. The stream does not know a rider yet → keep only the newest position, treat it as a signal first
3. "at" is not newer than the last position (also that of the snapshot) → ignore it
4. Calculate the ETA from this position and the order that the stream has in memory
5. Smooth it, send "location"
```

A position does not wait for a reading from Postgres that is running (changed in batch B4): a silent Postgres would stop the rider on the map. At worst, one `location` has the ETA of the old stage just before `status: PICKED_UP`.

No query to Postgres and none to Redis. Step 2 makes sure that `assignment` always comes before the first `location`.

### ETA

One function for the Order JSON and the stream: `etaOf(facts, position, now)`. `facts` are the status, whether there is a rider, the times of the order, `avg_prep_minutes`, pickup and drop-off. It returns `null` for DELIVERED and CANCELLED.

| Stage | When | Remaining seconds |
|---|---|---|
| `BEFORE_ASSIGNMENT` | No rider | As since Section 4: remaining preparation + 120 + 300 + ride from restaurant to customer. Promises do not change |
| `TO_RESTAURANT` | Rider, not picked up | ride from rider to restaurant + 120 + ride from restaurant to customer |
| `TO_CUSTOMER` | PICKED_UP | ride from rider to customer + 120 |

| Constant | Value | Meaning |
|---|---|---|
| Road factor | 1.3 | Exists. Roads are longer than the straight line |
| City speed | 20 km/h | Exists. Used while the rider's speed is unknown |
| Handover | 120 s each | New. Collecting the food; finding the door |
| Standing | below 5 km/h | New. Such a rider waits at a light or a door, which says nothing about the rest of the ride. The city speed is used |
| Bounds | 12 to 30 km/h | New. Any other speed is moved to the nearest bound |
| Minimum | 60 s | New. No ETA is shorter before the delivery |

- **Ride** = distance in km × 1.3 ÷ speed. Example: rider 1.2 km from the restaurant, customer 2.5 km further, unknown speed: 281 + 120 + 585 = 986 s, about 16 minutes.
- **Speed** comes from the field `speed` of the latest ping (metres per second). If the ping has none, it counts as unknown.
- **Rider without a known position,** for example after Redis lost its data: the typical ride of 300 s minus the time since the accept, or the ride from restaurant to customer minus the time since the pickup, never below 0. The handover and the other ride are added as usual.
- **Silent rider:** the last known position counts. The arrival time then moves later with the clock, which is honest.
- **Clock:** the database time, except for a ping, which uses its own `at` (server clock), because a ping must not need Postgres. A position that was read from Redis (steps 4 and 6a, `snapshot`, Order JSON) can be old, so its ETA counts from the database time, not from its `at`. The ETA is only shown, and decides nothing.

**Smoothing.** Each stream remembers one **shown arrival** with its stage. Every event that shows an ETA sets it: `snapshot`, `location` and `eta`. Only `location` is smoothed:

```text
shown arrival = last shown arrival + 0.3 × (new arrival − last shown arrival)
```

- About 90 % of a real change is visible after 7 pings (35 s), and a single strange speed moves the ETA only a little.
- The first `location` after a `snapshot` or an `eta` is smoothed too, from the value which that event has shown. The new value is used directly in a `snapshot`, in an `eta`, and in a `location` with another stage than before. The minimum of 60 s is applied last.
- `GET /api/orders/:id` has no memory, so it shows the value without smoothing. The two can differ for a short time.

### Order JSON

| Case | Position |
|---|---|
| `GET /api/orders/:id`, both lists, status change, accept | All riders of the answer in one round trip to Redis (one `HGETALL` for each rider), after the transaction. Riders of orders that have ended are not read. At most 1 s; if it fails, the ETA is calculated without a position |
| `POST /api/orders` | None, because a new order has no rider |

`is_late` compares the ETA with `promised_delivery_at`, as today. It now works for all stages.

### Methods

| Method | Contract |
|---|---|
| `ChannelListener.listen(channel, { onMessage, onBack })` | Resolves when Redis has confirmed the subscription, with a function that stops it. The first listener of a channel subscribes, the last one unsubscribes. For one channel, both run one after the other: a listener who joins in between waits for the same confirmation, and before unsubscribing, the number of listeners is checked again. `onBack` is called after a lost connection is back and all channels are subscribed again. Throws when Redis fails |
| `OrdersService.findVisible(user, id)` | The rows of the order with all its events, and the database time, from one snapshot of the database. Nothing if the order does not exist or the user may not see it, so every read checks the access again (Q7). For opening and for signals; the stream itself picks the events after its last id. The position is read afterwards by `tracking.service.ts`, so that a slow Redis does not take one of the 3 places for reads (changed in batch B3) |
| `LocationService.latestPositions(riderIds)` | A `Map` with `{ lat, lng, heading, speed, at }`, also for offline riders. Riders without a position are missing. Throws when Redis fails |
| `toTrackingEvent(orderId, row, rider)` | The `status`, `dispatch` or `assignment` event for a row of `order_events`, or nothing |
| `etaOf(facts, position, now)`, `smooth(last, next)` | See "ETA" |
| `AfterStatusChange.run(change)` | Exists. Now also publishes. Never throws |

### Published messages

New, after the commit of every status change, both in one round trip:

| Channel | Message |
|---|---|
| `chan:order:{id}` | `{ "type": "status", "event_id", "status", "at" }` |
| `chan:ops` | `{ "type": "STATUS_CHANGED", "order_id", "from", "to", "at" }` |

They start before the job of the same change, because the job soon causes the next message. For a payment, `event_id` is the id of `STATUS_CHANGED`, not of `PAYMENT_SUCCEEDED`. The webhook answers after publishing, at most 1 s later than today. A status change and an accept take no longer than before: reading the position and publishing run at the same time.

### Metrics and log

| What | Detail |
|---|---|
| `sse_connections` | Gauge, open streams of this process. For the whole system, a dashboard adds up all API processes |
| `http_request_duration_seconds` | Without responses of the type `text/event-stream` |
| Log `order.publish_failed` | Level `warn`: a status change could not be published. Open streams find it with their next check |
| Log `redis.listener_lost`, `redis.listener_back` | Levels `warn` and `info`, once per outage of the listening connection |
| Log `redis.listener_failed` | Level `error`: one listener could not handle a message. The others go on |
| Log `order.position_failed` | Level `warn`, with the number of riders: an Order JSON was built without the position of the rider, because Redis failed or needed more than 1 s |
| Log `tracking.read_failed` | Level `warn`: a stream could not read from Postgres or Redis. It stays open, and the next signal tries again |
| Log `tracking.stream_failed` | Level `error`: something unexpected happened in one stream. Its connection is cut, the others go on |

## Part 4 — Edge cases and failure modes

### Connecting

| Situation | Result |
|---|---|
| No token, or a token in the URL | 401 (D34) |
| Order of another customer, or an unknown id | 404, and the server does not keep listening to its channel |
| Order that is DELIVERED or CANCELLED | `snapshot` with `rider_location: null`, `end`, closed. Otherwise anybody with an old order could follow the rider to the next customers or home |
| `Last-Event-ID` is missing, empty, `abc`, `-1`, or larger than the last event of the order | `snapshot`, no missed events. No 400, because a client cannot repair it |
| `Last-Event-ID` equals the last event | `snapshot`, no missed events |
| `Last-Event-ID` from another order | Events of this order above that number. No harm: the `snapshot` afterwards has the full state |
| Reconnect after the order has ended | Missed events, `snapshot`, `end`, closed |
| A client that does not close after `end`, such as a browser's `EventSource` | It connects again every few seconds and gets the row above. Harmless; `/docs` and README say: close on `end` |
| The same user opens several streams for one order | All work. One Redis subscription, one Postgres read for each stream and signal |
| The client leaves while the stream is still opening | Nothing keeps running: no subscription, no timer |

### Order of events

| Situation | Result |
|---|---|
| The status changes while the stream is opening | Either in the `snapshot`, or sent directly after it. Never missed, never twice |
| Three changes in one moment | One or two reads, three events in the right order |
| A payment writes two events (`PAYMENT_SUCCEEDED`, `STATUS_CHANGED`) | One `status`, and its id is the higher one |
| A ping arrives before the message about the accept | `assignment` first, then `location` |
| The rider accepts, but sends no ping for a while | `location` with the stored position directly after `assignment` |
| A stream opens and closes many times within a second | Subscribing and unsubscribing wait for each other, so the last listener surely gets its messages |
| Two pings arrive in the wrong order | The older one is ignored |
| Two API servers whose clocks differ by 1 s store pings of one rider | A ping can be ignored for up to 1 s. Accepted |
| A ping arrives after DELIVERED | The stream is already closed |
| A rider with two orders | Both customers get each position. Each ETA ignores the other order (Section 11) |
| Cancelled after the accept | `status: CANCELLED`, `end`. No `eta` |
| A cancelled order is refunded, or paid late | No event, because the stream has ended |
| The same rider gets the same order twice (D6) | Two `dispatch` events with another `attempt` |

Could a lower id appear after a higher one, so that a stream misses it? Not for one order: every change locks the order first (§12.4), so its events are written one after the other.

### ETA

| Situation | Result |
|---|---|
| Rider is at the restaurant | 120 s + ride to the customer |
| Rider stands at the customer's door | 120 s, and not less while they send pings. The minimum of 60 s |
| Rider moves away from the customer | The arrival time moves later |
| Rider 500 km away | Several hours. No upper limit, because hiding it would be wrong |
| `speed: 999` or `speed: 0` | 30 km/h, or the city speed |
| Rider silent since 10 minutes | Last known position. The arrival time moves later with the clock, `eta` every 30 s |
| Rider without any position | See "Rider without a known position" in part 3 |
| Order waits long for a rider | The arrival time moves later with the clock, and `is_late` becomes `true` |
| Order unpaid for 5 minutes | As today: late (§14.3) |
| PICKED_UP set by an admin, rider far away | From the rider's position to the customer |

### Failures

| Failure | Result |
|---|---|
| Redis is not reachable, new stream | 503 (Q9) |
| Redis fails between subscribing and reading the position, new stream | Also 503. `rider_location: null` would wrongly mean that no position is known |
| Redis goes down, open stream | It stays open. Heartbeats go on, and the check every 30 s still finds status changes in Postgres. No positions. The ETA uses the last known one |
| Redis is back | The connection subscribes to all channels again, then every stream does one check. Each one waits a random time of 0 to 5 s first: 1,000 streams at once would keep all 10 database connections busy |
| The listening connection is dead, but nobody notices, because it only receives | While somebody listens, it sends a `PING` every 15 s. No answer within 5 s → it is closed and opened again |
| Redis restarts and loses its data | Channels are not data, so subscribing again is enough. Positions return with the next ping. The list of carried orders is written again within 10 s (Section 7) |
| Redis is slow or down, `GET /api/orders/:id` | At most 1 s later, with an ETA without position. Never an error |
| Postgres is not reachable, does not answer (about 10 s), stops the query at its time limit, shuts down, or the connection is lost, new stream | 503. Other errors stay a 500 (batch B4) |
| Postgres is not reachable, open stream | `tracking.read_failed`, the stream stays open. Positions go on. The next signal or check reads again from the same last id, so nothing is lost |
| Crash between commit and publishing | The change is found by the check within 30 s |
| Publishing a status change fails | The same, plus the log line `order.publish_failed`. The request still succeeds |
| An unexpected error in one stream | `order-stream.ts` catches it, logs it with level `error` and cuts the connection. The client reconnects. Other streams are not affected. No error may reach Nest: it would send an event with the name `error` and an id of its own, and the next `Last-Event-ID` would be wrong |

### Clients and connections

| Situation | Result |
|---|---|
| The client closes the connection | The stream ends at once: timers and subscription are removed (tested with Nest 11.2 on 2026-12-27) |
| A phone loses its network without closing the connection | The server notices it when the heartbeats get no answer, after some minutes. Until then the stream costs a few reads per minute |
| A client is connected but does not read | Events wait in memory. Above 1 million characters, Nest cuts the connection. The default is 4 million. A normal event has about 250 characters |
| Railway ends the request after 15 minutes | The client reconnects with `Last-Event-ID` |
| A proxy collects events before it passes them on | `X-Accel-Buffering: no`, no compression, heartbeats (§27). The smoke check proves it on Railway |

### Shutdown and deploy

- When the app stops, every stream is closed without `end`, because the order goes on. The client reconnects, and Railway sends it to the new version. A new stream during the shutdown gets a 503, also if it was already opening: `tracking.service.ts` sets a flag, which steps 1 and 5 check. In the role `all`, running jobs finish first (at most 10 s), and streams stay open and are accepted until then. The live server uses the role `api`, which has no jobs.
- **The connection must be closed too, not only the response.** Tested with Nest 11.2 on 2026-12-27: after two streams had ended, closing the app still took 6 s, because their connections stayed open for a next request. The worker's jobs can need up to 10 s more in the role `all`, which together exceeds the limit of 15 s. If the server closes the connection after the last event, closing takes 1 ms.
- **How a connection is closed:** `tracking.service.ts` does it, after every normal end of a stream: `end`, lost access and shutdown. It waits until the last event is sent, then closes the connection. After 1 s without success, for example because the client does not read, it cuts the connection. The header `Connection: keep-alive` of §11.6 stays: it allows a client to use the connection again, but does not promise that the server keeps it.
- Streams do not survive a deploy, but no event is lost.

### Load

| Number of open streams | Reads in Postgres by the check | Judges' scenario |
|---|---|---|
| 300 | 10 per second | One stream for each of 300 orders: with about 8 changes per order in 2 minutes, 20 more per second |
| 3,500 (deliveries at the peak, §13.3) | about 117 per second | — |

One read is one transaction with a few queries that use an index. The numbers are calculated, not measured; Section 10 measures them. At most 3 reads run at a time in each process; if there are more, streams get their updates later, and other requests are not affected. If it becomes too much, all streams of one order in a process can share one read.

### Tested before writing this part (2026-12-27)

With the installed versions, outside of the repository: a listening connection accepts `PING`. After it was cut by the server, it received messages again once it had subscribed again itself. The automatic subscribing of `ioredis` is switched off, because it does not tell us when it has finished.

## Part 5 — Test cases

Integration, race and contract tests use a real Postgres 16 and Redis 7 (Testcontainers), and read the stream over a real HTTP connection. Files that test a Redis outage use their own Redis container or the small TCP proxy of Section 6.

**Time:** tests do not wait 15 or 30 s. The times of `tracking-times.ts` and the two times of `channel-listener.ts` are injected by Nest, and tests replace them with short ones. One test compares the real values with this document. They are not settings: no environment variable changes them.

### Unit tests (no Docker)

**`eta.spec.ts`**

- The existing cases of `BEFORE_ASSIGNMENT` stay unchanged, so that promises do not change.
- `TO_RESTAURANT` with the example of part 3 → 986 s. `TO_CUSTOMER` at 2.5 km → 705 s. The stage for every combination of status and rider. `null` for DELIVERED and CANCELLED.
- Speed: unknown, 0, 4.9 km/h → 20; 5 → 12; 12, 20 and 30 → unchanged; 999 → 30.
- No position: just accepted → 300 s for the first ride; 4 minutes ago → 60 s; 10 minutes ago → 0. The same for the time since the pickup.
- The arrival time of a silent rider moves by 60 s in 60 s.
- Smoothing: a jump of 100 s is shown as 30 s, after 7 equal values as at least 90 s. New stage → no smoothing. The base is the value of the last event, also of a `snapshot` or `eta`. Never below 60 s.

**`tracking-events.spec.ts`**

- One row for each type of `order_events` → the event of part 3, or nothing. An unknown type → nothing.
- The text of every `dispatch` event contains neither the offer nor the rider, although both are in the row.

**Changed**

| File | Cases |
|---|---|
| `to-order-dto.spec.ts` | `eta` with a rider, with and without a position; `is_late` in each stage |
| `metrics.spec.ts` | A stream does not count as a request duration; a 404 of `/track` does |
| `public-routes.spec.ts` | No change: finds the new route and checks its token |

### Integration tests

**`channel-listener.int-spec.ts`**

- Two listeners for one channel → both get each message, Redis has one subscription. One stops → the other goes on. Both stop → no subscription.
- 200 overlapping calls to listen and to stop, with one listener left at the end → this one gets a message. A listener who joins before the confirmation gets its messages too.
- One listener throws an error → the other still gets the message.
- The server cuts the connection → all channels are subscribed again, and `onBack` is called after that, not before: a message sent inside `onBack` arrives.
- A connection without answers (TCP proxy) → closed and opened again.
- Redis stopped → `listen()` fails at once. It works again after the return of Redis, without a restart.
- The app closes → no connection is left. A worker and an app without a stream never open one.

**`tracking.int-spec.ts`: connecting**

- Access for each role: own order → 200; another customer, restaurant or rider → 404; admin → 200; no token, and a token in the URL → 401; id that is no UUID → 400. Every error has the normal format, and leaves no subscription.
- Headers of §11.6. The `snapshot` equals `GET /api/orders/:id` plus `order_id` and `rider_location`.
- `rider_location`: no rider, rider with a position, rider who is offline, rider without a position.
- An order that has ended → `snapshot`, `end`, closed. The rider sends a ping after the delivery → `rider_location` is still `null`.
- Postgres and Redis that answer only after 300 ms → still 404 and 503 in the normal format, not a `200`.
- The subscription works, but the position cannot be read → 503, no subscription is left.

**`tracking.int-spec.ts`: live events**

- The whole life of an order through HTTP, with a worker: all events in the right order with exactly the fields of part 3. The ids of the timeline events rise, and `location` and `eta` repeat the last one.
- Cancelled in each status that allows it → `status`, `end`, no `eta`.
- A payment → one `status: ACCEPTED`, right after the webhook has answered. The same for a cancellation by the system.
- A location from the channel before the message about the accept → `assignment` comes first.
- Stream opened before the accept, rider with a stored position, no ping afterwards → `assignment`, then `location` with the same ETA as the answer of the accept.
- Two status changes found by one read → two `status`, one `eta`.
- The first check does not send the position of the `snapshot` again.
- A location with an older `at` → no event.
- A rider with two orders → both streams get the ping.
- A ping needs no query: the number of Postgres queries is the same before and after ten pings.
- Rider with an open offer: gets the stream; after the offer has expired → closed without `end`, and connecting again → 404. A rider who accepts keeps the stream.
- `: ping` comes regularly, also when nothing happens.

**`tracking.int-spec.ts`: missed events**

- Disconnect, three changes, connect with `Last-Event-ID` → exactly these three, then the `snapshot`.
- Every row about `Last-Event-ID` in part 4.
- The client `eventsource` loses its connection and reconnects by itself: together, both connections have every timeline event once.
- A change written with SQL and without a message → found by the check. The same for DELIVERED: `end`, closed.
- A position written to Redis without a message → sent by the check.
- Without pings, the arrival time moves → one `eta`. With pings, the check sends none.

**`tracking.int-spec.ts`: failures**

- Redis stopped: a new stream → 503; an open stream still gets a status change and a later arrival time through the check; after the return of Redis, the next ping arrives.
- Postgres does not answer: a new stream → 503; an open stream stays open, logs `tracking.read_failed`, and later sends what it has missed.
- Closing the app with three open streams, one of them with a client that does not read → done in less than 3 s, no `end`. A stream that is still opening at this moment → 503.
- An exception forced in an open stream → the connection is cut, no event with the name `error`, no foreign id, and other streams go on.
- The client leaves, also while the stream is opening → no subscription, no timer, `sse_connections` is 0.
- A client that does not read, and more than 1 million characters → the server closes the connection, and other streams go on.

**Changed files**

| File | Cases |
|---|---|
| `read-orders.int-spec.ts` | `eta` and `is_late` with a rider, in one order and in both lists. A list with 20 riders uses one round trip to Redis. Redis stopped, and Redis that does not answer → 200 in less than 2 s, ETA without a position |
| `order-status.int-spec.ts` | Both messages for every change, only after the commit; none for a repeated request and after an error. Redis that does not answer → 200, in less than 1.5 s, and the order is not locked while the answer is built |
| `rider-offers.int-spec.ts` | The answer of an accept has the stage `TO_RESTAURANT`. Redis that does not answer → 200 in less than 1.5 s |
| `payment-webhook.int-spec.ts` | Message after the commit; none for a repeated event, an unknown order or a late payment |

### Race tests

| # | Test | Expected |
|---|---|---|
| T1 | A stream opens while the order goes from PLACED to DELIVERED, with a different delay in each of 50 rounds | Snapshot and events together show every status once, in the right order. Always `end` |
| T2 | 100 streams for one order, 10 changes as fast as possible, 10 rounds | Every stream has all events in the right order. Never more than 3 reads at a time. Accepts at the same moment get their normal answers, no 503, and their duration is printed |
| T3 | Two API processes: the stream is open in one, status changes and pings go to the other | Everything arrives |

### Contract and end-to-end test

`dispatch.contract-spec.ts` is written only from the brief: the customer opens the stream before the payment, then the known flow runs until DELIVERED, with a ping between the steps. The test looks for the statuses in the right order, `lat` and `lng` of the rider, and an ETA that changes. It uses our event names, because the brief does not define any.

### Smoke check on the live server

The check that delivers an order also opens its stream after the payment:

- `snapshot`, then `READY`, the assignment, a `location` after a ping, PICKED_UP, DELIVERED, `end`, in this order.
- Each event must arrive within 5 s, and before the script sends its next request. If Railway held events back, this would fail.
- Then once more with `Last-Event-ID` of the snapshot: the missed events, `snapshot`, `end`.

`smoke.test.mjs` proves with a fake server that the check fails when an event is missing, comes too late, or the stream does not end.

### Checked by hand on the live server

- The README command with `curl -N` in a terminal, with an order that is delivered in `/docs`.
- A stream of more than 15 minutes, to see what Railway really does.
- A deploy while a stream is open: the client reconnects, and the log of the old version shows a clean shutdown.

## Part 6 — Comparison with the brief and the master plan

**`docs/BRIEF.md`: no mismatch.** The path is as required, with SSE. M5 is covered: location, status and an ETA that updates. "Events arrive, ETA sensible" is covered by the stream, the reconnect and the stages; Section 10 measures the ETA. The brief names neither the events nor their fields, and it does not say how a client sends its token. A judge's client that cannot set headers, such as `EventSource` in a browser, would get a 401. This is known and decided (D34).

**Fourteen mismatches with the master plan. None changes a decision of §26.** The owner accepted all recommendations on 2026-12-27, and the master plan and `CLAUDE.md` are updated.

Decided with the answers to parts 1 to 4:

| # | Where | Mismatch | Change |
|---|---|---|---|
| M1 | §14.1, example | `location` and `eta` events carry no `id`. In the design, they repeat the id of the latest timeline event (Q4) | Update text and example |
| M2 | §14.1 | A reconnect gets the missed events, the latest position and the ETA. In the design, the last two come as a `snapshot` (Q5) | Update the text |
| M3 | §14.2 | An `eta` event comes only after a status change. In the design, also from the check every 30 s, which finds missed events too (Q2). The `snapshot` is the Order JSON plus `order_id` and `rider_location` (Q6) | Update the table |
| M4 | §4.3 | A rider with a pending offer may track the order. It does not say what happens afterwards. The stream is closed when the offer ends without an accept (Q7) | Added to §14.1 |
| M5 | §10.3, §10.4, §11.6 | A 503 without Redis exists only for the readiness check and the ping. `/track` gets it too (Q9). §11.6 lists no errors | Add both |

Decided with the comparison:

| # | Where | Mismatch | Recommendation |
|---|---|---|---|
| M6 | §14.2 | "`dispatch`: searching / offered / no rider available". When an order becomes READY, `dispatch_status` changes to `SEARCHING`, but there is no timeline event of its own, so the design sends only `status: READY`. A `dispatch` event with `SEARCHING` comes only after a decline or an expiry | Keep the design and add to the plan: `status: READY` also means that the search has started. The first `dispatch` event follows in less than 1 s |
| M7 | §14.2 | Every event of the design has `order_id` and `at`. The table names `at` only for `status` and `location`, and `order_id` only in the example | Add to §14.2: every event has both, except that a `snapshot` has no `at` |
| M8 | §5.1, §14.1 step 3 | The API "forwards the message". In the design, only positions are forwarded. Other messages are a signal to read the timeline from Postgres | Update both |
| M9 | §5.4 step 3 | A customer who missed a live message gets the state on reconnect. In the design, an open stream also finds it within 30 s. D31 stays as it is | Add it |
| M10 | §14.3 | Smoothing, "recent pings" and a rider without a position are only described roughly. In the design, only the stream smooths, `GET` does not; the speed comes from the latest ping; without a position, typical times are used | Add these three sentences. The values stay in the code |
| M11 | §8, `CLAUDE.md` | "All time comparisons use the database clock", with two exceptions. In the design, the ETA after a ping and the order of two pings use the server clock, because a ping must not need Postgres. Both only decide what is shown | Mention it with the last-seen times, which use the same clock |
| M12 | §9.3, §12.4 | They do not say when the answer is built. In the design, position and ETA are added after the commit, so that a slow Redis cannot keep the order locked | Add one sentence to §12.4 |
| M13 | §11.6 | `Cache-Control: no-cache`. Nest sends `private, no-cache, no-store, must-revalidate, max-age=0, no-transform`, which contains it and is stricter. `no-transform` also forbids proxies to compress the stream | Update the text |
| M14 | §23, §25.3 | Missing: log lines `order.publish_failed` and `tracking.read_failed`; streams are not in the request durations; at shutdown the connections are closed too; the smoke check reads a stream | Add them |

**For Section 9 (no change now):** §14.2 and §11.6 keep the event `delay`, although it does not exist before Section 9 (Q1). `/docs` and README must not name it before that.

## Tasks

| ID | Task | Plan § | Files | Test | Risk |
|---|---|---|---|---|---|
| 8.1 | ETA: three stages, speed, minimum, smoothing, rider without a position | 14.3 | `src/modules/tracking/eta.ts` | `eta.spec.ts` | medium |
| 8.2 | ETA in all Order JSONs: latest positions, answers of a status change and an accept built after the commit | 10.5, 14.3 | `src/modules/orders/{to-order-dto,orders.service,orders.dto,order-status.service,create-order.service}.ts`, `src/modules/location/location.service.ts`, `src/modules/dispatch/offer-response.service.ts` | `to-order-dto.spec.ts`, `read-orders`, `order-status` and `rider-offers.int-spec.ts` | medium |
| 8.3 | Publishing every status change after its commit, also from the webhook and the system | 5.4, 8.3 | `src/modules/orders/{status-messages,after-status-change,orders.module}.ts`, `src/modules/payments/webhook.service.ts` | `order-status` and `payment-webhook.int-spec.ts` | medium |
| 8.4 | The listening Redis connection: one subscription per channel, subscribing again, `PING` | 5.1, 14.1 | `src/redis/channel-listener.ts` | `channel-listener.int-spec.ts` | medium |
| 8.5 | Opening and closing a stream: access, `snapshot`, `end`, heartbeat, limit of the reads, errors, lost and slow clients, closing the connection, shutdown, metric, `/docs` | 11.6, 14.1, 23, 25.3 | `src/modules/tracking/{tracking.controller,tracking.service,order-stream,tracking.dto,tracking-metrics,tracking-times,tracking.module}.ts`, `src/common/metrics/http-metrics.ts`, `src/api.module.ts`, `test/support/event-stream.ts` | `tracking.int-spec.ts` (connecting, clients, shutdown), `metrics.spec.ts`, `public-routes.spec.ts` | medium |
| 8.6 | Timeline events: `status`, `dispatch`, `assignment`, `eta` after them, `Last-Event-ID`, closing the stream of a rider whose offer has ended | 14.1, 14.2, 4.3 | `src/modules/tracking/{tracking-events,order-stream}.ts`, `src/modules/orders/orders.service.ts`, `apps/api/package.json`, `package-lock.json` | `tracking-events.spec.ts`, `tracking.int-spec.ts` (live and missed events), race T1 | medium |
| 8.7 | Positions: `location` with a smoothed ETA, also right after `assignment`, order of the pings, no query for a ping. The `eta` after PICKED_UP uses the newest position (review of B3) | 14.1–14.3 | `src/modules/tracking/order-stream.ts` | `tracking.int-spec.ts` (positions) | medium |
| 8.8 | The check every 30 s, and outages of Redis and Postgres. Also a 503 instead of a 500 for a new stream when Postgres accepts the connection but does not answer, or the connection is lost during the query (review of B3) | 14.2, 5.4 | `src/modules/tracking/{order-stream,tracking.service}.ts` | `tracking.int-spec.ts` (missed events, failures) | medium |
| 8.9 | Many streams, two API processes, contract and end-to-end test | 21 | `test/races/tracking.race-spec.ts`, `test/contract/dispatch.contract-spec.ts` | races T2 and T3, contract test | medium |
| 8.10 | Smoke check with a stream, README, deployment guide, live checks, walkthrough notes | 25.3, 28 | `scripts/smoke.mjs` and its test, `README.md`, `docs/deployment.md`, `docs/walkthrough.md` | `smoke.test.mjs`, live run | low |

## Batches

- [x] **B1** — 8.1, 8.2: the ETA. Useful without a stream, and the stream needs it.
- [x] **B2** — 8.3, 8.4: both ends of the messages, sending and listening. Each can be tested without a stream.
- [x] **B3** — 8.5, 8.6: the stream with its timeline. Together, because a stream that never changes cannot show that opening it misses nothing. Closing at shutdown is included, because this batch is the first with open streams on the live server.
- [x] **B4** — 8.7, 8.8: positions, and everything that repairs a gap. Separate from B3, because it can fail independently.
- [x] **B5** — 8.9, 8.10: proof and delivery.

Every batch can be pushed when it is closed. Between B3 and B4, a stream on the live server shows no moving rider, its `eta` events use the position from when the stream opened (so they can differ from `GET /api/orders/:id`), and a lost message is found only on reconnect.

## Definition of done

- [x] All batch tests green, full suite green; race tests pass 50 times each (T2: 10 rounds in the suite, and 50 once by hand)
- [x] Coverage of `src/modules/tracking/` and `src/redis/` at least 85 % (statements)
- [x] Code review report saved in `docs/reviews/section-08/` and resolved for every batch
- [x] Deployed; live check passed, including a stream of more than 15 minutes and a deploy with an open stream
- [x] Drift check run and resolved
- [x] PROGRESS.md updated
- [x] Owner given explanation + judge questions

An ADR is not required: the section is not high risk, and "SSE (vs WebSocket)" is written in Section 13 (§19.5).

## Notes and review findings

(One line per completed task and per review finding accepted / rejected, with date.)

**Design review (2026-12-27)** — reports: `docs/reviews/section-08/design-comprehension.md` (C) and `design-critic.md` (K). All decided by the owner. No finding contradicts the brief or a decision of §26.

- K1 (Nest sends the headers earlier than this file said): accepted, checked in the source. The handler returns the stream only after everything that can fail.
- C1, K2 (no position after an assignment): accepted, the stream reads it once and sends `location` after `assignment`.
- K3 (too many reads at once): accepted in part. At most 3 reads at a time, first check after a random time, T2 also measures accepts. A shared read for all streams of an order and a limit of streams per user **rejected**: 7 database connections stay free, and the master plan v2 has removed such a limit. Left as a limit: one account with very many streams can delay the updates of others, until Section 11 limits how often a stream is opened.
- K4 (an ended order shows the rider's position): accepted, `null`.
- K5 (Nest's own `error` event): accepted, every error is caught, and the connection is cut.
- K6 (overlapping calls for one channel): accepted, one after the other for each channel.
- C2 (last shown arrival): accepted, one value per stream.
- C3 (position fails while opening): accepted, 503 after at most 1 s.
- C4 (position fails during the check): accepted, goes on after at most 1 s.
- C5 (who closes the connection): accepted, `tracking.service.ts`, cut after 1 s.
- C6 (number of `eta` events): accepted, one per read.
- C7 (source of `at`): accepted.
- C8, K7 (position of the `snapshot`): accepted, it counts as the last one.
- C9 (file for the times): accepted, `tracking-times.ts` and `channel-listener.ts`.
- C10 (stream that opens during the shutdown): accepted, a flag that is checked twice.
- C11 (`create-order.service.ts`): accepted, listed in part 2.
- K8 (two waits of 1 s): accepted, both at the same time.

**Batch B1 (2026-12-27)** — report: `docs/reviews/section-08/B1-code-review.md`. All decided by the owner.

- 8.1 done: `etaOf()` with the three stages, speed, minimum and typical times without a position, and `smooth()`, which the stream uses from B4 on. `firstStageEta()` gives the same values as before, so promises do not change. Test: `eta.spec.ts`.
- 8.2 done: all Order JSONs have the ETA. `LocationService.latestPositions()` reads all riders in one round trip, after the transaction and for at most 1 s. Without an answer, typical times count and `order.position_failed` is logged. Tests: `to-order-dto.spec.ts`, `read-orders`, `order-status`, `rider-offers` and `nearby-riders.int-spec.ts`.
- `PICKED_UP` without Redis is tested in `rider-offers.int-spec.ts`, where the proxy and the same tests for READY and DELIVERED already are.
- Race test D5 (Section 7): the comparison of the times of two offers is removed, because it could fail without a mistake in the code. Shown with the code before this batch and a gap of 20 ms between clock and `INSERT`: 37 differences in one run, and all other checks passed.
- Finding 1 (no test that the speed of a ping reaches the Order JSON): accepted, a ping with 10 m/s in `read-orders.int-spec.ts`.
- Finding 2 (the change of D5 is not recorded): accepted, in `PROGRESS.md` and here.

**Batch B2 (2026-12-27)** — report: `docs/reviews/section-08/B2-code-review.md`. All decided by the owner.

- 8.3 done: `StatusMessages` publishes every status change after its commit, as the first step of `AfterStatusChange`. The webhook takes the change from the result of its transaction. Tests: `order-status`, `payment-webhook` and `rider-offers.int-spec.ts`.
- 8.4 done: `ChannelListener`, with a connection of its own that opens with the first listener. The times are in `ListenerTimes`. Test: `channel-listener.int-spec.ts`.
- Corrected in part 2: with ioredis 6, a connection that listens can also send other commands. The second connection stays, for the reasons given there.
- Finding 1 (no webhook test for a Redis that does not answer): accepted, a test with the proxy.
- Finding 2 (a listener that was just stopped gets one more call): accepted, checked before each call, with a test. B3 can rely on it: after `stop()`, nothing arrives.
- Finding 3 (a test helper never removes its handlers): accepted, fixed.

**Batch B3 (2026-12-27)** — report: `docs/reviews/section-08/B3-code-review.md`. All decided by the owner.

- 8.5 done: `GET /api/orders/:id/track` with `snapshot`, `end`, heartbeat, at most 3 reads at a time, closing of the connections, shutdown, `sse_connections` and `/docs`. Tests: `tracking.int-spec.ts`, `metrics.spec.ts`; `public-routes.spec.ts` finds the route by itself.
- 8.6 done: `status`, `dispatch`, `assignment`, `eta` and `Last-Event-ID`; the stream of a rider closes when their offer has ended. Tests: `tracking-events.spec.ts`, `tracking.int-spec.ts`, race T1.
- Changed with the batch plan: one method `findVisible()` instead of `getTracked()` and `readSince()`, the position is read after it, and the new log line `tracking.stream_failed`.
- Nest compares the waiting characters with the limit only when the next event is sent. So a client that does not read is disconnected with the next event or heartbeat.
- Left to B4: a Postgres that accepts the connection but does not answer still gives a 500 to a new stream, not a 503.
- Finding 1 (waiting for a turn has no limit): accepted, 503 after 5 s and at shutdown, no reading for a client that has left, with tests.
- Finding 2 (`eta` uses an old position until B4): accepted, noted under "Batches", and a test for it in 8.7.
- Finding 3 (no test of the 3 reads): accepted, a test with slow and failing reads.
- Second review, because finding 1 added new logic (`B3-code-review-2.md`). Finding 1 (a heartbeat can start after the stream has stopped): accepted, checked before the timer starts, with a test. Finding 2 (500 instead of 503): accepted, named in task 8.8.

**Batch B4 (2026-12-27)** — report: `docs/reviews/section-08/B4-code-review.md`. All decided by the owner.

- 8.7 done: `location` events with a smoothed ETA, for each ping without a query, and once after `assignment`. Tests: `tracking.int-spec.ts` ("positions").
- 8.8 done: the check every 30 s and after a lost Redis connection, and the outages of Redis and Postgres. A new stream gets a 503 for every failure of `isReadUnavailable()`. Tests: `tracking.int-spec.ts` ("the regular check", "outages"), `database-unavailable.spec.ts`.
- Changed with the batch plan: a ping does not wait for a reading that is running, and a query stopped by its time limit or by a shutdown of Postgres also gives a 503.
- Tried by hand with `curl -N` on the built app, from the payment to the delivery, with a silence of 70 s.
- An `eta` is not smoothed, so after a silence it can correct a `location` that was still catching up. In the manual run it moved by about 2 minutes, because the pings were about 1 km apart.
- Finding 1 (no test of the check after Redis is back): accepted, a test in which the regular check cannot find the change.
- Finding 2 (a ping before the snapshot causes a second reading): accepted, it is only stored until the snapshot is sent, with a test.

**Batch B5 (2026-12-27)** — report: `docs/reviews/section-08/B5-code-review.md`. All decided by the owner.

- 8.9 done: races T2 and T3, and the judges' flow with an open stream. Tests: `tracking.race-spec.ts`, `dispatch.contract-spec.ts`. The accepts next to 100 streams took about 90 ms (median) and at most 174 ms on the laptop.
- 8.10 done: the smoke check follows the delivery through the stream and connects again with `Last-Event-ID`. README, deployment guide and walkthrough notes have their part. Test: `smoke.test.mjs`. The live checks by hand follow when the section is closed.
- Changed with the batch plan: T2 runs 10 rounds in the suite, because each one opens 100 connections. It passed once with 50 rounds on 2026-12-27.
- Finding 1 (a test of B4 can fail at random): accepted, it now writes a status and its event in one transaction, also in the test of the Redis outage.
- Finding 2 (T2 with 10 rounds is not recorded): accepted, recorded here and under "Definition of done". The number stays.
- Finding 3 (a line stands twice): accepted, removed.
- After the push, CI failed in a test of B2: its worker had no `REDIS_URL`, and on the laptop the Redis of `docker compose` hid this. Fixed. The default address in tests is now one where nothing listens, so such a mistake also fails on the laptop.

**Drift check (2026-12-27)** — report: `docs/reviews/section-08/drift.md`

- No mismatch with the brief. All 11 items accepted by the owner and corrected as text: master plan, ADR 0001, README, walkthrough, deployment guide, this file and the texts of `/docs`. No behaviour changed.
- Item 1 (in the role `all`, streams end only after the running jobs): documented, not changed. The live server uses the role `api`.

**Closing (2026-12-27)**

- Coverage (statements): `src/modules/tracking/` 97 %, `src/redis/` 93 %.
- Live: CI green, smoke check 9 of 9, including the stream and the reconnect.
- Four live streams stayed open for 75 s without a problem. One other stream was cut after 15 s with `ECONNRESET`, while the server process went on running. The client connected again with `Last-Event-ID`. It did not happen again, and the cause is not known.
- Railway ends a stream after exactly 900 s (15 minutes), without the event `end`. The client connected again within 0.3 s with `Last-Event-ID` and got a new `snapshot`.
- A deploy with an open stream was checked later, on 2026-12-27 with Section 9: the stream closed without `end`, and connecting again with `Last-Event-ID` worked.
