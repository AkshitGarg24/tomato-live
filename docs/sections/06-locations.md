# Section 6 — Rider locations

**Track:** B   **Risk:** medium
**Master plan sections:** §13, §11.7 (plus §5.2 for the worker, §8.3 for the Redis keys, §12.2–12.3 for the search of nearby riders, §12.7 for the sweeper, §23 for metrics)
**Status:** done

## Goal

Riders send their position every 5 seconds, and each ping is stored in Redis with one network round trip and without Postgres. Riders who are silent for 60 seconds go offline. The rest of the app can ask for the nearest online riders.

## Questions answered before starting

Part 1, all answered by the owner on 2026-12-26:

- Q: Is the search for nearby riders built here or in Section 7? → A: Here. It belongs to the `location` module and needs only Redis. The brief scores it together with the writes and the offline detection.
- Q: Is publishing to the carried orders built here or in Section 8? → A: Here, because §13.1 makes it part of the ping. Until Section 8 nobody listens, so only tests prove it.
- Q: Does a returning rider already add a matcher job? → A: No. Section 7 adds it together with the matcher. Until then such jobs would stay in Redis.
- Q: `RIDER_STATIONARY` (§16.4) needs "moved less than 50 m in 3 minutes", but no key of §8.3 stores this. Who solves it? → A: Section 9, the only user. It then extends the ping.

Part 2, answered by the owner on 2026-12-26; the master plan is updated:

- Q: Where does the offline sweeper live? → A: In `location`, because it changes only keys of that module. All other sweepers stay in `dispatch`. §5.5 and §7 are updated.

Part 3, all answered by the owner on 2026-12-26; the master plan is updated:

- Q: Latitude beyond ±85? → A: 400, as for `near.lat` of the eval hook. Redis GEO refuses everything beyond 85.05.
- Q: A `heading` or `speed` that makes no sense? → A: `null` and numbers outside the range count as unknown, and the ping is accepted. Another type gets a 400.
- Q: More fields in the message for an order? → A: Yes, `type` and `speed`.

Part 4, answered by the owner on 2026-12-26; the master plan is updated:

- Q: What does a ping get when Redis is down? → A: `503 SERVICE_UNAVAILABLE`, and the client can send the location again. The eval hook keeps its 500.

## Part 1 — Scope

### Built in this section

| # | What | Plan § |
|---|---|---|
| 1 | `POST /api/riders/:id/location`: only the rider in the URL, checks of the body, `202` | 11.7, 13.1 |
| 2 | Storing a ping: position, last-seen time and latest position, in one round trip. Every valid ping counts, in the order of arrival | 13.1, 8.3, D23 |
| 3 | Finding out whether the ping brought the rider back online. Section 7 starts the matcher with it | 13.1 step 5 |
| 4 | Publishing the position to each order that the rider carries (`chan:order:{id}`) | 13.1 step 4 |
| 5 | The offline sweeper: every 5 s, removes riders who are silent for 60 s and publishes `RIDER_OFFLINE` to `chan:ops` | 13.2, 12.7 |
| 6 | BullMQ in the worker, because the sweeper is a repeatable job (D33). It is the first queue of the project, and Section 7 adds its own to the same setup | 5.2, 6 |
| 7 | A search for the nearest online riders around a place. It checks the last-seen time itself, so a silent rider is never found, even if the sweeper is late | 12.3 step 2, 13.2 |
| 8 | Metrics: number of riders online, number of pings, riders whom the sweeper should have removed | 23 |
| 9 | A contract test for the ping, more checks in `npm run smoke`, README, and the walkthrough answer to "how do location writes scale?" | 21, 25.3, 28 |

No migration is needed: nothing in this section is stored in Postgres.

### Not built in this section

| What | Section | What Section 6 prepares |
|---|---|---|
| Rider-available matcher, and adding its job after a ping | 7 | The result "this rider was offline before" |
| `rider:{id}:orders`, the list of orders that a rider carries | 7 | Pings already read it. Until then it is empty, so nothing is published on the live server. The tests fill it themselves |
| Capacity, pending offers and cool-down of the riders that the search finds | 7 | The search returns ids and distances, nearest first |
| All other sweepers | 7 | The BullMQ setup |
| Sending positions to customers, ETA, speed from recent pings | 8 | The published message and the latest position |
| `GET /api/admin/riders?online=true`, online riders in the stats | 10 | The last-seen times |
| Measured numbers for pings per second and p95 below 50 ms (§1.4) | 10 | The request duration is measured per route since Section 1 |
| Rate limit of the ping | 11 | — |
| ADR "Redis GEO (vs PostGIS)" | 13, as §19.5 says | The walkthrough notes |

A history of locations is not planned (§1.4, D23).

### What works on the live server after this section

- A rider can send pings and gets `202`.
- Riders go offline after 60 s of silence. **This includes the riders of `POST /api/eval/actors`:** they are online when they are created, and stay online only while they send pings (M3, accepted in §27).
- The first run of the sweeper removes all riders that earlier smoke checks left online.
- The effect is visible only in the number of online riders in `/metrics` and in the log of the worker, until Section 7 creates offers and Section 10 adds the list of riders.

## Part 2 — Files and modules

Paths starting with `src/` and `test/` are in `apps/api/`.

### New packages

`bullmq` 6 and `@nestjs/bullmq` 11, both in the plan's stack (§6), from the public npm registry.

- `@nestjs/bullmq` stays on version 11, like the rest of Nest. Version 12 is published only as an ES module, and our app and Jest use CommonJS.
- `bullmq` 6 uses the `ioredis` that is already installed. Version 5 would install a second copy.

### New: `src/`

