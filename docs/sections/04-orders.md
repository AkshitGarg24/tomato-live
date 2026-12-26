# Section 4 — Orders & state machine

**Track:** B   **Risk:** high
**Master plan sections:** §9, §10.5–10.6, §11.3–11.5 (plus §4.3 permissions, §5.5 module rules, §11.2 for the order list of a restaurant, §12.4 for the lock order, §14.3 for the promised delivery time)
**Status:** done

## Goal

A customer can create an order, and a retry with the same `Idempotency-Key` never creates a second one. Every role can read its orders and make exactly the status changes that master plan §9.3 allows. Every change is in the order's timeline.

## Questions answered before starting

Part 1, all answered by the owner on 2026-12-25:

- Q: May `orders` change `riders` and `offers`, although §5.5 allowed only `restaurants`? → A: Yes, through `RidersService` and a small offers service that calls no other module. §5.5 is updated.
- Q: How much of the ETA is built now? → A: Only the stage `BEFORE_ASSIGNMENT`, as a pure function. `eta` is `null` once a rider is assigned, until Section 8.
- Q: When does the timeout for unpaid orders start to run? → A: The method is built and tested now, and scheduled in Section 7.
- Q: Which ADR? → A: "Order status and idempotency are enforced by Postgres". §19.5 is updated.

Part 2, answered by the owner on 2026-12-25:

- Q: Indexes for the order lists of restaurants, riders and admins? → A: Yes, three new indexes. §8.2 is updated.

Part 3, all answered by the owner on 2026-12-25; the master plan is updated:

- Q: How do the lines of an order keep their order? → A: New column `order_items.position`.
- Q: More fields in the Order JSON? → A: `dropoff.address`, `notes`, `cancel_reason`, `cancelled_by` (the role), and `status` in timeline entries of status changes.
- Q: Which time is saved for a status change? → A: `clock_timestamp()`, read once after the lock, for the order and its events.
- Q: `dispatch_status` after a cancellation? → A: `NOT_STARTED` without a rider, otherwise it stays `ASSIGNED`.
- Q: Menu item exists but is unavailable? → A: `422 UNKNOWN_MENU_ITEM`; `details.items` has the reason per item.
- Q: Somebody requests `PLACED`? → A: `409 INVALID_TRANSITION` for everyone who sees the order.

Part 4, all answered by the owner on 2026-12-26; the master plan is updated:

- Q: Limits of an order? → A: 1–50 lines, quantity 1–100, price or client `total` ₹0.01–₹100,000, subtotal at most ₹10,00,000, item name 100, address 300, notes 500, reason 200 characters. Outside → 400.
- Q: Error if a lock is not free within 5 s, or all repetitions fail? → A: `503 SERVICE_UNAVAILABLE`.
- Q: Empty or very long `Idempotency-Key`? → A: 400 if empty or over 255 characters.

## Part 1 — Scope

### Built in this section

| # | What | Plan § |
|---|---|---|
| 1 | `POST /api/orders`: canonical body and all accepted variations, prices from the database, delivery fee | 11.3, 10.6 |
| 2 | Optional `Idempotency-Key`: replay, `422` for another body, parallel requests | 9.5 |
| 3 | `GET /api/orders/:id` with the complete Order JSON and the visibility rules per role | 11.5, 10.5, 4.3 |
| 4 | `GET /api/orders` and `GET /api/restaurants/:id/orders`, with pages and a status filter | 11.3, 11.2 |
| 5 | `POST /api/orders/:id/status`: every transition of the table, same-state rule, cancellation rules | 9.3, 9.4, 11.4 |
| 6 | The transitions of the system: PLACED → ACCEPTED after a payment, and cancelling an unpaid order. They are methods, not endpoints | 9.2, 9.3 |
| 7 | Side effects in the same transaction: timeline event, rider load − 1, pending offer cancelled, `REFUND_PENDING` | 9.3, 9.4 |
| 8 | Transaction helper: lock order order → offer → rider, up to 3 retries after a deadlock or serialization error. Sections 5 and 7 use it too | 12.4, D32 |
| 9 | Promised delivery time, fixed when the order is created | 14.3, D24 |
| 10 | Race tests 6 (same key, 20 requests at once) and 8 (READY against CANCELLED) | 21 |
| 11 | More checks in `npm run smoke`; an ADR and walkthrough notes, because the section is high risk | 25.3, WORKFLOW §4 |

### Not built in this section

| What | Section | What Section 4 prepares |
|---|---|---|
| Webhook, payment rows | 5 | The method that moves a paid order to ACCEPTED inside the webhook's transaction |
| Starting dispatch after READY; running the matcher after DELIVERED or CANCELLED | 7 | Every status change returns what changed; the caller does the work after its commit (part 3) |
| Creating, accepting, declining and expiring offers; race test 9 (cancel against accept) | 7 | Cancelling a pending offer. Tests insert offers and assigned riders with SQL |
| Scheduled jobs: unpaid orders, old idempotency keys, refunds | 7 | The method that cancels one unpaid order |
| Live events (`chan:order:{id}`), `/track`, ETA after a rider is assigned | 8 | Timeline events with increasing ids |
| Calculation of `delay_reason` | 9 | The field exists and is `null` |
| `/api/admin/orders`, audit, stats | 10 | — |
| Rate limits, surge fee | 11 | — |

### What works on the live server after this section

Without the webhook of Section 5, no live order can leave PLACED except by cancellation. The live checks therefore cover create, replay, read, list, cancel and `409 PAYMENT_REQUIRED`. READY, PICKED_UP and DELIVERED are proven only by the integration tests until Section 5 and Section 7 are deployed.

An order that becomes READY before Section 7 exists is not lost: the stuck-order sweeper of Section 7 finds it.

## Part 2 — Files and modules

Paths starting with `src/` and `test/` are in `apps/api/`. No new npm package is needed.

### New: `src/modules/orders/`

