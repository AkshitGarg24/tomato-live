# Architecture

How Tomato Live is built, why it is built like this, and what we gave up for it. The complete design is in the [master plan](docs/TOMATO_LIVE_MASTER_PLAN.md); answers to likely questions, with links to code and tests, are in the [walkthrough notes](docs/walkthrough.md).

**Contents:** [Overview](#overview) · [Life of an order](#life-of-an-order) · [Modules](#modules) · [Data model](#data-model) · [Dispatch](#dispatch) · [Trade-offs](#trade-offs) · [Failures](#failures) · [Scaling](#scaling) · [Known limits](#known-limits)

## Overview

```mermaid
flowchart LR
    C[Customer] & R[Restaurant] & RD[Rider] & A[Admin dashboard] -->|HTTPS| API
    PP[Payment provider] -->|signed webhook| API
    subgraph Image["One Docker image"]
        API["<b>api</b><br/>REST, tracking streams (SSE),<br/>dashboard"]
        W["<b>worker</b><br/>dispatch, offer expiry,<br/>matcher, sweepers"]
    end
    API -->|transactions| PG[(PostgreSQL<br/>source of truth)]
    W -->|transactions| PG
    API -->|positions, new jobs| RDS[(Redis<br/>GEO, queues, pub/sub)]
    RDS -->|jobs| W
    RDS -->|live events| API
    API -->|support questions| G[Gemini]
```

- **`api`** answers requests in milliseconds. It never searches for a rider itself; it only adds a job to a queue.
- **`worker`** has no HTTP server. It takes jobs from the queue and runs the repeating jobs.
- Both run from the same image. `PROCESS_ROLE` (`api`, `worker` or `all`) decides which one starts. They never call each other: they share only Postgres and Redis.
- **PostgreSQL decides everything that must be correct:** who gets an order, how many orders a rider carries, whether an event was already processed.
- **Redis makes things fast:** live positions, the queue, and messages between processes. If it loses its data, no order is lost.

## Life of an order

```mermaid
sequenceDiagram
    autonumber
    participant Cu as Customer
    participant API
    participant PG as Postgres
    participant Q as Redis
    participant W as Worker
    participant Ri as Rider

    Cu->>API: POST /api/orders (Idempotency-Key)
    API->>PG: save order (PLACED) and key together
    Note over API: Payment provider sends the signed webhook
    API->>PG: save event and payment, PLACED → ACCEPTED
    Note over API: Restaurant marks the order as READY
    API->>PG: ACCEPTED → READY
    API->>Q: after the commit: add a dispatch job
    Q->>W: job
    W->>Q: nearest online riders
    W->>PG: remove full riders, create an offer for 30 s
    Ri->>API: accept the offer
    API->>PG: lock the order, assign the rider, load + 1
    loop every 5 s
        Ri->>API: location
        API->>Q: store and publish the position
        API-->>Cu: location and new ETA (SSE)
    end
    Ri->>API: PICKED_UP, then DELIVERED
    API->>PG: load - 1
    API-->>Cu: status events, then the stream ends
```

Allowed changes: `PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED`. Only a payment sets ACCEPTED. A customer or a restaurant can cancel until READY, an admin until DELIVERED. The system cancels orders that are unpaid for 15 minutes, or READY without a rider for 30 minutes. The table of all changes is in [`transitions.ts`](apps/api/src/modules/orders/transitions.ts).

## Modules

All are in [`apps/api/src/modules`](apps/api/src/modules). Each module owns its tables. Others may read them, but change them only through its service, inside the same transaction if needed.

| Module        | Responsible for                                        |
| ------------- | ------------------------------------------------------ |
| `auth`        | Users, login, JWT, roles                               |
| `restaurants` | Restaurants and menus                                  |
| `orders`      | Orders, status changes, idempotency, timeline          |
| `payments`    | Webhook with its signature, payments, mock provider    |
| `riders`      | Capacity and load of riders                            |
| `location`    | Live positions in Redis, riders going offline          |
| `dispatch`    | Search, offers, accept, expiry, matcher, sweepers      |
| `tracking`    | Streams for customers, ETA                             |
| `support`     | AI answers, reasons for late orders                    |
| `admin`       | Audit, statistics, riders, late orders, creating users |
| `eval`        | Test hook of the brief                                 |

The dashboard is a React app in [`apps/web`](apps/web). The API serves its built files.

## Data model

```mermaid
erDiagram
    users ||--o| riders : "is (same id)"
    users ||--o| restaurants : owns
    users ||--o{ orders : places
    restaurants ||--o{ menu_items : has
    restaurants ||--o{ orders : receives
    riders ||--o{ orders : delivers
    orders ||--|{ order_items : contains
    orders ||--o{ order_events : "timeline"
    orders ||--o{ offers : "offered in"
    riders ||--o{ offers : receives
    orders ||--o{ payments : "paid by"
    webhook_events ||--o| payments : "recorded as"
    users ||--o{ idempotency_keys : sends
    orders ||--o{ idempotency_keys : "created with"
    orders ||--o{ support_interactions : "asked about"
```

The tables are defined in [`database/schema`](apps/api/src/database/schema). The rules below are part of the database, so code with a mistake cannot break them:

| Table              | Rule                                           | Prevents                                   |
| ------------------ | ---------------------------------------------- | ------------------------------------------ |
| `offers`           | Unique index: one `ACCEPTED` offer per order   | Two riders for one order                   |
| `offers`           | Unique index: one `PENDING` offer per order    | Two riders being asked at once             |
| `offers`           | Unique index: one `PENDING` offer per rider    | One rider being promised to several orders |
| `riders`           | `CHECK (active_orders BETWEEN 0 AND capacity)` | More orders than a rider can carry         |
| `orders`           | A PICKED_UP or DELIVERED order has a rider     | Deliveries by nobody                       |
| `orders`           | `total = subtotal + delivery_fee`              | Wrong totals                               |
| `webhook_events`   | Primary key: the event id of the provider      | The same payment counting twice            |
| `payments`         | Unique index: one successful payment per order | Paying an order twice without noticing     |
| `idempotency_keys` | Primary key: user and key                      | Duplicate orders after a repeated request  |

Other decisions:

- **Money** is stored in paise as whole numbers, and shown in rupees.
- **`order_events`** gets a row in the same transaction as each change. It is the timeline of the order, and the source for events that a customer has missed.
- **`riders.active_orders`** is a counter, so that an accept can check the capacity with one `UPDATE`. The audit counts the orders again and compares.

**In Redis:**

| Key                 | Content                                         |
| ------------------- | ----------------------------------------------- |
| `geo:riders`        | Position of every online rider                  |
| `riders:last_seen`  | Time of the last location of each rider         |
| `rider:{id}:loc`    | Latest position with speed and heading          |
| `rider:{id}:orders` | The orders that get the locations of this rider |
| `chan:order:{id}`   | Messages for the tracking streams of an order   |
| `bull:*`, `rl:*`    | Queues, rate limits                             |

## Dispatch

**Search.** The worker looks for online riders within 2 km of the restaurant, then 4 km, then 7 km. Postgres removes riders who are full, already have an open offer, or have just declined this order. The nearest one gets the offer. A rider who already carries an order counts as 1.5 km further away.

**Accept.** This one transaction prevents double assignment:

1. Lock the order row. Every other change of this order now waits.
2. Check with the time of the database: the offer is open, its 30 seconds are not over, the order has no rider.
3. Offer → ACCEPTED, order → rider set, load of the rider + 1. Each `UPDATE` repeats its condition, such as `active_orders < capacity`.
4. If one of them changes no row, everything is undone.

All transactions lock in the same order: order → offer → rider. So they do not normally block each other, and a deadlock is repeated.

**No answer.** A job ends the offer after 30 seconds, and the order goes to the next rider. A late accept gets `409 OFFER_EXPIRED` even if this job has not run yet, because the accept checks the time itself.

**No free rider.** The order waits. When a rider delivers, declines, comes online or lets an offer expire, a job looks for a waiting order for them.

## Trade-offs

| Decision                                                                                                           | Instead of                            | Why                                                                                         | Price                                                                     |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Locks and constraints in Postgres decide who gets an order ([ADR 3](docs/adr/0003-dispatch-safety-in-postgres.md)) | Locks in Redis; one single dispatcher | A lock in Redis can expire or be lost. A single dispatcher is a bottleneck                  | Accepts of the same order wait for each other                             |
| Positions only in Redis                                                                                            | PostGIS                               | A position is replaced after 5 s, so it does not need a write to disk                       | No history of positions                                                   |
| BullMQ on Redis                                                                                                    | Kafka; a queue in Postgres            | Delayed and repeating jobs are built in, and we need Redis anyway                           | Jobs can be lost with Redis, so sweepers search for missing work          |
| Jobs and messages are sent after the commit, sweepers repair what is missed                                        | An outbox table                       | Much simpler                                                                                | After a crash, an order can wait 10 to 60 s                               |
| SSE for tracking                                                                                                   | WebSocket                             | Tracking goes in one direction. SSE is normal HTTP and can continue after a lost connection | The browser's own `EventSource` cannot send our token                     |
| One open offer per rider                                                                                           | Several offers at once                | No order waits for a rider who will take another one                                        | A rider with room for 2 gets the second offer only after the first answer |
| Order status and idempotency in one transaction ([ADR 1](docs/adr/0001-order-state-in-postgres.md))                | Keys in Redis                         | Key and order cannot exist without each other                                               | One more row per order                                                    |
| A repeated webhook gets `409` ([ADR 2](docs/adr/0002-webhook-duplicates.md))                                       | `200`                                 | A replay is visibly rejected                                                                | Some real providers would expect a `200`                                  |
| Rules in code find the reason for a delay                                                                          | The AI model decides                  | Same facts, same result, and testable                                                       | New reasons need new code                                                 |
| AI model writes only the sentence, and our code checks it                                                          | Free answers                          | No invented status                                                                          | Some true sentences are thrown away and replaced by our own               |
| ETA from the straight line × 1.3                                                                                   | A routing service                     | No external request for each location                                                       | No traffic, no real roads                                                 |
| High rate limits are counted in memory, low ones in Redis                                                          | All in Redis                          | With Redis, only 87 % of the locations were answered within 50 ms; now 97 %                 | With several API processes, each allows the full limit                    |

## Failures

| What fails                                          | What happens                                                                                      |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| The server crashes in a transaction                 | Nothing was saved, and the client can repeat the request                                          |
| The server crashes after the commit, before the job | A sweeper finds the order within 10 s, or 60 s if it is READY for 2 minutes or longer             |
| The worker crashes during a job                     | Another one repeats the job. Each step checks the state again, so this is safe                    |
| Redis is down                                       | Accepts, orders and payments still work. Locations and new streams get `503`, and new offers wait |
| Postgres is down or busy                            | `503`, nothing was saved. Locations still work                                                    |
| Gemini is down, slow or at its limit                | Our own code writes the answer from the same facts                                                |
| A customer loses the connection                     | The stream continues after the last event that they received                                      |

## Scaling

- **API and worker** keep nothing important in memory, so more of both can be started.
- **Locations** never touch Postgres. A location is one round trip to Redis, and one more if the rider carries an order. Our estimate for 50,000 orders a day is about 1,000 locations per second at the peak. This is calculated; measured were about 20 per second in the [load test](docs/load-test-report.md).
- **Next step:** one Redis per city, because an order never goes to a rider in another city.

## Known limits

- One Postgres and one Redis, without a second copy. For a real service, both need replicas and backups.
- Two orders of one rider are not planned as one route: batching and surge pricing are not built.
- How exact the ETA is was not measured.
- Refunds and the payment provider are mocked.
- A token stays valid until it expires, at most 24 hours.