| File | Responsibility |
|---|---|
| `queue/queue.module.ts` | Connects BullMQ to `REDIS_URL`. Section 7 uses it for its own queues |
| `queue/repeating-job.ts` | Registers a repeating job, tries again until it works, and closes queue and worker within a time limit. Section 7 uses it for its sweepers |
| `redis/channels.ts` | The names of the pub/sub channels of §8.3, `chan:order:{id}` and `chan:ops`, in one place, because Sections 7 and 8 use them too |
| `modules/location/location.controller.ts` | `POST /api/riders/:id/location`, with its documentation in `/docs` |
| `modules/location/location.dto.ts` | Request and response of the ping, including `latitude` / `longitude` |
| `modules/location/offline-sweeper.ts` | The job that repeats every 5 s: calls `removeSilent()` and writes the log line |
| `modules/location/location-metrics.ts` | Pings, riders online, riders overdue |
| `modules/location/location-api.module.ts` | Controller and metrics. Loaded only by `ApiModule` |
| `modules/location/location-worker.module.ts` | Sweeper and its queue. Loaded only by `WorkerModule` |

### Changed

| File | Change |
|---|---|
| `src/modules/location/location.service.ts` | Stores a ping, removes silent riders, finds nearby riders, counts online riders. It stays the only place that knows the location keys. `putOnline()` sends its commands as one Redis transaction instead of a plain pipeline; nothing else changes there |
| `src/redis/connect-redis.ts` | `autoResendUnfulfilledCommands: false`. By default, ioredis sends unanswered commands again after a reconnect, also if their caller already got an error. Tested on 2026-12-26: a ping that had failed with a timeout was stored later, and could overwrite a newer one |
| `src/api.module.ts`, `src/worker.module.ts` | Load the two new modules |
| `apps/api/package.json`, `package-lock.json` | The two packages |
| `scripts/smoke.mjs` | An eval rider sends pings; wrong tokens are refused |
| `README.md`, `docs/deployment.md`, `docs/walkthrough.md` | Sending a location, new live checks, answer on location writes |

`.env.example` does not change: `RIDER_OFFLINE_SECONDS` exists since Section 1 and is used here for the first time.

### Tests

| File | Content |
|---|---|
| `test/unit/location.spec.ts` | The body of a ping |
| `test/unit/public-routes.spec.ts` | Covers the new route without a change, because it reads all routes from `/docs-json` |
| `test/integration/location.int-spec.ts` | The endpoint and what it stores and publishes |
| `test/integration/nearby-riders.int-spec.ts` | The search |
| `test/integration/offline-sweeper.int-spec.ts` | The sweeper, also as a real BullMQ job |
| `test/races/location.race-spec.ts` | A ping and the sweeper at the same moment |
| `test/contract/location.contract-spec.ts` | The ping as the brief describes it |
| `test/support/test-app.ts` (changed) | See below |
| `scripts/smoke.test.mjs` (changed) | The new steps |

### Who calls whom

```text
API process                                    Worker process
location.controller ──► location.service       offline-sweeper ──► location.service
    │ counts pings           ▲                       │                   │
    ▼                        │                       │                   │
location-metrics ────────────┤                       │                   │
eval (putOnline) ────────────┤                       ▼                   ▼
Section 7: search ───────────┘                  BullMQ queue           Redis
```

`location` calls no other module (§5.5), so there is no circle.

### Points to know

- **Three small modules instead of one.** The existing `LocationModule` provides only `LocationService` and stays as it is. `LocationApiModule` imports it and `MetricsModule`. `LocationWorkerModule` imports it and `QueueModule`, which nobody else imports yet. `EvalModule`, and later `dispatch`, `riders` and `orders`, need only `LocationService`. If the sweeper were in the same module, every process that uses the service would also run it, including the `api` service.
- **Own Redis connections for BullMQ.** The worker of a queue waits for jobs with a command that blocks its connection. Our shared connection also gives up after 5 s and refuses commands while Redis is down; BullMQ must keep waiting instead. The `api` service gets no queue connection yet, because it adds no jobs before Section 7.
- **The number of online riders is read by the API** each time `/metrics` is requested, because the worker has no port. Every API process reports the same number.
- **Tests start in the role `api` from now on.** `createTestApp()` uses the default role `all`, which would start BullMQ in every test, also in the unit tests that have no Redis. Tests of the sweeper ask for the worker themselves.
- **Tests that make riders old use their own Redis database number**, because all test files share one Redis (note from Section 3) and `process-role.int-spec.ts` starts real workers on database 0. Tests that stop or empty Redis use their own container on a fixed port, as `providers.int-spec.ts` does.

## Part 3 — Interfaces and data flow

### Endpoint

| Endpoint | Access | Success | Errors |
|---|---|---|---|
| `POST /api/riders/:id/location` | rider, only with their own id | `202 { "accepted": true, "online": true, "server_time": "…" }` | 400; 401; 403 every other role, also admin; 404 the id of another rider; 503 Redis is not reachable |

The checks run in this order: token (401), role (403), id and body (400), own id (404). The token alone decides who the rider is; Postgres is not asked (§13.1). `server_time` is the time that was stored for the ping.

### Body

| Field | Rule |
|---|---|
| `lat` | Required number from −85 to 85 |
| `lng` | Required number from −180 to 180 |
| `latitude`, `longitude` | Used when `lat` or `lng` is missing or `null`. If both names are sent, the short one wins. Errors name `lat` and `lng` |
| `heading` | Optional, degrees from 0 to 360. `null` and numbers outside the range count as unknown; another type gets a 400 |
| `speed` | Optional, metres per second, 0 or more. Same rules as `heading` |
| `recorded_at` | Accepted in any form, neither checked nor stored: the time of arrival counts (D23) |
| Anything else | Ignored (D14) |

Numbers as text, such as `"12.97"`, get a 400, as in all other endpoints.

### Methods of `LocationService`