| File | Responsibility |
|---|---|
| `orders.module.ts` | Imports `RestaurantsModule`, `RidersModule`, `OffersModule`. Exports `OrdersService` and `OrderStatusService` for Sections 5, 7, 8 and 9 |
| `orders.controller.ts` | `POST /api/orders`, `GET /api/orders`, `GET /api/orders/:id`, `POST /api/orders/:id/status` |
| `restaurant-orders.controller.ts` | `GET /api/restaurants/:id/orders`. Separate because its path belongs to another prefix |
| `new-order.dto.ts` | The request body of `POST /api/orders`: maps all accepted variations to the canonical shape, then validates |
| `orders.dto.ts` | Order JSON, body of the status change, query of the lists |
| `create-order.service.ts` | Creates an order in one transaction: idempotency key, restaurant and menu, price, rows, event, stored response |
| `orders.service.ts` | Reads one order or a list, and decides who may see it. Contains `lock()`, which locks an order row |
| `order-status.service.ts` | Every status change, for requests and for the system |
| `transitions.ts` | The transition table of §9.3 as data, and pure functions that read it. No database |
| `pricing.ts` | Subtotal, delivery fee, total, in paise. No database |
| `idempotency.ts` | `requestHash()` of the canonical body, and inserting, reading and completing a key |
| `idempotency-key.decorator.ts` | Reads and checks the `Idempotency-Key` header |
| `order-events.ts` | Writes one row of the timeline. The only place that inserts into `order_events` |
| `to-order-dto.ts` | Turns database rows into the Order JSON. The only place that does it |

Three services instead of one, because creating, reading and changing an order share almost no code. `transitions.ts` and `pricing.ts` have no database access, so every case can be a fast unit test.

### New: outside `orders`

| File | Responsibility |
|---|---|
| `src/database/transaction.ts` | `inTransaction()`: runs a transaction, and repeats it up to 3 times after a deadlock (`40P01`) or serialization error (`40001`) |
| `src/database/unavailable.ts` | Recognises the database errors that become `503`: lock timeout (`55P03`), no connection (pool full or Postgres unreachable), all repetitions used up. The only place that decides this |
| `src/modules/dispatch/offers.module.ts`, `offers.service.ts` | Two methods: cancel the pending offer of an order, and "does this rider have a pending offer for this order?". Section 7 adds the rest |
| `src/modules/tracking/eta.ts` | The first ETA stage as a pure function. In `tracking`, because that module owns the ETA (§5.5). It imports nothing from `orders`, so there is no circle |
| `src/common/validation/is-text.decorator.ts` | Optional free text (address, notes, reason): trimmed, limited length, no characters that Postgres refuses |
| `docs/adr/0001-order-state-in-postgres.md`, `docs/walkthrough.md` | First ADR and first walkthrough notes |

### Changed

| File | Change |
|---|---|
| `src/api.module.ts` | Loads `OrdersModule` |
| `src/common/filters/api-exception.filter.ts` | Answers these errors with `503 SERVICE_UNAVAILABLE`, for every endpoint |
| `src/modules/restaurants/restaurants.service.ts` | Reading a restaurant and selected menu items becomes available to `orders`. The ownership check of `addMenuItem` is shared with the order list |
| `src/modules/riders/riders.service.ts` | `release()`: `active_orders − 1` in the caller's transaction |
| `src/common/earth.ts` | `distanceKm()` between two positions, for the delivery fee and the ETA. The SQL version in `restaurants` stays, because it sorts inside Postgres |
| `src/database/schema/orders.ts`, new migration `0005_…` | Three indexes for the order lists, `order_items.position` |
| `src/database/connect-database.ts` | A lock is waited for at most 5 s (`lock_timeout` of the pool) |
| `test/unit/public-routes.spec.ts` | See below |
| `test/integration/setup/test-rows.ts` | Helpers for menu items and offers |
| `jest.integration.config.mjs` | Also runs `test/races/*.race-spec.ts` (folder from §7) |
| `scripts/smoke.mjs` and its test, `README.md` | Checks for orders; an order in "Try the API" |

### Who calls whom

```text
orders ──► restaurants
   │  ├──► riders                (load − 1)
   │  ├──► dispatch/offers       (cancel the pending offer; calls nobody)
   │  └──► tracking/eta.ts       (pure function)
   ▲
   └── payments (5), dispatch (7), tracking (8), support (9)
```

### Points to know

- **Reading and changing:** `orders` may join `users`, `riders` and `restaurants` in its own queries, for the customer's default position, the rider's name and vehicle, and `avg_prep_minutes`. It changes tables of other modules only through their services (§5.5).
- **`transitions.ts` is the only description of the state machine.** The guarded `UPDATE`, the role check and `details.allowed` in the error all read it, so they cannot disagree.
- **The lock helper of §12.4 has two parts:** `inTransaction()` (retry) and `OrdersService.lock()` (order row first). They are separate because the webhook of Section 5 inserts its event before it locks the order. Offers and riders are locked by their own `UPDATE`, always in the order offer → rider.
- **Status changes and `403`:** whether a role is refused depends on the requested status, so the controller cannot use `@Roles()`. The service answers `403`, and the endpoint documents it by hand. `public-routes.spec.ts` currently finds refused roles by sending requests without a body, which gives `400` here. The test gets a short, commented list of such routes.
- **The worker does not load `OrdersModule` yet.** Section 7 adds it there, with the controllers, which do nothing without an HTTP server.

## Part 3 — Interfaces and data flow

### Endpoints

| Endpoint | Roles | Success | Errors besides 400 and 401 |
|---|---|---|---|
| `POST /api/orders` | customer | `201` Order JSON | 403; 404 restaurant; 422 `IDEMPOTENCY_KEY_REUSED`, `UNKNOWN_MENU_ITEM`, `RESTAURANT_CLOSED` |
| `GET /api/orders?status=&limit=&cursor=` | all | `200` page | — |
| `GET /api/orders/:id` | all | `200` Order JSON | 404 |
| `POST /api/orders/:id/status` | depends on the requested status | `200` Order JSON | 403; 404; 409 `INVALID_TRANSITION`, `PAYMENT_REQUIRED`, `RIDER_NOT_ASSIGNED`, `CANCELLATION_NOT_ALLOWED` |
| `GET /api/restaurants/:id/orders?status=&limit=&cursor=` | restaurant (own), admin | `200` page | 403; 404 |

Every endpoint can also answer `503 SERVICE_UNAVAILABLE` (part 4). Both `POST` endpoints list it in `/docs`.

### Methods used by other sections

