# Load-test report

The scenario of the judges, played by `npm run eval-scenario` ([source](../scripts/eval-scenario.ts)) against the live server in Singapore, from a laptop in India. How each number is measured: [Section 10, part 3](sections/10-simulator-audit.md#how-each-number-of-14-is-measured).

- **The scenario itself (run 1) met every target:** 300 orders delivered, no order with two riders, no rider with too many orders.
- **Run 2 is harder on purpose** and missed one target: 93.6 % of the locations were answered within 50 ms instead of 95 %. The assignments were correct there too.
- **The audit of the database is missing in both runs**, because they ran without the admin login. On a laptop, with both runs at the same time, all ten checks found no violation.
- Both runs were made before rate limiting was added, which costs each request one more round trip to Redis.

## Run 1: with deliveries

**Passed** · 2026-12-27T15:25:49.617Z · <https://api-production-30caa016.up.railway.app>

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
| READY to the first offer, p95 | < 1000 ms | 182 ms (300 values) | passed |
| READY to the assignment without the time of the riders, p95 | < 2000 ms | 245 ms (300 values) | passed |
| The same for orders that had to wait for a free rider | – | no values |  |
| Locations answered by the server within 50 ms | ≥ 95 % | 96.6 % | passed |
| Location as seen by this computer, with the network | – | p50 92 ms, p95 161 ms (4585 values) |  |
| Location to the customer, with the network, p95 | < 500 ms | 191 ms (214 values) | passed |

#### Audit of the database

The audit was skipped.

#### Disturbances

| What | Times |
| --- | --- |
| Order created twice with the same key | 14 |
| Payment sent twice | 10 |
| Forged payment | 10 |
| Stale payment | 10 |
| Accept sent 5 times at once | 35 |
| Offer declined | 19 |
| Offer ignored | 37 |
| Offer accepted too late | 9 |
| Rider silent for more than 65 s | 5 |

#### Requests

The times are those of the computer that ran the script, so they include the network.

| Request | Number | p50 | p95 | Statuses |
| --- | --- | --- | --- | --- |
| create actors | 1 | 359 ms | 359 ms | 201: 1 |
| read menu | 20 | 376 ms | 425 ms | 200: 20 |
| location | 4585 | 92 ms | 161 ms | 202: 4585 |
| read offers | 23409 | 94 ms | 145 ms | 200: 23409 |
| create order | 314 | 164 ms | 412 ms | 201: 314 |
| webhook | 330 | 139 ms | 315 ms | 200: 300, 400: 20, 409: 10 |
| open stream | 50 | 116 ms | 297 ms | 200: 50 |
| READY | 300 | 144 ms | 284 ms | 200: 300 |
| accept | 449 | 204 ms | 509 ms | 200: 440, 409: 9 |
| decline | 19 | 167 ms | 274 ms | 200: 19 |
| PICKED_UP | 300 | 158 ms | 337 ms | 200: 300 |
| DELIVERED | 300 | 170 ms | 356 ms | 200: 300 |
| read order | 300 | 171 ms | 611 ms | 200: 300 |

## Run 2: without deliveries

100 riders have room for 200 of the 300 orders, so the others must wait. Riders who went silent can have free places left.

**FAILED** · 2026-12-27T15:29:54.157Z · <https://api-production-30caa016.up.railway.app>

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
| READY to the first offer, p95 | < 1000 ms | 253 ms (183 values) | passed |
| READY to the assignment without the time of the riders, p95 | < 2000 ms | 278 ms (183 values) | passed |
| The same for orders that had to wait for a free rider | – | p50 8659 ms, p95 66423 ms (10 values) |  |
| Locations answered by the server within 50 ms | ≥ 95 % | 93.6 % | **FAILED** |
| Location as seen by this computer, with the network | – | p50 115 ms, p95 209 ms (3565 values) |  |
| Location to the customer, with the network, p95 | < 500 ms | 190 ms (1602 values) | passed |

#### Audit of the database

The audit was skipped.

#### Disturbances

| What | Times |
| --- | --- |
| Order created twice with the same key | 4 |
| Payment sent twice | 15 |
| Forged payment | 10 |
| Stale payment | 10 |
| Accept sent 5 times at once | 17 |
| Offer declined | 10 |
| Offer ignored | 37 |
| Offer accepted too late | 7 |
| Rider silent for more than 65 s | 5 |

#### Requests

The times are those of the computer that ran the script, so they include the network.

| Request | Number | p50 | p95 | Statuses |
| --- | --- | --- | --- | --- |
| create actors | 1 | 296 ms | 296 ms | 201: 1 |
| read menu | 20 | 275 ms | 282 ms | 200: 20 |
| location | 3565 | 115 ms | 209 ms | 202: 3565 |
| read offers | 18060 | 115 ms | 183 ms | 200: 18060 |
| create order | 304 | 207 ms | 429 ms | 201: 304 |
| webhook | 335 | 170 ms | 336 ms | 200: 300, 400: 20, 409: 15 |
| open stream | 50 | 159 ms | 305 ms | 200: 50 |
| READY | 300 | 182 ms | 357 ms | 200: 300 |
| decline | 10 | 185 ms | 327 ms | 200: 10 |
| accept | 268 | 263 ms | 676 ms | 200: 261, 409: 7 |
| read order | 300 | 173 ms | 242 ms | 200: 300 |