| Method | Contract |
|---|---|
| `putOnline(riders)` | Exists since Section 3. Now one Redis transaction, so that a rider is never stored by half |
| `recordPing(riderId, ping)` | Stores the ping and publishes it to the carried orders. Returns `{ at, wasOffline }`. Otherwise throws: `503 SERVICE_UNAVAILABLE` or the original error, see "503 or 500" |
| `findNearby(place, radiusM, count)` | Returns `{ riders: [{ id, distanceM }], isComplete }`: online riders only, nearest first, distance in whole metres. `isComplete` is false when Redis found `count` riders, so that there may be more. Throws on every Redis error, so that an outage never looks like "no riders" |
| `removeSilent()` | Takes silent riders offline, at most 1,000 in one step, until none is left. Publishes `RIDER_OFFLINE` after each step. Returns the ids of all removed riders |
| `countOnline()` | Number of riders whose last ping is less than 60 s old |
| `countOverdue()` | Number of riders who are still in `riders:last_seen` 15 s after they should have gone offline |

- **One definition of online:** `now − last ping < RIDER_OFFLINE_SECONDS`. Exactly 60.000 s of silence is offline. All methods use the same function for the limit.
- **Clock:** the clock of the server, as §8 defines for last-seen times. Every method reads it once.
- **Why `isComplete`:** Section 7 drops riders without capacity or with a pending offer after the search. If all 50 are dropped, it must ask again with a larger `count` (race test 10 in §21). Redis has no "next page" for such a search.

### One ping

```text
1. now = server clock
2. In one round trip, as one Redis transaction (MULTI … EXEC):
     ZSCORE   riders:last_seen  id              → previous ping, or nothing
     GEOADD   geo:riders        lng lat id
     ZADD     riders:last_seen  now id
     DEL      rider:{id}:loc
     HSET     rider:{id}:loc    lat lng ts [speed] [heading]
     SMEMBERS rider:{id}:orders                 → carried orders
3. Any command failed → error, no 202
4. wasOffline = no previous ping, or it is 60 s old or older
5. Only if there are carried orders: PUBLISH to each chan:order:{orderId}, all in one more round trip
6. The controller counts the ping. 202
```

**503 or 500.** `LocationService` decides, only for pings. The global error filter does not change, because the eval hook must keep its 500.

| Error from ioredis | Answer |
|---|---|
| Not a `ReplyError`: the connection is closed or lost, the command was refused while disconnected, or no answer came within 5 s | 503 |
| `ReplyError` that starts with `LOADING`: Redis is still reading its data after a restart | 503 |
| Every other `ReplyError`, such as a full Redis or a wrong type, also inside the transaction | 500, the original error is in the log |

- **Why a transaction and not only a pipeline:** a pipeline saves round trips, but commands of other clients can run in between. The sweeper could then remove the rider after `GEOADD` and before `ZADD`. The rider would count as online, but the search would not find them until the next ping. `MULTI` prevents this and costs no extra round trip.
- **Why `DEL` before `HSET`:** a ping without a speed must not keep the speed of the ping before. Nobody sees the moment in between.
- **Two pings at the same time:** Redis runs one after the other, and the later one wins, also if its phone sent it first (D23). The messages for the orders are sent after that, so two of them can arrive in the other order. Accepted: Section 8 ignores a position whose `at` is older than the last one.

### The offline sweeper

```text
Start of the worker, and each time the shared Redis connection is ready again:
  register the repeating job (every 5 s) in the queue "offline-riders", see below
Each run:
  1. limit = now − 60 s
  2. One Lua script, which Redis runs without anything in between:
       ZRANGEBYSCORE riders:last_seen -inf limit WITHSCORES LIMIT 0 1000
       ZREM these riders from riders:last_seen and geo:riders
       return ids and last-seen times
  3. PUBLISH RIDER_OFFLINE to chan:ops for each of them, in one round trip.
     If this fails: log line location.publish_failed, and continue
  4. Repeat from 2 while 1,000 riders were returned
  5. If anybody was removed: one log line
```

- **Why a script:** with separate commands, a rider could send a ping between the reading and the removal, and would be taken offline although they are active.
- `rider:{id}:loc` stays, as §13.2 says, so tracking can still show the last position.
- **Registering:** `queue.upsertJobScheduler()` with the fixed id `offline-riders`. The id makes the job exist once, no matter how many workers register it and how often. One function does this. It catches every error, logs it as `job.register_failed` (level `warn`), and tries again every 5 s until it works or the app closes. It never runs twice at the same time.
- **At the start of the worker,** the first registration gets 10 s. If it fails, the app does not start and names the reason, like for the other stores.
- **Connection of BullMQ:** the same `REDIS_URL` with `family: 0`, and the same settings for the queue and its worker, because `@nestjs/bullmq` gives a worker the settings of its queue. Both wait for Redis without a limit (`maxRetriesPerRequest: null`, which BullMQ requires). A registration that is sent during an outage runs after the reconnect; one that gets an error is tried again. (Changed with the batch plan of B3, approved by the owner on 2026-12-26. Before, the queue refused commands while disconnected.)
- **Errors of these connections** are logged with level `warn`, but not while the shared connection is down, because that is already in the log.
- A failed run is not repeated: the next one comes 5 s later and does the same work. Finished jobs are deleted; the last 100 failed ones are kept.
- One run at a time in each worker.
- **Shutdown:** the sweeper ends its current run in `onModuleDestroy`. By default, `@nestjs/bullmq` does this in the same step in which our `RedisModule` closes the shared connection, and a running sweep could lose it. Closing gets 5 s, then the BullMQ connections are cut. Without this limit, closing hangs while Redis is down (tested on 2026-12-26), and the process would end after 15 s with exit code 1.

### Search for nearby riders

```text
1. GEOSEARCH geo:riders FROMLONLAT <lng> <lat> BYRADIUS <radius> m ASC COUNT <count> WITHDIST
2. Nobody found → empty and complete
3. ZMSCORE riders:last_seen <ids>  → drop riders without a time or silent for 60 s
```

### Published messages

| Channel | Message | Reader |
|---|---|---|
| `chan:order:{id}` | `{ "type": "location", "lat", "lng", "heading", "speed", "at" }` | Section 8 |
| `chan:ops` | `{ "type": "RIDER_OFFLINE", "rider_id", "last_seen_at", "at" }` | later sections |