| Method | Contract |
|---|---|
| `inTransaction(database, work)` | Runs `work(tx)`. After a deadlock or serialization error it runs again from the start, so `work` must not do anything outside Postgres. A lock timeout is not repeated |
| `OrdersService.lock(tx, id)` | Locks the order row, then reads `clock_timestamp()` in a second query. Returns the order and this time, or nothing if the order does not exist |
| `OrdersService.getVisible(user, id)` | The Order JSON, or `404`. For Sections 8 and 9 |
| `OrderStatusService.acceptPaid(tx, locked)` | For the webhook. Needs the result of `lock()`, with an order that is PLACED and unpaid; throws if the `UPDATE` changes no row. Sets paid and ACCEPTED, writes `PAYMENT_SUCCEEDED` and `STATUS_CHANGED`. Returns the change. Section 5 handles all other cases of §15.4 |
| `OrderStatusService.cancelUnpaid(id)` | For the sweeper. Cancels only if the order is still PLACED, unpaid and older than `UNPAID_ORDER_TIMEOUT_MINUTES`. Returns the change, or nothing |
| `OffersService.cancelPending(tx, orderId, now)` | PENDING offer → CANCELLED, if there is one, also if its time has already passed. Sets `responded_at` to the time of the change |
| `OffersService.hasOpenOffer(databaseOrTx, orderId, riderId)` | True for a PENDING offer whose `expires_at` has not passed (`clock_timestamp()`) |
| `RidersService.release(tx, riderId)` | `active_orders − 1` |

**Rule:** inside a transaction, every query uses `tx`, also in called services. A query on the pool would need a second connection. With 10 parallel requests, all could hold one connection and wait for another.

**After the commit:** a *change* is the updated order, `from`, `to`, the ids of its events, and the released rider, if any. Three callers get one: the status endpoint, the webhook (Section 5) and the sweeper (Section 7). Each of them must do the work after the commit when its own `inTransaction()` has returned, never inside. Section 7 adds the method for this work, because there is nothing to do before.

### Creating an order

```text
1. Token (401), role (403).
2. Map the raw body to the canonical shape, then check it with the normal ValidationPipe (400).
3. Read the customer. Gone → 401, as in /api/auth/me.
4. inTransaction:
   a. With a key: INSERT key + request_hash ON CONFLICT DO NOTHING RETURNING.
      No row returned → read the existing row:
        same hash  → return the stored response, header Idempotent-Replayed: true
        other hash → 422 IDEMPOTENCY_KEY_REUSED
        no row     → the cleanup has just deleted it: repeat the INSERT once
   b. Restaurant: missing → 404, closed → 422 RESTAURANT_CLOSED.
   c. Menu items: one query for all ids. Not on this menu, or unavailable → 422 UNKNOWN_MENU_ITEM.
   d. Drop-off: from the body, else the customer's default, else 400.
   e. Price. Read clock_timestamp() once, for created_at, updated_at, the event and the promised time.
   f. INSERT order, order_items, event ORDER_PLACED.
   g. Build the Order JSON. With a key: store status 201, body and order_id in the key row.
5. COMMIT → 201.
```

- **Parallel requests with the same key:** the `INSERT` of the second request waits until the first transaction ends. If the first commits, the second finds the stored response. If it rolls back, the second inserts the key and creates the order.
- **`request_hash`** is the SHA-256 of the body after these steps: map the variations, remove unknown and ignored fields (such as a `price` next to a `menu_item_id`), fill in quantity 1, write ids in lowercase, trim texts and turn blank ones into `null`, sort the keys. Two bodies that mean the same order are therefore the same request. A customer's default address is not part of it.
- **Error fields** use the canonical names: a wrong top-level `lat` is reported as `delivery.lat`.

### Price and promised time

- `delivery_fee_paise = 2000 + 800 × ceil(km)`, `km` = straight line from restaurant to drop-off. With "total only" (D17), the fee is 0.
- All sums are whole paise.
- `promised_delivery_at = created_at + first ETA + 5 min`. Both use the time read in step 4e.
- First ETA = remaining preparation time + search allowance 2 min + pickup leg 5 min + (km × 1.3 ÷ 20 km/h). Example: 15 min preparation and 1 km → about 26 min, promised after about 31 min.
- **Function:** `firstStageEta({ status, acceptedAt, avgPrepMinutes, distanceKm, now })` → `{ eta_at, eta_seconds, stage }`. `now` is the time of the database.

| Status | Remaining preparation time |
|---|---|
| PLACED | All of `avg_prep_minutes`. The ETA therefore moves with the clock until the order is paid |
| ACCEPTED | `avg_prep_minutes` minus the time since `accepted_at`, at least 0 |
| READY | 0 |

- The constants are in `eta.ts` with comments. Section 8 may adjust them; stored promises do not change.

### Order JSON: rules that §10.5 leaves open

| Field | Rule |
|---|---|
| `eta` | `{ eta_at, eta_seconds, stage }` without a rider; `null` with a rider (until Section 8) and after DELIVERED or CANCELLED |
| `is_late` | DELIVERED: `delivered_at` after the promise. CANCELLED: `false`. Otherwise: the ETA, or the current time if there is no ETA, is after the promise. Compared with the time of the database. An unpaid order is therefore late after about 5 minutes. This is intended: §16.4 then gives the reason `PAYMENT_PENDING` |
| `rider` | `{ id, name, vehicle }`, as in the `assignment` event (§14.2); `null` before a rider accepts |
| `timeline` | All events, oldest first (by event id): `type`, `at`, and `status` for `STATUS_CHANGED` |
| `items` | In the order of the request (`position`) |
| Lists | `{ data, next_cursor }` with the same Order JSON per order. Items and events of a page are read with one query each, not one per order |

**One consistent state:** after creating or changing an order, the Order JSON is built inside the transaction, while the order is locked. `GET` requests read order, items and events in one read-only `REPEATABLE READ` transaction, in which all queries see the same moment.

### Who sees an order

| Role | `GET /:id` | `GET /api/orders` |
|---|---|---|
| customer | own | own |
| restaurant | its restaurant's | its restaurant's |
| rider | assigned to them, or an open offer for it | assigned to them |
| admin | all | all |

Everything else is `404`, with the same message as for a missing order. Lists are sorted by `created_at`, then `id`, newest first. The cursor works as in `GET /api/restaurants`, but it is searched only among the orders this caller may see. The id of a foreign order therefore behaves like an unknown one: empty page.

