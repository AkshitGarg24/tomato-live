# Load-test report

The scenario of the judges, played by `npm run eval-scenario` ([source](../scripts/eval-scenario.ts)). How each number is measured: [Section 10, part 3](sections/10-simulator-audit.md#how-each-number-of-14-is-measured).

**These are results of a laptop, not of the live server.** The app, Postgres, Redis and the script shared one computer, and both runs ran at the same time, so the server had twice the load of the scenario. The runs on the live server follow.

## Run 1: with deliveries

**Passed** · 2026-12-27T15:10:53.896Z · <http://localhost:3000>

100 riders with a capacity of 2, 300 orders in 120 s, delivered after 10 to 30 s.

#### Checks from the outside

| Check | Result | Detail |
| --- | --- | --- |
| No order has two riders | passed | 300 orders accepted, 0 wrong |
| No rider carries too many orders | passed | at most 2 at once, capacity 2 |
| No order is lost | passed | 300 delivered, 0 with a rider, 0 waiting for a rider, 0 lost |
| No answer 429 | passed | 0 |
| No answer 5xx | passed | 0 |
| No request without an answer | passed | 0 |
| Nothing unexpected | passed | 0 |

#### Measured numbers

| Number | Target | Measured | Result |
| --- | --- | --- | --- |
| READY to the first offer, p95 | < 1000 ms | 22 ms (300 values) | passed |
| READY to the assignment without the time of the riders, p95 | < 2000 ms | 41 ms (300 values) | passed |
| The same for orders that had to wait for a free rider | – | no values |  |
| Locations answered by the server within 50 ms | ≥ 95 % | 100 % | passed |
| Location as seen by this computer, with the network | – | p50 2 ms, p95 6 ms (3313 values) |  |
| Location to the customer, with the network, p95 | < 500 ms | 5 ms (192 values) | passed |

#### Audit of the database

| Check | Violations |
| --- | --- |
| `no_double_assignment` | 0 |
| `rider_matches_accepted_offer` | 0 |
| `no_rider_over_capacity` | 0 |
| `no_rider_over_capacity_recounted` | 0 |
| `rider_load_is_correct` | 0 |
| `one_pending_offer_per_order` | 0 |
| `no_late_accept` | 0 |
| `one_order_per_idempotency_key` | 0 |
| `delivered_orders_have_a_rider` | 0 |
| `webhook_events_processed_once` | 0 |

#### Disturbances

| What | Times |
| --- | --- |
| Order created twice with the same key | 13 |
| Payment sent twice | 14 |
| Forged payment | 10 |
| Stale payment | 10 |
| Accept sent 5 times at once | 28 |
| Offer declined | 19 |
| Offer ignored | 44 |
| Offer accepted too late | 9 |
| Rider silent for more than 65 s | 5 |

#### Requests

The times are those of the computer that ran the script, so they include the network.

| Request | Number | p50 | p95 | Statuses |
| --- | --- | --- | --- | --- |
| login | 1 | 45 ms | 45 ms | 200: 1 |
| audit | 2 | 10 ms | 16 ms | 200: 2 |
| create actors | 1 | 30 ms | 30 ms | 201: 1 |
| read menu | 20 | 34 ms | 35 ms | 200: 20 |
| location | 3313 | 2 ms | 6 ms | 202: 3313 |
| read offers | 16712 | 2 ms | 5 ms | 200: 16712 |
| create order | 313 | 17 ms | 22 ms | 201: 313 |
| webhook | 334 | 11 ms | 15 ms | 200: 300, 400: 20, 409: 14 |
| open stream | 50 | 7 ms | 11 ms | 200: 50 |
| READY | 300 | 11 ms | 15 ms | 200: 300 |
| accept | 421 | 17 ms | 41 ms | 200: 412, 409: 9 |
| decline | 19 | 10 ms | 16 ms | 200: 19 |
| PICKED_UP | 300 | 13 ms | 18 ms | 200: 300 |
| DELIVERED | 300 | 14 ms | 21 ms | 200: 300 |
| read order | 300 | 21 ms | 39 ms | 200: 300 |

## Run 2: without deliveries

100 riders have room for 200 of the 300 orders, so the others must wait. Riders who went silent can have free places left.

**Passed** · 2026-12-27T15:10:53.927Z · <http://localhost:3000>

100 riders with a capacity of 2, 300 orders in 120 s, never delivered.

#### Checks from the outside

| Check | Result | Detail |
| --- | --- | --- |
| No order has two riders | passed | 193 orders accepted, 0 wrong |
| No rider carries too many orders | passed | at most 2 at once, capacity 2 |
| No order is lost | passed | 0 delivered, 193 with a rider, 107 waiting for a rider, 0 lost |
| No answer 429 | passed | 0 |
| No answer 5xx | passed | 0 |
| No request without an answer | passed | 0 |
| Nothing unexpected | passed | 0 |

#### Measured numbers

| Number | Target | Measured | Result |
| --- | --- | --- | --- |
| READY to the first offer, p95 | < 1000 ms | 18 ms (184 values) | passed |
| READY to the assignment without the time of the riders, p95 | < 2000 ms | 33 ms (184 values) | passed |
| The same for orders that had to wait for a free rider | – | p50 13229 ms, p95 26863 ms (9 values) |  |
| Locations answered by the server within 50 ms | ≥ 95 % | 99.9 % | passed |
| Location as seen by this computer, with the network | – | p50 3 ms, p95 7 ms (3561 values) |  |
| Location to the customer, with the network, p95 | < 500 ms | 6 ms (1580 values) | passed |

#### Audit of the database

| Check | Violations |
| --- | --- |
| `no_double_assignment` | 0 |
| `rider_matches_accepted_offer` | 0 |
| `no_rider_over_capacity` | 0 |
| `no_rider_over_capacity_recounted` | 0 |
| `rider_load_is_correct` | 0 |
| `one_pending_offer_per_order` | 0 |
| `no_late_accept` | 0 |
| `one_order_per_idempotency_key` | 0 |
| `delivered_orders_have_a_rider` | 0 |
| `webhook_events_processed_once` | 0 |

#### Disturbances

| What | Times |
| --- | --- |
| Order created twice with the same key | 11 |
| Payment sent twice | 15 |
| Forged payment | 10 |
| Stale payment | 10 |
| Accept sent 5 times at once | 18 |
| Offer declined | 11 |
| Offer ignored | 34 |
| Offer accepted too late | 6 |
| Rider silent for more than 65 s | 5 |

#### Requests

The times are those of the computer that ran the script, so they include the network.

| Request | Number | p50 | p95 | Statuses |
| --- | --- | --- | --- | --- |
| login | 1 | 45 ms | 45 ms | 200: 1 |
| audit | 2 | 10 ms | 28 ms | 200: 2 |
| create actors | 1 | 33 ms | 33 ms | 201: 1 |
| read menu | 20 | 25 ms | 30 ms | 200: 20 |
| location | 3561 | 3 ms | 7 ms | 202: 3561 |
| read offers | 18061 | 2 ms | 6 ms | 200: 18061 |
| create order | 311 | 15 ms | 20 ms | 201: 311 |
| webhook | 335 | 9 ms | 13 ms | 200: 300, 409: 15, 400: 20 |
| open stream | 50 | 6 ms | 8 ms | 200: 50 |
| READY | 300 | 9 ms | 12 ms | 200: 300 |
| accept | 271 | 17 ms | 42 ms | 200: 265, 409: 6 |
| decline | 11 | 9 ms | 16 ms | 200: 11 |
| read order | 300 | 19 ms | 33 ms | 200: 300 |