Times are ISO texts. `at` is the stored time of the ping, the same as `server_time`, or for `RIDER_OFFLINE` the server time that the step of the sweep used. A rider can send a ping between their removal and this message, so a reader of `chan:ops` compares `last_seen_at` with the current state. `heading` and `speed` are `null` while unknown. `type` tells the messages of one channel apart, and `speed` saves Section 8 a read for every ping.

### Metrics and log

| What | Detail |
|---|---|
| `rider_pings_total` | Counter of stored pings, increased by the controller. Rejected ones are in `http_request_duration_seconds` with their status |
| `riders_online` | Gauge, `countOnline()` at every request of `/metrics`. If Redis does not answer, the value is `NaN` and all other metrics are still returned. Several API processes report the same number, so a dashboard must take the maximum, not the sum |
| `riders_overdue` | Gauge, `countOverdue()`, read in the same way. Normally 0. A higher value for more than a few seconds means that the sweeper has stopped; `riders_online` would not show this |
| Log `riders.offline` | Level `info`, once per run that removed somebody: `count` and at most 20 `rider_ids` |

## Part 4 — Edge cases and failure modes

### Request

| Rider sends | Result |
|---|---|
| No body, a list, a text, or `{}` | 400, names `lat` and `lng` |
| Invalid JSON | 400 (Section 1) |
| `lat: 90` or `lng: 181` | 400 |
| `lat: 0, lng: 0` | 202, a real place |
| `lat: null, latitude: 12.97` | `latitude` is used |
| `lat: "12.97", latitude: 12.97` | 400: a value under the short name wins, also a wrong one |
| `1e999`, which JavaScript reads as infinite | 400 as `lat` or `lng`; unknown as `speed` or `heading` |
| `heading: 360` | Accepted and stored as 360 |
| `recorded_at` an hour ago, in the future or no date | 202, no effect |
| The same position again | 202. A rider who waits is still online |
| A jump of 500 km | 202 (D23) |
| The id in the URL in capital letters | Works: ids are compared in lowercase |
| An id that is no UUID | 400 |
| A valid token of a rider, whatever Postgres says | 202. No endpoint deletes riders |

A rejected ping changes nothing. The rider does not count as active because of it.

### Online and offline

| Situation | Result |
|---|---|
| Silent for 59.999 s / 60.000 s | Online / offline, the same for ping, search, sweeper and metric |
| Silent for 61 s, the sweeper has not run yet | The search leaves the rider out. A ping now returns "was offline", although no `RIDER_OFFLINE` was published |
| Ping and sweeper at the same moment | Ping first: the rider stays. Sweeper first: the rider is removed, and the ping puts them back. Never half of it: a rider is in both `geo:riders` and `riders:last_seen`, or in neither |
| A new rider who never sent a ping | Offline. The first ping returns "was offline" |
| Offline rider who carries an order | The order stays assigned (§12.8), and `rider:{id}:loc` keeps the last position. The next ping is published to the order as usual |
| Rider with a pending offer goes offline | Can still accept (D19). Section 6 does not touch offers |
| Servers whose clocks differ by 1 s | Riders go offline up to 1 s earlier or later. Accepted (§8) |

### Search

| Situation | Result |
|---|---|
| Place beyond latitude ±85.05, for example a restaurant near a pole | Empty and complete, without asking Redis, which would answer with an error |
| Across longitude 180 | Works; checked with Redis 7 |
| Rider exactly at the edge of the radius | Decided by Redis, which stores positions with an error below 1 m |
| Many silent riders nearby while the worker is down | They use up places of the `count`, but `isComplete` is then false, and Section 7 can ask for more |

### Failures

| Failure | Result |
|---|---|
| Redis is not reachable, or gives no answer within 5 s | 503 `SERVICE_UNAVAILABLE`, with the message that the location can be sent again. Nothing or everything was stored; both are fine. The eval hook keeps its 500, because its users are already saved in Postgres and a second try would create more |
| Redis is full (`noeviction`), or a key has a wrong type | 500, with the cause in the log |
| The connection is lost while a ping has no answer | 503. The ping is not sent again after the reconnect |
| The ping is stored, but publishing fails | 202 and a log line `location.publish_failed`, level `warn`. The position is stored, and the customer gets the next one 5 s later. An error would also lose "was offline" |
| An order that is already delivered is still in `rider:{id}:orders` | One message to a channel without readers. No harm; Section 7 cleans up the set |
| Postgres is down | No effect on pings, search and sweeper |
| The worker is down | Silent riders are still left out by the search. `riders_online` stays right. Only `RIDER_OFFLINE` is late, and `riders_overdue` goes up |
| Riders are removed, but publishing fails | Log line `location.publish_failed`. The run continues with the next riders, and `riders.offline` is still written |
| The sweeper crashes after the removal and before publishing | These `RIDER_OFFLINE` messages are lost. Accepted: they only inform ops, and the last-seen time tells the same |
| The sweeper crashes before the removal | The next run does the work |
| Two workers, for example during a deploy | One run per interval. Two runs at once would also be harmless, because the script returns each rider to only one of them |
| Redis restarts and keeps its data | Riders who were silent only because of the outage may be swept, and return with their next ping |
| **Redis restarts and loses its data** | Riders return with their next ping, within 5 s. **The repeating job is lost too**, see below |
| The job cannot be registered | Logged, and tried again every 5 s |
| The worker stops while Redis is down | Its connections are cut after 5 s; exit code 0 |
| Error inside a run | Logged as `job.failed`, level `error`, and the next run follows after 5 s. Errors of the BullMQ connection get a listener, so that they never end the process |

**The lost job.** Repeating jobs live in Redis. A test with BullMQ 6 and an emptied Redis (2026-12-26) showed: the worker reconnects by itself, but the job never runs again until somebody registers it. The master plan expects the sweepers to repair everything after a Redis restart (§27), so the sweepers themselves must come back. The worker therefore registers its job at the start **and each time the shared Redis connection is back**. Registering twice changes nothing. Section 7 needs the same for its sweepers. On Railway, Redis keeps its data on disk (§25.1), so this is rare there; the local Redis can lose it.