### Changing the status

```text
1. Token (401), body (400).
2. Role may never request this status → 403.
     ACCEPTED, READY: restaurant, admin       PICKED_UP, DELIVERED: rider, admin
     CANCELLED: customer, restaurant, admin   PLACED: no 403, see 3b
3. inTransaction:
   a. lock(): the order and the time. Missing or not visible to the caller → 404.
   b. PLACED requested → 409 INVALID_TRANSITION. Status is already the requested one → 200, unchanged, no event (D11).
   c. ACCEPTED requested while PLACED → 409 PAYMENT_REQUIRED.
   d. Transition not in the table → 409 INVALID_TRANSITION { from, to, allowed }.
   e. CANCELLED, but too late for this role → 409 CANCELLATION_NOT_ALLOWED.
   f. PICKED_UP without a rider → 409 RIDER_NOT_ASSIGNED.
   g. UPDATE orders … WHERE id AND status = <from>.
   h. Side effects, always in this order: offer, then rider.
   i. Event STATUS_CHANGED { from, to, reason? } with the actor.
   j. Build the Order JSON.
4. COMMIT. Sections 7 and 8 add queue and live events here. → 200
```

| New status | Also written |
|---|---|
| READY | `ready_at`, `dispatch_status = SEARCHING` |
| PICKED_UP | `picked_up_at` |
| DELIVERED | `delivered_at`; rider released |
| CANCELLED | `cancelled_at`, `cancel_reason`, `cancelled_by`; pending offer cancelled; rider released if assigned; `REFUND_PENDING` if paid; `dispatch_status = NOT_STARTED` if no rider was assigned |

Every change also sets `updated_at`. All times of one change, including its events, are the time read in step 3a.

- **`allowed`** depends only on the current status and the role. For a READY order, an admin's list contains PICKED_UP, also without a rider. For PLACED this is `["CANCELLED"]`, as in the example of §10.2, because only the payment leads to ACCEPTED.
- **`details`** of `PAYMENT_REQUIRED`, `RIDER_NOT_ASSIGNED` and `CANCELLATION_NOT_ALLOWED` are `{ from, to }`.
- **A rider without the order** gets `404`. A rider who only has an open offer sees the order, so PICKED_UP gives `409 RIDER_NOT_ASSIGNED`.
- **`reason`** is used only for CANCELLED. Defaults: `CANCELLED_BY_CUSTOMER`, `CANCELLED_BY_RESTAURANT`, `CANCELLED_BY_ADMIN`; the timeout uses `PAYMENT_TIMEOUT`.

## Part 4 — Edge cases and failure modes

### Request body of `POST /api/orders`

| Client sends | Result |
|---|---|
| `items` and also `total` or `amount` | `items` win. The total is ignored and not checked |
| `items: []` | Counts as "no items": with a `total` it is one line "Order total", otherwise 400 |
| `total` and `amount` | `total` wins |
| An item with `menu_item_id` and also `name` or `price` | The menu item wins; the client's price is ignored |
| No item has a `menu_item_id`, at least one has no price, and there is a `total` or `amount` | One line "Order total" at that amount (D17, extended). The items are ignored |
| An item with only `name` or only `price`, in all other cases | 400 |
| `quantity` and `qty` | `quantity` wins |
| The same menu item in two lines | Both lines are kept |
| `null` or `{}` as `items`, `total`, `amount` or a location | Counts as absent; the next variation is used |
| Several locations | First one with coordinates: `delivery`, `dropoff`, `delivery_location`, `delivery_lat` + `delivery_lng`, `lat` + `lng` |
| An address without coordinates, as an object or as text (`"dropoff": "12 Main St"`) | The address is kept. The position is the next location with coordinates, else the customer's default |
| Only one of `lat` and `lng` | 400, not the default address: the client meant another place |
| Numbers as text (`"2"`), `null` in a required field, an array as body | 400, as in the other endpoints |
| Blank `address`, `notes` or `reason` | Stored as empty (`null`); a blank reason gets the default |
| Text with a zero character or half of a Unicode pair | 400. Postgres would refuse it, for example the reason in the `jsonb` event, and the request would fail with a 500 |

### Idempotency

| Situation | Result |
|---|---|
| First request fails (400, 404, 422, 500) | Nothing is stored. The same key can be used again |
| First request still runs | The second one waits, at most 5 s |
| The connection breaks during `COMMIT` | The client sees an error but the order may exist. A retry with the key returns it. Without a key, a retry can create a second order; this is the reason for the key |
| Same key, other user | Independent |
| Same key after a price change or after the order was cancelled | The stored response of the first request, unchanged. `GET` shows the current state |
| Key older than 24 h | Still replayed until the cleanup of Section 7 deletes it |

### Two changes at the same time

The order lock lets them run one after the other. The second one sees the result of the first.

| Pair | Result |
|---|---|
| The same status twice | Both 200, one event, one side effect |
| DELIVERED and cancelled by an admin | The first wins, the second gets `409 INVALID_TRANSITION`. The rider is released once |
| READY and cancelled by the customer | READY first: the cancellation gets `409 CANCELLATION_NOT_ALLOWED`. Cancelled first: READY gets `409 INVALID_TRANSITION` |
| READY and cancelled by an admin | The order always ends as CANCELLED. If READY was first, both get 200, because an admin may cancel a READY order (see M5) |
| Payment and timeout of an unpaid order | Payment first: the timeout does nothing. Timeout first: the payment finds a cancelled order (Section 5: refund) |
| Cancelled while an offer is pending | The offer is cancelled in the same transaction. A later accept gets a 409 (Section 7) |
| A menu price changes while an order is created | The order uses the price it read. Menu rows are not locked |

### Failures

| Failure | Result |
|---|---|
| Deadlock or serialization error | The transaction is repeated, up to 3 times. After that, 503 |
| A lock is not free within 5 s | 503. The limit is a setting of the connection pool, below the existing limit of 8 s per query, so it needs no extra query |
| No free connection within 5 s, or Postgres is unreachable | 503. Nothing was started |
| Any other database error, such as a connection lost during a query | Rollback, `500 INTERNAL_ERROR`. No half-finished order, event or key |
| `active_orders` is already 0 at DELIVERED | The CHECK in Postgres refuses it: rollback and 500. This can only come from a bug, and hiding it would hide a wrong rider load |
| Crash after the commit, before the queue or live event | The change is saved. Sweepers and the snapshot recover it (§5.4) |
| The customer of a valid token no longer exists | 401, before the transaction |
| Redis is down | No effect: Section 4 does not use Redis |