### Accepted limits

- **`rider:{id}:loc` is never deleted.** One small entry per rider who ever sent a position. The rider's row in Postgres stays as well.
- **After a Redis outage of more than 60 s,** every rider counts as "was offline" with the next ping. In Section 7, this starts one matcher job per rider at once. The queue spreads this work.
- **"Was offline" can get lost.** If a ping is stored but its answer comes too late, the client gets a 503, and its next ping finds an online rider. In Section 7, the stuck-order sweeper covers this within 10 s.
- **No limit on the number of pings** before Section 11. A rider can only change their own position.

## Part 5 — Test cases

Integration, race and contract tests use a real Redis 7 (Testcontainers). Tests do not wait 60 s: they write an old last-seen time directly into Redis, or start the app with a small `RIDER_OFFLINE_SECONDS`. Every file that makes riders old, or reads all riders, uses its own Redis database number. Pub/sub channels are shared by all database numbers of one Redis, so these tests look only at messages about their own riders and orders.

### Unit tests (no Docker)

| File | Cases |
|---|---|
| `location.spec.ts` | Every row of the body table in part 3 and of the request table in part 4: both names of the coordinates, the limits at their edges (85, 85.0001, −85, 180, 180.0001), text as a number, `1e999`, `null`, unknown `heading` and `speed`, `recorded_at` in any form. The error names the field. The definition of online: 59.999 s, 60.000 s, no last ping |
| `public-routes.spec.ts` | No change: finds the new route in `/docs-json` and checks that it needs a token and documents its 403 |

### Integration tests

**`location.int-spec.ts`**, with `createTestApp()` and the database of `fakeStores()`, which answers no query. This proves that a ping needs no Postgres. (The real app still refuses to start without Postgres.)

- A ping → 202 with exactly `accepted`, `online`, `server_time`. `geo:riders`, `riders:last_seen` and `rider:{id}:loc` contain the ping, all with the same time as `server_time`.
- A second ping replaces the first. If it has no speed, the old speed is gone.
- Another rider's id → 404. Customer, restaurant and admin → 403. No token → 401. No UUID → 400. The id in capital letters → 202. After each rejected request, all keys are unchanged.
- `wasOffline`: true for the first ping, false for the next, true after 60 s of silence, also when the rider is no longer in Redis (the test removes them itself). False after `putOnline()`, as for a new eval rider.
- With two orders in `rider:{id}:orders`: both channels get exactly the message of part 3, with `null` for unknown values. Without orders: nothing is published.
- Publishing fails (forced in the test) → 202, the ping is stored, and the log has `location.publish_failed`.
- With `MONITOR`, looking only at commands with the id of this rider: the ping runs between `MULTI` and `EXEC`.
- **Outages, with a Redis container of their own:** stopped → 503 at once, not after 5 s; after its return → 202 without a restart of the app. Paused → 503 after 5 s.
- The connection is cut while a ping has no answer → 503, and nothing is stored after the reconnect.
- A full Redis and a wrong type in `geo:riders` → 500. The eval hook still answers 500 without Redis (existing test).
- `/metrics`: `rider_pings_total` counts only stored pings. `riders_online` leaves out riders who are silent but not yet swept. `riders_overdue` counts a rider after 76 s of silence, not after 74 s. Without Redis both are `NaN`, and the other metrics are still there.

**`nearby-riders.int-spec.ts`**

- Riders at known distances → nearest first, with the right distance in metres (±1 m against `distanceKm()`). Riders outside the radius are missing.
- A silent rider who is still in `geo:riders` is not found, also when they are the nearest.
- `isComplete`: false when Redis finds `count` riders, also if some of them are silent; true with one rider less. A larger `count` finds the rest.
- Redis is not reachable → an error, not an empty result.
- Nobody nearby, empty Redis, latitude 86 → empty and complete. A search across longitude 180 works.

**`offline-sweeper.int-spec.ts`**

- `removeSilent()`: riders with 59 s and 61 s of silence → only the second is removed, from both keys. `rider:{id}:loc` stays.
- 2,500 silent riders → all removed in one call.
- `RIDER_OFFLINE` on `chan:ops` for each removed rider, with the right last-seen time. One log line per run with the number and at most 20 ids. A run without silent riders logs nothing.
- **As a real job:** the app starts in the role `worker` with `RIDER_OFFLINE_SECONDS=2`. A rider is removed without any call from the test, within about 7 s.
- Two apps in the role `worker` → one job in Redis, and each rider is reported once.
- The role `api` registers no job.
- **All data of Redis is deleted and the connection is cut** → the job is back after the reconnect, and a silent rider is removed. This test uses its own Redis container.
- The first registration after a reconnect fails (forced) → logged, tried again, and the job exists.
- Publishing fails (forced) with 1,500 silent riders → all are removed, both log lines are there.
- A run that fails (forced) is logged, and the next run works.
- The app closes during a run (held open in the test) → the run ends completely before the connection closes.
- BullMQ cannot connect at the start → the app does not start, and the message has no password.

**`process-role.int-spec.ts`**: Redis is stopped, then the worker gets SIGTERM → exit code 0 in less than 10 s. Without a change, the built app still exits with code 0 on SIGTERM in all three roles, and logs no warning. This now includes BullMQ.

### Race tests (`test/races/location.race-spec.ts`)

Each runs 50 times in one test run.

| # | Race | Expected every time |
|---|---|---|
| L1 | 20 silent riders send a ping while two sweeps run | All 20 are online afterwards, in both keys, and the search finds them |
| L2 | 5 sweeps at once with 100 silent riders | Each rider is returned by exactly one sweep |
| L3 | One offline rider sends 50 different pings at once | Exactly one ping says "was offline". `geo:riders`, `riders:last_seen` and `rider:{id}:loc` all come from the same ping |

**Proof that the races find mistakes:** before the batch is closed, the Lua script is replaced by separate commands for reading and removing. L1 and L2 must then fail. The missing `MULTI` of the ping cannot be provoked reliably, because Redis usually reads all commands of a pipeline in one go. The test with `MONITOR` in `location.int-spec.ts` therefore checks the commands themselves.

### Contract test (`test/contract/location.contract-spec.ts`)

Written only from `docs/BRIEF.md`: create a rider with `POST /api/eval/actors`, then send `{ "lat", "lng" }` to `POST /api/riders/:id/location` with the token from the response → a 2xx answer. The brief names neither the fields nor the status code of this request, so the test also sends `latitude` and `longitude`.

### Script tests and live checks

- `npm run smoke` gets one more check: an eval rider sends a location (202), a latitude of 91 is refused (400), another rider's id is refused (404), and a customer is refused (403). `smoke.test.mjs` breaks each step once, and the check must name it.
- By hand, once, after the deploy: send one ping in `/docs`, then see in the log of the worker that this rider goes offline between 60 and about 65 s later. The log line is the proof; `riders_overdue` in `/metrics` stays 0.

Goal: at least 85 % coverage (statements) of `src/modules/location/` and `src/queue/`. §21 does not require it for this module.

Speed is not tested here: numbers from a laptop say little about the server. Section 10 measures the p95 of the ping (§1.4) on the live deployment.

There are no open questions in part 5.

## Part 6 — Comparison with the brief and the master plan

**`docs/BRIEF.md`: no mismatch.** The path is as required. M3 is covered: pings go to Redis GEO, and riders who are silent for 60 seconds go offline. The checklist row "Location store" is covered by the ping, the search and the sweeper. The brief names neither the fields nor the status code of the ping; both are our decisions (§11.7).

**Already changed in the master plan**, with the answers to parts 2 to 4: §5.5, §7, §10.3, §11.7, §13.1 step 4.

**Thirteen more mismatches.** None changes a decision of §26. M1 is in `CLAUDE.md`, M13 in `docs/PROGRESS.md`, all others are in the master plan. The owner accepted all recommendations on 2026-12-26, and the documents are updated. M6 and M7 are left to Sections 7 and 9.

| # | Where | Mismatch | Recommendation |
|---|---|---|---|
| M1 | `CLAUDE.md`, core design rules | "All expiry/time comparisons use the DB clock", with the webhook as the only exception. Master plan §8 also uses the server clock for last-seen times, and the design follows §8. The database clock would need a query for every ping | Add last-seen times as the second exception |
| M2 | §13.1 step 3 | It describes a plain pipeline. The design sends the same commands as one Redis transaction in one round trip, and deletes `rider:{id}:loc` before writing it, so that no old speed remains | Add both |
| M3 | §13.1 step 5 | "Older than 60 s". The glossary, §12.7 and the design say 60 s **or more** | Correct the wording |
| M4 | §13.2 | It reads and then removes silent riders. The design does both in one Lua script, at most 1,000 riders at a time, because a ping in between would be lost | Add it |
| M5 | §12.7, §27 | A Redis restart that loses data also deletes the repeating jobs. The plan expects the sweepers to repair everything afterwards | Add to §12.7: every worker registers its sweepers at the start and after each reconnect |
| M6 | §12.3, §12.6 | "`COUNT 50` per ring" is said to be enough, so that riders with pending offers do not hide free ones. With more than 50 such riders nearby it is not, and race test 10 (§21) tests exactly this | Section 7 decides how it asks for more. The search already supports it (`isComplete`) |
| M7 | §16.4 | `RIDER_STATIONARY` needs positions of the last 3 minutes, which no key of §8.3 stores | Section 9 decides (answer to part 1). No change now |
| M8 | §8.3 | The channels have more writers than listed: a ping writes to `chan:order:{id}`, the offline sweeper to `chan:ops` | Add them |
| M9 | §10.1 | Coordinates allow a latitude of ±90 everywhere. A ping and `near` of the eval hook allow ±85 | Name the two exceptions |
| M10 | §5.4 | In the diagram, a ping publishes "location/ETA". §13.1 says that the ping does not calculate the ETA | Change it to "publish location" |
| M11 | §23, §25.3 | The log lines `riders.offline` and `location.publish_failed`, and the location check of the smoke check, are missing | Add them |
| M12 | §10.4 | `SERVICE_UNAVAILABLE` does not name the ping, and says that nothing was saved. If Redis answers too late, a ping may have been stored | Add the ping, and that sending it again is safe in both cases |
| M13 | `docs/PROGRESS.md`, roadmap | Row 6 names neither BullMQ nor the search for nearby riders; row 7 names the queue | Add both to row 6 |

## Tasks

| ID | Task | Plan § | Files | Test | Risk |
|---|---|---|---|---|---|
| 6.1 | The ping: body, storing, "was offline", publishing to carried orders, 503 or 500, no commands sent again after a reconnect, `putOnline()` as a transaction, `/docs` | 11.7, 13.1, 8.3 | `src/modules/location/{location.controller,location.dto,location.service,location-api.module}.ts`, `src/redis/{channels,connect-redis}.ts`, `src/api.module.ts` | `location.spec.ts`, `location.int-spec.ts`, `public-routes.spec.ts`, race L3, `location.contract-spec.ts` | medium |
| 6.2 | Metrics: pings, riders online, riders overdue | 23 | `src/modules/location/{location-metrics,location.service,location-api.module}.ts` | `location.int-spec.ts` | low |
| 6.3 | Search for the nearest online riders | 12.2, 12.3 step 2 | `src/modules/location/location.service.ts` | `nearby-riders.int-spec.ts` | medium |
| 6.4 | BullMQ setup, tests start in the role `api` | 5.2, 6 | `apps/api/package.json`, `package-lock.json`, `src/queue/{queue.module,repeating-job}.ts`, `test/support/test-app.ts` | full suite, `process-role.int-spec.ts` | medium |
| 6.5 | Offline sweeper: Lua script, `RIDER_OFFLINE`, repeating job, registering again until it works, shutdown with a time limit | 13.2, 12.7, D33 | `src/modules/location/{offline-sweeper,location.service,location-worker.module}.ts`, `src/worker.module.ts` | `offline-sweeper.int-spec.ts`, races L1 and L2 | medium |
| 6.6 | Smoke check, README, deployment guide, live checks, walkthrough answer on location writes | 25.3, 28 | `scripts/smoke.mjs` and its test, `README.md`, `docs/deployment.md`, `docs/walkthrough.md` | `smoke.test.mjs`, live run | low |