### Lists

New orders during paging do not move later pages, because the cursor is a position and not a page number. An order that changes its status during paging with a `status` filter can be missed or appear twice in the result; this is accepted.

## Part 5 — Test cases

Integration and race tests use the real app with a real Postgres (Testcontainers). States that later sections create, such as an assigned rider or a pending offer, are inserted with SQL. `acceptPaid` and `cancelUnpaid` are called directly.

### Unit tests (no Docker)

| File | Cases |
|---|---|
| `transitions.spec.ts` | All 144 combinations of current status, requested status and role, compared with a table written by hand in the test, not with the table of the code. The content of `allowed` for each status and role |
| `pricing.spec.ts` | Sum of several lines; fee at 0 km, just below, at and just above 1 km; total only → fee 0; prices such as 19.99 × 3 without rounding errors; subtotal at and above the limit |
| `new-order.spec.ts` | Every variation of §11.3 and every row of the body table in part 4; every limit at its edge; error fields have the canonical names |
| `idempotency.spec.ts` | Same hash for another key order, `qty` instead of `quantity`, unknown fields, an id in capital letters. The same for every other step listed in part 3. Other hash for another quantity, address or item order |
| `eta.spec.ts` | Example of part 3; PLACED moves with the clock; ACCEPTED counts down and stops at 0; READY has no preparation time; never below 1 minute |
| `earth.spec.ts` | Known distances; across the 180th meridian; same point → 0 |
| `public-routes.spec.ts` | Existing test, with the new routes and the list of routes whose 403 depends on the body |

### Integration tests

**`transaction.int-spec.ts`**
- Two transactions that lock two rows in opposite order both succeed, and one of them ran twice.
- `work` that always fails with a deadlock runs 4 times (once and 3 repetitions), then 503.
- Another error is not repeated, and nothing is saved.
- A lock held by another connection → 503 after about 5 s, without a repetition.
- All connections in use → 503, also for a `GET`.

**`create-order.int-spec.ts`**
- Canonical body → 201 with exactly the fields of §10.5; the rows in `orders`, `order_items` and `order_events` match it.
- The price comes from the menu, also if the client sends another one. Lines keep their order.
- Total only → `total` equals what was sent.
- No location → default address; a customer without one → 400.
- `promised_delivery_at` is the first ETA + 5 min after `created_at`.
- 404 unknown restaurant; 422 closed; 422 item of another restaurant and unavailable item, with the reason per item.
- 401 without a token and for a deleted customer; 403 for restaurant, rider, admin.
- After each error: no order, no event, no key.

**`idempotency.int-spec.ts`**
- Same key twice → same body byte for byte, `Idempotent-Replayed: true` only on the second, one order.
- Still the first response after a price change and after a cancellation.
- Other body → 422. Same key of another customer → own order. No key twice → two orders.
- Failed request, then a corrected one with the same key → 201.
- Empty key and 256 characters → 400; 255 characters work.
- The second request waits while the first transaction is open. The first commits → replay. The first rolls back → the second creates the order.
- A key deleted between the `INSERT` and the `SELECT` → the order is created.

**`read-orders.int-spec.ts`**
- Each role: own order → 200; foreign and missing order → the same 404.
- Rider: open offer → 200; offer expired by time but still PENDING → 404; declined offer → 404; assigned → 200.
- `is_late` for an order that is new, unpaid for 6 min, paid late, delivered and cancelled; `eta` is `null` with a rider.
- Lists: only visible orders per role, newest first, every order once across pages also with equal `created_at`, status filter, unknown cursor and foreign order as cursor → the same empty page, wrong filter → 400.
- Restaurant list: own → 200, foreign → 404, admin → 200, customer and rider → 403.
- The three new indexes are used (same method as the existing index test).

**`order-status.int-spec.ts`**
- The complete path READY → PICKED_UP → DELIVERED: times, `dispatch_status`, events with the right actor, rider load 1 → 0.
- Every error code of the endpoint, and for each: order, events, offer and rider load are unchanged.
- Same status again → 200, no new event, rider released once.
- `ACCEPTED`: 409 while unpaid, 200 without change after `acceptPaid`.
- `PLACED` → 409 also for a PLACED order.
- Cancelling: each role before and after its limit; pending offer → CANCELLED; assigned rider released and the accepted offer kept; paid → `REFUND_PENDING`, unpaid → stays `PENDING`; default and own reason.
- 20 riders with an open offer request PICKED_UP at once → 20 times 409, no 503. This proves that no query inside a transaction needs a second connection.
- `{ "to": "ready" }` works; unknown status → 400; a reason with broken Unicode → 400, not 500.
- A request that waited for the lock saves a later time than the change before it.
- Rider load already 0 at DELIVERED → 500, and the order is still PICKED_UP.
- `cancelUnpaid`: 16 min old → cancelled as `system` with `PAYMENT_TIMEOUT`; 14 min, paid, or already cancelled → nothing.

### Race tests (`test/races/orders.race-spec.ts`)

Each runs 50 times in one test run, because the result depends on timing.

| # | Race | Expected every time |
|---|---|---|
| R1 (§21 no. 6) | 20 identical requests with one key | One order, 20 identical 201 responses, 19 of them marked as replayed |
| R2 | 10 requests with one key, half of them with another body | One order; each response is a 201 with this order or a 422 |
| R3 (§21 no. 8) | READY against cancelled by the customer | Exactly one 200 and one 409; one status event; the order has the winner's status |
| R4 (§21 no. 8, see M5) | READY against cancelled by an admin | Always CANCELLED at the end. READY gets 200 or 409, the cancellation gets 200 |
| R5 | DELIVERED 10 times at once | 10 times 200, one event, rider load exactly − 1 |
| R6 | DELIVERED against cancelled by an admin | One 200 and one 409; rider load exactly − 1 |
| R7 | `acceptPaid` against `cancelUnpaid` | ACCEPTED and paid, or CANCELLED and unpaid; never a mix |