## Batches

- [x] **B1** — 6.1, 6.2: the complete ping. The metrics count what the ping stores.
- [x] **B2** — 6.3: the search. Separate because it can fail independently, and before B3 because race L1 uses it.
- [x] **B3** — 6.4, 6.5: BullMQ and its first job. Without a job, the setup could not be tested.
- [x] **B4** — 6.6: delivery. Separate because it can fail for reasons outside the code.

Every batch can be pushed when it is closed. After B1 and before B3, riders on the live server do not go offline yet, as today; nothing depends on it before Section 7.

## Definition of done

- [x] All batch tests green, full suite green; race tests pass 50 times each
- [x] Coverage of `src/modules/location/` and `src/queue/` at least 85 % (statements)
- [x] Code review report saved in `docs/reviews/section-06/` and resolved for every batch
- [x] Deployed; live check passed, including a rider who goes offline
- [x] Drift check run and resolved
- [x] PROGRESS.md updated
- [x] Owner given explanation + judge questions

An ADR is not required: the section is not high risk, and "Redis GEO (vs PostGIS)" is written in Section 13 (§19.5).

## Notes and review findings

(One line per completed task and per review finding accepted / rejected, with date.)

**B1 (2026-12-26)** — report: `docs/reviews/section-06/B1-code-review.md`

- 6.1 done: `POST /api/riders/:id/location`, `recordPing()` in one Redis transaction, publishing to the carried orders, 503 or 500, no commands sent again after a reconnect, `putOnline()` as a transaction. Tests: `location.spec.ts`, `location.int-spec.ts`, race L3 in `location.race-spec.ts`, `location.contract-spec.ts`; `public-routes.spec.ts` covers the new route without a change.
- 6.2 done: `rider_pings_total`, `riders_online` and `riders_overdue` in `location-metrics.ts`. Tests: `location.int-spec.ts`.
- Differences from this file, approved by the owner with the batch plan (2026-12-26):
  - 503 or 500 is decided by the first refused command. When Redis refuses a command inside a transaction, `EXEC` itself only says `EXECABORT`; the reason, such as `LOADING` or `OOM`, is in `previousErrors`.
  - The 503 carries the original error as `cause`, only for the log.
  - The limit of ±85 is now `MAX_GEO_LAT` in `is-coordinate.decorator.ts`, used by the ping and the eval hook.
  - New test helper `test/integration/setup/test-redis.ts`; its comment lists which file uses which Redis database number.
  - "No answer" and "connection cut" are tested through a small TCP proxy instead of a paused container.
  - Race L3 uses two Redis connections, like two API processes.
  - The metrics library writes `Nan`, not `NaN`.
- Finding 1 (no test proved that `putOnline()` is a transaction): accepted, fixed with a test.
- Proof that the tests find mistakes, then undone: without `autoResendUnfulfilledCommands: false`, the "cut" test fails; with a pipeline instead of `multi()`, the tests of the commands fail, for the ping and for `putOnline()`; without `previousErrors`, the tests for `LOADING` and for a full Redis fail.
- For B2 and B3: use a new database number for every test file that makes riders old, and add it to the comment in `test-redis.ts`. Wait for a reconnect with `redis.once('ready')`, not with `once()` from `node:events`, which also fails on the errors of each attempt.
- For B3: `offlineLimit()` is the one definition of offline; a last-seen time up to and including the limit is offline. `OPS_CHANNEL` exists in `redis/channels.ts`. Correct the comment of `createActors()` in `eval.service.ts`, which says that riders can stay online forever.
- Until B3 is live, `riders_overdue` is above 0, because nothing removes silent riders yet.

**B2 (2026-12-26)** — report: `docs/reviews/section-06/B2-code-review.md`

- 6.3 done: `findNearby()` in `location.service.ts` returns the online riders around a place, nearest first, and `isComplete`. Tests: `nearby-riders.int-spec.ts` (Redis database number 4).
- Review: no findings.
- Additions to this file, approved by the owner with the batch plan (2026-12-26):
  - The limit of ±85.05 for the place is a constant of its own, `MAX_SEARCH_LAT`. `MAX_GEO_LAT` (85) is the limit for stored riders.
  - "Redis is not reachable" is tested with a closed connection, because B1 already tests outages of the shared connection.
  - Three more test cases: a rider without a last-seen time, a place at latitude ±85.05, a wrong type in `geo:riders`.
- Proof that the tests find mistakes, then undone: without the check of the last-seen time, three tests fail; with `isComplete` calculated after silent riders are dropped, one test fails.
- For B3: race L1 can use `findNearby()`. The next free Redis database number is 5.

**B3 (2026-12-26)** — report: `docs/reviews/section-06/B3-code-review.md`

- 6.4 done: `bullmq` 6 and `@nestjs/bullmq` 11, `QueueModule`, `RepeatingJob` (registers its job at the start and after each reconnect, and closes within 5 s). Tests start in the role `api`; `createTestWorker()` starts a worker. Tests: full suite, `process-role.int-spec.ts` (new: SIGTERM while Redis is down).
- 6.5 done: `removeSilent()` with one Lua script, `RIDER_OFFLINE` on `chan:ops`, `OfflineSweeper` every 5 s. Tests: `offline-sweeper.int-spec.ts` (Redis database number 5), races L1 and L2 in `location.race-spec.ts`.
- Differences from the first version of this file, approved by the owner with the batch plan (2026-12-26):
  - Queue and worker have the same connection settings, and both wait while Redis is down.
  - The test "Redis is stopped, then SIGTERM" is in `process-role.int-spec.ts`, which already starts the built app.
  - The root `package.json` blocks the install script of `msgpackr-extract`, an optional package of BullMQ.
  - One more test: BullMQ cannot connect at the start.
  - Log lines `job.failed` and `job.register_failed` (§23).