No race may produce a 5xx, and every 200 of a status change contains the requested status.

For R7 the test locks the order and checks its status before `acceptPaid`, as the webhook of Section 5 will do.

### Live checks (`npm run smoke`)

With the test actors that the script already creates: create an order, repeat it with the same key (same id), read it, request ACCEPTED as the restaurant (`409 PAYMENT_REQUIRED`), cancel it as the customer. Each run leaves one cancelled order.

### Left to later sections

- Race test 9 (cancel against accept), Section 7.
- Contract tests of the judges' complete flow, from Section 5, because an order cannot be paid before.
- Goal: at least 85 % coverage of `src/modules/orders/` (§21), measured when the section is closed.

There are no open questions in part 5.

## Part 6 — Comparison with the brief and the master plan

**`docs/BRIEF.md`: no mismatch.** Paths, the `Idempotency-Key` header, `id`, `status` and `total` in the Order JSON, the transitions of M2 and "only accept the order after payment succeeds" (M6) are as required.

**Master plan: seven mismatches.** None changes a decision of §26. The owner accepted all recommendations on 2026-12-26, and the master plan is updated.

| # | Where | Mismatch | Recommendation |
|---|---|---|---|
| M1 | §9.5 step 2 | It says that `SELECT … FOR UPDATE` waits for a parallel request. In Postgres, the `INSERT … ON CONFLICT DO NOTHING` before it already waits | Correct the plan: the `INSERT` waits, at most 5 s; then a plain `SELECT` reads the stored response |
| M2 | §9.3 rule 2 | It re-reads the order when the `UPDATE` changes no row. The design locks the order first, as §12.4 requires, so the status cannot change in between. Results for the client are the same | Update the plan: lock, check, then the guarded `UPDATE` as a second protection |
| M3 | §14.3 | Remaining preparation time counts only from ACCEPTED, so a READY order could still have some. Its food is finished | Update the plan: 0 once the order is READY |
| M4 | §27 | The risk "Token in the SSE query string" is outdated since D34 | Remove the row |
| M5 | §21, race test 8 | "READY (restaurant) vs CANCELLED (admin): exactly one wins" contradicts §9.3, where an admin may also cancel a READY order. Both can succeed, one after the other | Update the plan: exactly one wins against the customer; against an admin, the order always ends as CANCELLED |
| M6 | §5.5 | `orders` also uses the ETA function in the `tracking` folder, and `tracking` calls `orders`. There is no circle, because `eta.ts` imports nothing from `orders` | Add it to the row of `orders` |
| M7 | §12.4 | "All of them go through one repository helper that takes the locks in this order." The design has two parts: `inTransaction()` repeats, `OrdersService.lock()` locks the order; offers and riders are locked by their own `UPDATE`. The order of the locks is the same | Update the wording |

## Tasks

| ID | Task | Plan § | Files | Test | Risk |
|---|---|---|---|---|---|
| 4.1 | Migration (three indexes, `order_items.position`), lock limit of the pool, `inTransaction()`, 503 for missing connections and locks | 8.2, 10.4, 12.4 | `src/database/*`, `src/common/filters/*` | `transaction.int-spec.ts`; existing schema tests | medium |
| 4.2 | Price, distance and first ETA stage as pure functions | 11.3, 14.3, 10.6 | `src/modules/orders/pricing.ts`, `src/common/earth.ts`, `src/modules/tracking/eta.ts` | `pricing.spec.ts`, `earth.spec.ts`, `eta.spec.ts` | low |
| 4.3 | Request body: variations, limits, free text | 11.3 | `src/modules/orders/new-order.dto.ts`, `src/common/validation/*` | `new-order.spec.ts` | medium |
| 4.4 | `POST /api/orders` without the key: rows, event, Order JSON | 11.3, 10.5 | `src/modules/orders/*`, `src/modules/restaurants/*`, `src/api.module.ts`, `test/integration/setup/test-rows.ts` | `create-order.int-spec.ts`, `public-routes.spec.ts` | medium |
| 4.5 | `GET /api/orders/:id`, both lists, visibility per role | 11.5, 11.2, 4.3 | `src/modules/orders/*`, `src/modules/dispatch/offers.*`, `test/integration/setup/test-rows.ts` | `read-orders.int-spec.ts` | medium |
| 4.6 | `Idempotency-Key` | 9.5 | `src/modules/orders/{idempotency,create-order.service}.ts`, `jest.integration.config.mjs`, `test/races/*` | `idempotency.spec.ts`, `idempotency.int-spec.ts`, races R1, R2 | high |
| 4.7 | Transition table | 9.3 | `src/modules/orders/transitions.ts` | `transitions.spec.ts` | medium |
| 4.8 | `POST /api/orders/:id/status` with all side effects | 9.3, 9.4, 11.4 | `src/modules/orders/*`, `src/modules/dispatch/offers.service.ts`, `src/modules/riders/riders.service.ts` | `order-status.int-spec.ts`, `public-routes.spec.ts`, races R3 to R6 | high |
| 4.9 | Transitions of the system: `acceptPaid`, `cancelUnpaid` | 9.2, 9.3 | `src/modules/orders/order-status.service.ts` | `order-status.int-spec.ts`, race R7 | medium |
| 4.10 | Smoke check, README, live checks; ADR and walkthrough notes, written when the section is closed | 19.5, 25.3 | `scripts/smoke.mjs` and its test, `README.md`, `docs/deployment.md`, `docs/adr/0001-order-state-in-postgres.md`, `docs/walkthrough.md` | `smoke.test.mjs`, live run | low |

## Batches

- [x] **B1** — 4.1, 4.2, 4.3: the parts that every order needs and that work without an endpoint.
- [x] **B2** — 4.4, 4.5: create and read. Both return the same Order JSON.
- [x] **B3** — 4.6: idempotency. Separate because it is high risk.
- [x] **B4** — 4.7, 4.8: status changes. The endpoint is the only user of the table.
- [x] **B5** — 4.9: transitions of the system. Separate because Sections 5 and 7 build on them, and they have their own race.
- [x] **B6** — 4.10: delivery. Separate because it can fail for reasons outside the code.

**Do not push B2 to `main` before B3 is finished.** A push deploys, and the live server would ignore the `Idempotency-Key` without a warning. All other batches can be pushed when they are closed.

## Definition of done

- [x] All batch tests green, full suite green; race tests pass 50 times each
- [x] Coverage of `src/modules/orders/` at least 85 %
- [x] Code review report saved in `docs/reviews/section-04/` and resolved for every batch
- [x] Deployed; live check passed
- [x] Drift check run and resolved
- [x] PROGRESS.md updated
- [x] Owner given explanation + judge questions
- [x] ADR `docs/adr/0001-order-state-in-postgres.md` and walkthrough notes written

## Notes and review findings

(One line per completed task and per review finding accepted / rejected, with date.)

**Design review (2026-12-26)** — reports: `docs/reviews/section-04/design-comprehension.md` (C) and `design-critic.md` (K). All decided by the owner. No finding contradicts the brief.

- C1, K1 (`hasOpenOffer` needs a second connection): accepted, gets `tx`, test added.
- C2 (who reads data of other modules): accepted, joins for reading are allowed (§5.5).
- C3, K8 (ETA and `is_late` of an unpaid order): inputs and result per status accepted. `is_late: false` while PLACED **rejected**, because the reason `PAYMENT_PENDING` (§16.4) needs late unpaid orders. Documented and tested.
- C4, K6 (location without coordinates, `null`, `{}`): accepted.
- C5 (who turns a lock timeout into 503): accepted, one place, not repeated.
- C6, K4 (`acceptPaid`, work after the commit): accepted. An empty `afterCommit` method now **rejected**; Section 7 adds it with its first use.
- C7 (`allowed`, details of three errors): accepted.
- C8 (clock when creating an order): accepted.
- C9 (steps before hashing): accepted.
- C10 (`cancelPending`): accepted.
- C11 (work without a task): accepted, added to 4.4, 4.5, 4.6 and 4.10.
- K2 (items without prices and a `total`): accepted, extends D17.
- K3 (no free connection): 503 accepted. A lock limit shorter than 5 s **rejected**.
- K5 (when the response is built): accepted, inside the transaction; one snapshot for reads.
- K7 (key deleted by the cleanup): accepted.
- K9 (cursor of a foreign order): accepted.

**B1 (2026-12-26)**
- ✅ 4.1 Migration `0005_order_lists` (three indexes, `order_items.position`), lock limit of 5 s, `inTransaction()`, 503 for a missing connection or lock. Tests: `transaction.int-spec.ts`, `database-unavailable.spec.ts`, `schema-orders.int-spec.ts`.
- ✅ 4.2 `priceOrder()`, `priceOfTotal()`, `distanceKm()`, `firstStageEta()`. Tests: `pricing.spec.ts`, `earth.spec.ts`, `eta.spec.ts`.
- ✅ 4.3 `parseNewOrder()`, `IsText()`. Tests: `new-order.spec.ts`; the name rule also in `auth.int-spec.ts`.
- Decisions (owner, 2026-12-26): broken Unicode in names is refused by every endpoint; a location of a wrong type gets 400; of several addresses the first one counts; `inTransaction()` takes and returns the connection itself, and `admin` and `eval` use it too.
- Reason for the last one: when `BEGIN` fails, Drizzle never gives the connection back, and after ten such failures the pool is empty until a restart. Also, Node exits when Postgres closes a connection during a transaction, because `pg-pool` does not listen to connections in use. Both are tested, and the tests fail with Drizzle's own `transaction()`.
- Deviation: the index tests are here and not in `read-orders.int-spec.ts` (B2).
- Deviation: no code for "ETA never below 1 minute", because this stage always has at least 7 minutes. Section 8 adds the rule.
- Deviation: the test of the 8 s query limit in `providers.int-spec.ts` uses a slow query, because the lock limit would stop a blocked one first.
- Review finding 1 (unreachable other services reported as a busy database): accepted, only errors of our own queries and connection become 503; test added.
- Review finding 2 (two lines with the same position): accepted, UNIQUE `(order_id, position)` and `CHECK (position > 0)`; tests added. The unique index replaces `order_items_order`.
- For B2: the controller takes the raw body and calls `parseNewOrder()`. An order has either `items` or `total`; use `priceOfTotal()` for a total. `eta_at` is a `Date`: add the 5 minutes of the promise, and write ISO text. Positions start at 1. The lists also sort by `id`, so their query plan contains an "Incremental Sort"; that is fine.
- For Sections 5 and 7: always use `inTransaction()`, never `database.transaction()`.

**B2 (2026-12-26)**
- ✅ 4.4 `POST /api/orders` without the key: order, lines and first event in one transaction; the Order JSON is built only in `to-order-dto.ts`. Tests: `create-order.int-spec.ts`, `to-order-dto.spec.ts`, `public-routes.spec.ts` (unchanged).
- ✅ 4.5 `GET /api/orders/:id`, `GET /api/orders`, `GET /api/restaurants/:id/orders`, `OffersService.hasOpenOffer()`. Tests: `read-orders.int-spec.ts`, `transaction.int-spec.ts` (snapshot).
- Decisions (owner, 2026-12-26): `details.items` is `[{ menu_item_id, reason }]`, each item once; the `status` filter takes one status in upper or lower case.
- Deviation: `inTransaction()` has an optional third parameter. `ONE_SNAPSHOT` gives the read-only `REPEATABLE READ` transaction of part 3.
- Deviation: new file `src/database/database-time.ts`, which reads `clock_timestamp()`.
- Deviation: most `is_late` cases are unit tests in `to-order-dto.spec.ts`, because they need exact times.
- Deviation: `withOneConnection()` replaces the planned test with 20 riders at once. That test also passed with the mistake it should find; the new one occupies 9 of the 10 connections and fails every time.
- Review finding 1 (no test proves that creating an order is atomic): accepted, test "saves nothing when the last write fails" added. It fails without the transaction.
- For B3: the key goes into the transaction of `CreateOrderService.create()`, before `insert()`. Document the header in `/docs`.
- For B4: `lock()` uses `databaseTime(tx)`; build the response with `OrdersService.read(tx, id, now)`. Status events need `payload.to`, which the timeline shows. Use `withOneConnection()` instead of the 20 riders with PICKED_UP. Import `RidersModule`, and add the list of routes whose 403 depends on the body to `public-routes.spec.ts`.