- Added while building: two `warn` lines as plain sentences, "BullMQ is closed before it has finished" and "BullMQ error". All workers of a test file share one list of log lines, because `nestjs-pino` keeps one logger per process.
- Finding 1 (in the role `all`, 5 s for BullMQ and 10 s for the slowest query use the whole shutdown limit of 15 s): accepted as a limit, noted for Section 7.
- Finding 2 (the test of a failed start had only 1 s of tolerance): accepted, fixed; the upper limit is now 15 s.
- Proof that the tests find mistakes, then undone: with separate commands instead of the Lua script, L1 and L2 fail; without registering after a reconnect, both tests of a Redis that lost its data fail; without the time limit when closing, the SIGTERM test fails.
- Tried by hand with the built app: a rider went offline 60.6 s after the only ping.

**B4 (2026-12-26)** — report: `docs/reviews/section-06/B4-code-review.md`

- 6.6 done: the smoke check sends a location and three that must be refused; "Try the API" with a location in the README, live checks and problems in the deployment guide, walkthrough answers on rider locations. Tests: `smoke.test.mjs`; each new step is broken at least once, and the check must name it.
- Review: no findings.
- Differences from this file, approved by the owner with the batch plan (2026-12-26):
  - The 404 is checked with a random UUID instead of the id of a second rider, because the endpoint compares the id only with the token.
  - The walkthrough has four more answers: Redis GEO or PostGIS, how riders go offline, a ping and the sweeper at the same moment, and a Redis that fails or loses its data.
  - The deployment guide has two more problems, and a check for `job.register_failed`.
- Coverage (statements), measured with the integration, race and contract tests: `src/modules/location/` 99.5 %, `src/queue/` 98.4 %.
- Live, on commit `c52c71b` (B1 to B3): smoke check 8 of 8. About 85 s later, `riders_online` had gone from 1 to 0 and `riders_overdue` was 0, so the live worker removes silent riders.
- Check by hand (2026-12-26): the owner sent a location in the live `/docs`, checked the log of `worker` on Railway, and confirmed that everything works.

**Drift check (2026-12-26)** — report: `docs/reviews/section-06/drift.md`

- No mismatch with the brief. All 3 items accepted and fixed: the description of `POST /api/eval/actors` in `/docs` says when riders go offline; master plan §7 (`queue/`) and §25.3 (time limit for running jobs). No endpoint behaves differently.

**For later sections**

- For Section 7: `RepeatingJob` is the base of its sweepers. Each one closes within 5 s, but Nest closes modules one after the other, so several sweepers could together exceed the shutdown limit of 15 s. Close them at the same time.
- For Section 7: a queue in the API must fail fast while Redis is down, so it needs other connection settings than `QueueModule`, which waits.

- For Section 7: after a ping that returns `wasOffline`, and after `putOnline()` of the eval hook, add the matcher job. `location` must not call `dispatch` (§5.5), so it adds the job to the queue itself.
- For Section 7: its sweepers must also be registered again after a reconnect, and its workers must finish before the shared Redis connection closes.
- For Section 7: `findNearby()` returns at most `count` riders. Ask again with a larger `count` while `isComplete` is false and no candidate is left (M6).
- For Section 7: `wasOffline` is not guaranteed after a 503. The matcher must not be the only way to find waiting orders.
- For Section 7: §23 lists the metric "queue depth", which does not exist yet. Dispatch is the first queue in which waiting jobs matter.
- For Section 8: ignore a position whose `at` is older than the last one that was sent. The message of a ping has `speed`, which the `location` event of §14.2 does not show.
- For Section 9: `RIDER_STATIONARY` needs data that no key stores yet (M7).

**Design review (2026-12-26)** — reports: `docs/reviews/section-06/design-comprehension.md` (C) and `design-critic.md` (K). All decided by the owner. No finding contradicts the brief or a decision of §26.

- C1, K5 (who publishes `RIDER_OFFLINE`, and what if it fails): accepted, `removeSilent()` after each step; a failure is logged and the run continues. Publishing inside the Lua script **rejected**, because it would move the message format into Lua; readers compare `last_seen_at` instead.
- C2, K3 (503 or 500): accepted, `LocationService` decides by the kind of error. The eval hook keeps its 500.
- C3, K10 (test setup of the ping): accepted, database of `fakeStores()`, own container for outages, `MONITOR` filtered by rider.
- C4, K12 (open mismatches): resolved, M1 to M13 are decided.
- C5, K1 (registering the job can fail): accepted, one function that tries again every 5 s, and a time limit at the start.
- C6 (modules and imports): accepted.
- C7 (who counts pings): accepted, the controller.
- C8 (meaning of `at`): accepted.
- C9 (`MONITOR` test without a task): accepted, `location.int-spec.ts`, task 6.1.
- C10 (search without Redis): accepted, it throws.
- K2 (commands sent again after a reconnect): accepted, switched off for the shared connection. Confirmed by a test before the decision.
- K4 (nobody notices a stopped sweeper): accepted, metric `riders_overdue`. A smoke check for it **rejected**, because `/metrics` can need a token.
- K6 (messages of two pings in the wrong order): accepted as a limit, noted for Section 8.
- K7 (`putOnline()` can store half a rider): accepted, one Redis transaction.
- K8 (shutdown without Redis): accepted, 5 s and then a forced close. Confirmed by a test: closing the queue hangs.
- K9 ("was offline" can get lost): accepted as a limit, noted for Section 7.
- K11 (test of B1 needs code of B3): accepted, the test removes the rider itself.