**B3 (2026-12-26)**
- ✅ 4.6 `Idempotency-Key`: `requestHash()`, `claimKey()`, `saveResponse()`, all in the transaction of the order. Tests: `idempotency.spec.ts`, `idempotency.int-spec.ts`, races R1 and R2 in `test/races/orders.race-spec.ts` (50 rounds each).
- Decisions (owner, 2026-12-26): CORS exposes `Idempotent-Replayed`; several key headers count as one joined key; a key that disappears twice in one request gives a 500; the 400 names the field `Idempotency-Key`.
- Checked by breaking the code: with "`SELECT`, then `INSERT` at the end", R1, R2 and two integration tests fail (R1: 10 orders for one key). Without the second `INSERT`, the cleanup test fails.
- Deviation: new file `idempotency-key.decorator.ts`; `orders.controller.ts`, `bootstrap.ts` and `test-rows.ts` changed too.
- Deviation: R2 also checks that all 5 requests with the winning body get 201 and the other 5 get 422.
- Review finding 1 (a stored key without a response would create a second order): accepted, now an error; test added.
- B2 was pushed to `main` on 2026-12-26 at 10:17, before B3 was finished. Until B3 is pushed, a live server with B2 ignores the key.
- For B4: `waitForLocks(database, count)` in `test-rows.ts` waits until queries are blocked. New race tests go into `test/races/orders.race-spec.ts`; Jest already runs this folder.
- For Section 7: the cleanup deletes keys by `created_at`; its age alone does not end a key.

**B4 (2026-12-26)**
- ✅ 4.7 Transition table as data in `transitions.ts`: `mayRequest()`, `allowedFrom()`, `checkTransition()`. Tests: `transitions.spec.ts` (all 144 combinations against a table written by hand).
- ✅ 4.8 `POST /api/orders/:id/status` with all side effects in one transaction: `OrderStatusService.change()`, `OrdersService.lock()`, `OffersService.cancelPending()`, `RidersService.release()`. Tests: `order-status.int-spec.ts`, `public-routes.spec.ts`, races R3 to R6 (50 rounds each).
- Decisions (owner, 2026-12-26): if a body has `status` and `to`, `status` wins; the *change* that part 3 returns to its callers is added in B5, its first user.
- Deviation: `OrdersService.lockVisible()` next to `lock()`. It checks after the lock who may see the order, because the order can get another rider while the request waits. Test added.
- Deviation: `public-routes.spec.ts` sends a body to the route whose 403 depends on it, so that the 403 is really tested.
- Deviation: "ACCEPTED again → 200" uses an order inserted as ACCEPTED. B5 repeats it with `acceptPaid`.
- Deviation: new file `test/support/callers.ts`, shared by the tests of reading and changing orders.
- Checked by breaking the code: tests fail without the row lock (with and without `WHERE status`), with the visibility checked before the lock, and with the time read before the lock.
- Code review: no findings.
- For B5: `acceptPaid` and `cancelUnpaid` use the private `apply()` of `OrderStatusService`. It must then accept the actor `system` (no id, reason `PAYMENT_TIMEOUT`) and return the *change*; `addOrderEvent()` must return the id of the event. `TRANSITIONS` already contains `system`, but `checkTransition()` takes only roles. `acceptPaid` also sets `payment_status` and writes `PAYMENT_SUCCEEDED`. Repeat "ACCEPTED again → 200" with `acceptPaid`.
- For Section 7: an order with a rider must never have a PENDING offer, because a rider with an open offer sees the order and could then request PICKED_UP. The accept transaction must keep this rule.

**B5 (2026-12-26)**
- ✅ 4.9 `OrderStatusService.acceptPaid()` and `cancelUnpaid()`. Both return a `StatusChange`: updated order, `from`, `to`, event ids, released rider. Tests: `order-status.int-spec.ts`, `transitions.spec.ts` (system), race R7 (50 rounds).
- Decisions (owner, 2026-12-26): `change()` does not return the `StatusChange` yet, Section 7 adds it; `PAYMENT_SUCCEEDED` has an empty payload, because the `payments` row has the details.
- Deviation: `order-status.int-spec.ts` runs with a limit of 10 minutes and tests 11 and 9 minutes instead of 16 and 14. This also proves that the setting is used. R7 uses the default of 15.
- Deviation: `transitions.ts`, `order-events.ts` and `test-rows.ts` changed too.
- Checked by breaking the code: tests fail without the lock in `cancelUnpaid`, with the order checked before the lock, and without the check in `acceptPaid`. In R7, both sides win some rounds.
- Code review: no findings.
- For Section 5: `acceptPaid` throws for an order that is not PLACED and unpaid, so handle the other cases of §15.4 first. Use the returned change only after the commit.
- For Section 7: find the candidates and schedule `cancelUnpaid`. One order that fails, for example because its lock is not free within 5 s, must not stop the others. Pass the `StatusChange` out of the transaction in `change()`.

**B6 (2026-12-26)**
- ✅ 4.10 Smoke check for orders, "Try the API" with an order in the README, deployment guide, ADR 0001, walkthrough notes. Tests: `smoke.test.mjs`; each part of the order flow is broken once, and the check must name it.
- Decisions (owner, 2026-12-26): the ADR and walkthrough notes are written in this batch instead of after the drift check, so that both reviewers read them; §25.3 of the master plan names the order flow.
- Addition: the smoke check also reads the menu and checks the subtotal.
- Live: smoke check 7 of 7 on the version with B4 and B5. The README commands were run as written on the local app.
- Coverage of `src/modules/orders/`: 97.5 % of statements, 86.4 % of branches, from the integration and race tests alone.
- Review finding 1 (walkthrough: PLACED requested again, cancelling too late): accepted, text corrected.
- Review finding 2 (walkthrough: not every rule is in the transition table): accepted, text corrected.
- For Section 5: extend the smoke check with the webhook, and remove the sentence in the README that an order can only be cancelled.

**Section closed (2026-12-26)**
- Drift check (`docs/reviews/section-04/drift.md`): no mismatch with the brief. All 9 items accepted and fixed. No endpoint behaves differently: only documents and the descriptions and examples in `/docs` changed.
- Live: smoke check 7 of 7 on the version with B1 to B5. The new texts in `/docs` become visible with the next push; run the smoke check again after it.
