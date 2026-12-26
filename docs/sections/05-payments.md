# Section 5 — Payments

**Track:** B   **Risk:** high
**Master plan sections:** §15, §11.10, §11.14 (mock provider) (plus §8.2 for the tables, §9.2–9.3 for the change to ACCEPTED, §10.6 for the amount, §12.4 for the lock order, §17.2 for the body limit, §23 for logs and metrics)
**Status:** done

## Goal

A signed webhook pays an order and moves it to ACCEPTED, exactly once. Forged, stale and repeated webhooks are rejected and change nothing. The same path can be tried without a real provider, through a mock endpoint and a command-line script.

## Questions answered before starting

Part 1, both answered by the owner on 2026-12-26:

- Q: §15.4 records a second payment "for refund", but nothing marks it as refunded. Is more needed? → A: No. The row `DUPLICATE_PAYMENT` is the complete result. Ops see it in Section 10; refunds are mocked.
- Q: When is `REFUND_PENDING` → `REFUNDED` built? → A: In Section 7, together with its hourly job. It is a single `UPDATE` that competes with nothing in this section.

Part 2, answered by the owner on 2026-12-26; the master plan is updated:

- Q: How is the raw body read? → A: With a raw body parser only for the path of the webhook, not with Nest's `rawBody` option. That option parses the JSON before our code can check the signature, and has no raw body without `Content-Type: application/json`. §15.2 is updated.

Part 3, both answered by the owner on 2026-12-26; the master plan is updated:

- Q: Event id of the mock provider? → A: Fixed, `evt_mock_<order id>`. A second click on "Pay" gets `409 DUPLICATE_EVENT`.
- Q: Is a payment after the cancellation in the timeline? → A: Yes, as `PAYMENT_SUCCEEDED`. A second payment for a paid order gets no event, because nothing changes.

Part 4, both answered by the owner on 2026-12-26; the master plan is updated:

- Q: Limits of `amount`? → A: ₹0.01 to ₹21,474,836.47, otherwise 400. D26 covers amounts that differ from the total, not invalid ones.
- Q: An `order_id` that is not a UUID? → A: `200 ignored` with `ORDER_NOT_FOUND`, as for every unknown order.

Batch B3, all answered by the owner on 2026-12-26:

- Q: Types of Node for `scripts/`? → A: `@types/node` is declared in the root `package.json` too. No new package is installed.
- Q: Where does the log show why the mock provider got no answer? → A: In a line of its own, `mock_provider.failed`.
- Q: Is `200 ignored` a success for the script? → A: No. A valid webhook must get `processed`; otherwise a wrong order id would look like a success.
- Q: How long does the script wait for an answer? → A: 20 s, like the mock provider.

## Part 1 — Scope

### Built in this section

| # | What | Plan § |
|---|---|---|
| 1 | `POST /api/payments/webhook`, without a user token: raw body, signature, time window, and only then the content | 11.10, 15.2 |
| 2 | Exactly-once processing: event, payment, order and timeline are saved in one transaction. A repeated event gets `409 DUPLICATE_EVENT` | 15.3, D9 |
| 3 | Every case of §15.4: normal payment, other amount, second payment, cancelled order, unknown order, unknown type | 15.4, 10.6, D26 |
| 4 | A new method in `orders` for a payment that arrives after the cancellation. It sets `REFUND_PENDING`, because only `orders` may change its table (§5.5). The normal case uses the existing `acceptPaid()` | 15.4 |
| 5 | `POST /api/mock-provider/pay`: a customer pays their own order, only in eval mode | 11.14, 15.5 |
| 6 | `scripts/sign-webhook.ts` with `--forge`, `--stale` and `--replay` | 15.5 |
| 7 | Log lines `webhook.rejected` and `webhook.ignored` with the reason, and a metric that counts webhooks by result | 23 |
| 8 | Race test 7 (same event, 20 requests at once), and races between a payment and other changes of the same order | 21 |
| 9 | First contract tests, in `test/contract/`: the judges' flow from `POST /api/eval/actors` to a paid order, with the real secret and byte-exact bodies | 21, 27 |
| 10 | More checks in `npm run smoke`; README; the ADR on duplicate webhooks and walkthrough notes, because the section is high risk | 25.3, 19.5, WORKFLOW §4 |

The tables `payments` and `webhook_events` exist since Section 2.

### Not built in this section

| What | Section | What Section 5 prepares |
|---|---|---|
| Hourly job that marks `REFUND_PENDING` as `REFUNDED` | 7 | Orders with `REFUND_PENDING` |
| Schedule of the timeout for unpaid orders | 7 | Nothing new: `cancelUnpaid()` exists. Its race against a real webhook is tested here |
| Live event after a payment (`chan:order:{id}`) | 8 | `acceptPaid()` returns the change. Section 8 passes it out of the transaction of the webhook, and publishes it after the commit. A late payment sends no live event, because the stream of a CANCELLED order is closed (§14.1) |
| Payments with another amount, and second payments, shown to ops | 10 | The rows, with `amount_mismatch` and `DUPLICATE_PAYMENT` |
| Audit check "no webhook event processed twice" | 10 | — |
| Rate limits. The webhook gets none (§17.4) | 11 | — |
| "Pay" button | 12 | `POST /api/mock-provider/pay` |

Real payments, failed payments and real refunds are not planned (§1.4). An event such as `payment.failed` is an unknown type and is ignored.

### What works on the live server after this section

- An order can be paid. The restaurant can then mark it READY, or it can be cancelled, which sets `REFUND_PENDING`.
- A READY order waits for Section 7, whose stuck-order sweeper finds it. The live checks therefore stop at ACCEPTED and cancel their order, so that they leave no waiting orders behind.
- `REFUND_PENDING` stays until the job of Section 7 exists.

## Part 2 — Files and modules

Paths starting with `src/` and `test/` are in `apps/api/`. No migration is needed. `express`, which Nest already installs, is declared in our own `package.json`, because the raw body parser is imported from it.

### New: `src/modules/payments/`

| File | Responsibility |
|---|---|
| `payments.module.ts` | Imports `OrdersModule` and `MetricsModule`. Exports nothing |
| `webhook.controller.ts` | `POST /api/payments/webhook`: public, passes the raw bytes and the header to the service. Documents the header, the body and all errors in `/docs` |
| `webhook.service.ts` | Checks the signature, reads the event, and processes it in one transaction. The only place that writes `webhook_events` and `payments` |
| `webhook-event.ts` | Turns the verified bytes into an event, or throws the `400`. No database |
| `webhook.dto.ts` | Request and response shapes for `/docs` |
| `signature.ts` | `sign()` and `verify()`: pure functions that use only `node:crypto`. No Nest, no database, no imports from the project, so that the script can use the file too |
| `webhook-metrics.ts` | The counter of webhooks by result |
| `mock-provider.controller.ts`, `mock-provider.service.ts`, `mock-provider.dto.ts` | `POST /api/mock-provider/pay`: builds an event for the customer's order, signs it, and sends it to our own webhook |

### New: outside `payments`

| File | Responsibility |
|---|---|
| `scripts/sign-webhook.ts` | Sends a signed, forged, stale or repeated webhook to any server |
| `scripts/tsconfig.json` | Type check and lint for TypeScript scripts. Section 10 adds two more such scripts |
| `docs/adr/0002-webhook-duplicates.md` | ADR on duplicate webhooks |

### Changed

| File | Change |
|---|---|
| `src/bootstrap.ts` | A raw body parser with a limit of 1 MB, only for the path of the webhook, before the JSON parser. Mounted with `app.use(<path>)`, which matches a final slash and capital letters like the route does. Paths below it get the normal 404 |
| `src/api.module.ts` | Loads `PaymentsModule` |
| `src/modules/orders/order-status.service.ts` | `refundLatePayment()`: marks a cancelled, unpaid order as `REFUND_PENDING`, with its event |
| `src/common/metrics/metrics.module.ts` | Exports `HttpMetrics`, whose registry the new counter joins |
| `apps/api/package.json` | `express`, in the exact version of Nest |
| `package.json` | `npm run sign-webhook`; `npm run typecheck` also checks `scripts/`; `@types/node`, in the version of `apps/api` |
| `eslint.config.mjs` | Only if the lint of `scripts/*.ts` needs it |
| `CLAUDE.md` | `npm run sign-webhook` in the list of commands |
| `scripts/smoke.mjs` | Pays its order: forged, valid and repeated webhook |
| `README.md`, `docs/deployment.md`, `docs/walkthrough.md` | Paying an order, new live checks, walkthrough notes |

### Tests

| File | Content |
|---|---|
| `test/unit/signature.spec.ts`, `test/unit/webhook-event.spec.ts` | The two files without a database |
| `test/unit/public-routes.spec.ts` (changed) | The webhook joins the public routes |
| `test/integration/payment-webhook.int-spec.ts`, `test/integration/mock-provider.int-spec.ts` | Both endpoints |
| `test/integration/order-status.int-spec.ts` (changed) | `refundLatePayment()` |
| `test/support/signed-webhook.ts` | Signs webhooks for the tests, without `signature.ts` |
| `test/races/payments.race-spec.ts` | Races |
| `test/contract/payments.contract-spec.ts` | The judges' flow. `jest.integration.config.mjs` also runs this folder |
| `scripts/sign-webhook.test.mjs` (new), `scripts/smoke.test.mjs` (changed) | The scripts, against a fake server |

### Who calls whom

```text
mock-provider ──HTTP──► webhook.controller ──► webhook.service ──► orders (lock, acceptPaid, refundLatePayment)
      │                                              │
      │                                              └──► signature.ts: verify()
      ├──► orders (read the customer's own order)
      └──► signature.ts: sign() ◄── scripts/sign-webhook.ts
```

`orders` does not know `payments`, so there is no circle.

### Points to know

- **The mock provider sends a real HTTP request to its own server.** §15.5 wants the demo to use the real path, and this includes the raw body parser. The address is `127.0.0.1` with the port on which the current request arrived, so it needs no new setting and also works in tests. It holds no database connection while it waits.
- **The contract test and the smoke check calculate signatures themselves**, from the text of the brief. If they used `sign()`, a mistake in `signature.ts` would be on both sides and stay hidden.
- **The script runs without a build step.** Node 26 executes TypeScript files directly; `npm run check:migrations` already relies on this. Node only removes the types, so `signature.ts` and the script use no syntax that needs a real compiler, such as `enum` or constructor properties. The script imports `signature.ts` with its `.ts` ending, and `scripts/tsconfig.json` allows that. The script is not part of the Docker image.
- **`EvalEnabledGuard`** is imported from `eval`, as `Roles` is from `auth`. It reads only the configuration.
- **The worker does not load `PaymentsModule`.** Webhooks arrive only over HTTP.

## Part 3 — Interfaces and data flow

### Endpoints

| Endpoint | Access | Success | Errors |
|---|---|---|---|
| `POST /api/payments/webhook` | public, signature | `200 { received: true, result: "processed" }` or `200 { received: true, result: "ignored", reason? }` | 400 `INVALID_SIGNATURE`, `SIGNATURE_EXPIRED`, `VALIDATION_FAILED`; 409 `DUPLICATE_EVENT`; 413; 415; 503 |
| `POST /api/mock-provider/pay` with `{ order_id }` | customer (own order), only in eval mode | the answer of the webhook | 400; 401; 403; 404 `NOT_FOUND`, `EVAL_DISABLED`; every answer of the webhook |

`reason` is `ORDER_NOT_FOUND` for an unknown order, and missing for an unknown type (§11.10).

### Methods

| Method | Contract |
|---|---|
| `sign(secret, timestamp, rawBody)` | Returns the header text `t=…,v1=…` |
| `verify({ secret, header, rawBody, now, tolerance })` | Returns the timestamp `t`, or `INVALID_SIGNATURE`, or `SIGNATURE_EXPIRED`. `now` and `tolerance` are in seconds; the caller rounds the current time down. It gets the time as an input, so that tests need no fake clock |
| `readEvent(rawBody)` | Returns `{ id, type, payment, raw }`. `payment` is `{ orderId, amount }` for `payment.succeeded` and missing for every other type. `orderId` is the received text, which may be no UUID. Throws `400 VALIDATION_FAILED` with the names of the wrong fields. Uses DTO classes and the same validation pipe as `parseNewOrder()`, after the JSON is parsed |
| `WebhookService.receive(header, rawBody)` | The complete processing. Returns the `200` body or throws |
| `OrderStatusService.refundLatePayment(tx, locked)` | New. Needs the result of `lock()`, with an order that is CANCELLED and unpaid; throws otherwise. Sets `REFUND_PENDING` and `updated_at` with `WHERE id AND status = 'CANCELLED' AND payment_status = 'PENDING'`, and throws if this changes no row. Writes the event `PAYMENT_SUCCEEDED` with the actor `system`. The order stays CANCELLED. Returns nothing, because Section 8 has nothing to publish |

### Receiving a webhook

```text
1. The raw parser reads the bytes: over 1 MB → 413, compressed → 415. No JSON parser runs.
   A missing body counts as empty bytes.
2. Header X-Signature: missing or malformed → 400 INVALID_SIGNATURE.
3. |server time − t| > 300 s → 400 SIGNATURE_EXPIRED.
4. HMAC-SHA256 over "<t>." + the bytes. No v1 is equal → 400 INVALID_SIGNATURE.
5. Parse the JSON and check its fields → 400 VALIDATION_FAILED. Nothing is stored.
6. inTransaction:
   a. INSERT webhook_events ON CONFLICT DO NOTHING RETURNING id.
      No row → 409 DUPLICATE_EVENT.
   b. Unknown type → result "ignored", continue with 6f.
   c. order_id is not a UUID → no order, without a query (it would fail in Postgres).
      Otherwise OrdersService.lock(): order and time.
      No order → "ignored" with ORDER_NOT_FOUND, continue with 6f.
   d. Decide by the state of the order (next table), and change the order.
   e. INSERT payments: amount_paise, amount_mismatch, status, raw, created_at = time of the lock.
   f. UPDATE webhook_events: processed_at = clock_timestamp(), result.
7. COMMIT. Then log and count the result once. Section 8 publishes the live event here. → 200
```

| Order | What happens to the order | `payments.status` |
|---|---|---|
| Unpaid (`PENDING`) and PLACED | `acceptPaid()`: paid and ACCEPTED, two events | `SUCCEEDED` |
| Unpaid (`PENDING`) and CANCELLED | `refundLatePayment()`: `REFUND_PENDING`, one event | `SUCCEEDED` |
| Already paid (`SUCCEEDED`, `REFUND_PENDING` or `REFUNDED`), in any status | Nothing, no event | `DUPLICATE_PAYMENT` |

An unpaid order in any other status cannot exist, because only `acceptPaid()` leads out of PLACED. If it did, `acceptPaid()` would throw: 500, and nothing is saved.

- **Parallel requests with the same event:** the `INSERT` of the second one waits until the first transaction ends, at most 5 s. If the first commits, the second gets the `409`. If it rolls back, the second processes the event.
- **Two different events for one order:** both insert their own row, then one waits for the order lock. It then sees a paid order and is recorded as `DUPLICATE_PAYMENT`.
- **Lock order:** event → order. No other code locks an event, and the rest of the global order (order → offer → rider) is unchanged.
- **Clock:** step 3 uses the clock of the server, as §8 defines for the freshness of a webhook. Everything that is stored uses the clock of Postgres, except `signature_timestamp`, which is `t`.

### Signature header

| Rule | Detail |
|---|---|
| Parts | Separated by commas, spaces around them are ignored. Unknown names, such as `v0`, are ignored |
| `t` | Exactly one, 1 to 12 digits. The signed text contains it exactly as received, also with leading zeros. The number is used only for the time window and for `signature_timestamp` |
| `v1` | One or more, at least one with 64 hex digits, in upper or lower case. Each one is compared with `timingSafeEqual` |
| Several `X-Signature` headers | Node joins them with a comma. Two `t` values → `INVALID_SIGNATURE` |
| Time window | In whole seconds: exactly 300 s is still accepted, 301 s is not. The same in both directions |

The header is checked before the time, and the time before the signature. A forged **and** old webhook therefore gets `SIGNATURE_EXPIRED` (§15.2). The error messages do not contain the expected signature.

### Amount

`amount_paise = round(amount × 100)` with the existing `toPaise()`. The result must be from 1 to 2,147,483,647, the limit of the column. `amount_mismatch` is true when it differs from `orders.total_paise`. The order is paid in both cases (D26), and the response is the same.

### Mock provider

```text
1. Token (401), role customer (403), eval mode (404 EVAL_DISABLED), body (400).
2. OrdersService.getVisible(): the order must belong to the customer (404).
3. Build { id: "evt_mock_<order.id>", type: "payment.succeeded", data: { order_id: order.id, amount: order.total } } and sign its bytes.
   Both ids come from the loaded order, not from the request, which may contain capital letters.
4. POST to http://127.0.0.1:<port of this request>/api/payments/webhook, with the same X-Request-Id.
5. Return the status and body of the webhook unchanged.
```

Because both requests have the same request id, their log lines can be found together, and an error from the webhook already contains the right `request_id`.

### Command-line script

```bash
npm run sign-webhook -- <url> --order <id> --amount <rupees> [--forge | --stale | --replay]
```

`<url>` is the address of the server without a path, as in `npm run smoke`.

| Call | Sends | Expects |
|---|---|---|
| without an option | A valid webhook with a new event id, `evt_cli_<uuid>` | 200 `processed`. `ignored` is a failure |
| `--forge` | Signed with another secret | 400 `INVALID_SIGNATURE` |
| `--stale` | Signed correctly, `t` is 10 minutes old | 400 `SIGNATURE_EXPIRED` |
| `--replay` | The same bytes and header twice | 200 `processed`, then 409 `DUPLICATE_EVENT` |

It prints every status and body, and exits with 1 if an answer differs from the expected one. It waits up to 20 s for each answer. The secret comes from the environment variable `WEBHOOK_SECRET`; without it, the script uses the public value of the brief.

### Log and metric

- **Log of rejections:** `webhook.rejected`, level `warn`, with `reason` and the request id. `reason` is one of `INVALID_SIGNATURE`, `SIGNATURE_EXPIRED`, `VALIDATION_FAILED` and `DUPLICATE_EVENT`. It has `event_id` only for `DUPLICATE_EVENT`. The signature and the body are never logged.
- **Log of payments without an order:** `webhook.ignored`, level `warn`, with `reason: ORDER_NOT_FOUND`, `event_id`, the first 100 characters of the order id, and the amount. The database keeps only the id of such an event, so this line is the only way to find the money.
- **Log of the mock provider:** `mock_provider.failed`, level `error`, with the error, when our own webhook does not answer.
- **Metric:** counter `payment_webhooks_total` with the label `result`: `processed`, `unknown_type`, `unknown_order`, `duplicate_event`, `invalid_signature`, `signature_expired`, `invalid_body`.
- **When:** once per request, after `inTransaction()` has returned or thrown. A repeated transaction is therefore not counted twice.
- **413 and 415** come from the raw parser, before our code. They have no line or count of their own. The normal request log shows their path and status; `http_request_duration_seconds` counts them with the route `unmatched`. 500 and 503 are in both, with the normal route.

## Part 4 — Edge cases and failure modes

### Request

| Provider sends | Result |
|---|---|
| No `X-Signature`, an empty one, or one without `t` or `v1` | 400 `INVALID_SIGNATURE` |
| One byte of the body changed, for example a space | 400 `INVALID_SIGNATURE` |
| A captured webhook with a new `t` but the old `v1` | 400 `INVALID_SIGNATURE`, because `t` is part of the signed text |
| `t` more than 300 s in the future | 400 `SIGNATURE_EXPIRED` |
| Another `Content-Type`, or none | Works. Only the bytes count |
| No body | Signature missing or wrong → 400 `INVALID_SIGNATURE`; correct for an empty body → 400 `VALIDATION_FAILED` |
| Invalid JSON, or bytes that are not UTF-8 | Wrong signature → 400 `INVALID_SIGNATURE`; correct one → 400 `VALIDATION_FAILED` |
| Compressed body | 415. It would be unclear which bytes were signed |
| Body over 1 MB | 413, before the signature is checked |
| A user token in `Authorization` | Ignored, also if it is invalid |
| The path with a final slash or in other upper and lower case | Same as the normal path. The raw parser and the route must match the same spellings; tested |

### Content, with a valid signature

| Field | Rule |
|---|---|
| `id` | Text with 1–255 characters, not blank. Otherwise 400. The limit exists because the primary key cannot store very long texts |
| `type` | Text with 1–100 characters, otherwise 400. Compared exactly: `Payment.Succeeded` is an unknown type |
| Other types | Only `id` and `type` are read and checked, because nothing else is stored. The event is ignored whatever else it contains |
| `data.order_id` | Missing, blank or not a text → 400. A text that is not a UUID belongs to no order → `200 ignored`, `ORDER_NOT_FOUND` |
| `data.amount` | A JSON number. Missing, `null` or a number as text → 400, as in the other endpoints. Rounded to paise, it must be from 1 to 2,147,483,647, otherwise 400. Every amount in between is accepted, and flagged if it differs |
| Unknown fields | Accepted, and kept in `payments.raw` |
| A zero character or half of a Unicode pair in any text or key of a `payment.succeeded` | 400. Postgres refuses both in `jsonb`, and the request would fail with a 500 |
| More than 32 levels of objects and lists in a `payment.succeeded` | 400. The event itself is level 1. The check is a loop, not a recursive function, and runs after the validation |
| An object or a list as `id`, `type`, `data.order_id` or `data.amount`, for every type | 400. It is replaced by `null` before the validation, because the validation library fails with a 500 at about 5,000 levels |
| Names in the error | Our four fields are named exactly. For broken characters or too many levels in any other field, the message says what is wrong, without `details.fields` |

A `400` stores nothing. The provider can send the corrected event with the same id.

### Repeated events

| Situation | Result |
|---|---|
| Same bytes and header within 300 s | 409 `DUPLICATE_EVENT` |
| Same bytes and header after more than 300 s | 400 `SIGNATURE_EXPIRED` |
| Same id, signed again with a new `t` | 409, also days later: events are never deleted |
| Same id with other content, for example another order | 409. The content is not compared; the first event counts |
| The first one was ignored (unknown type or order) | 409. An order that is created later needs a new event |
| The first one ended with 400, 500 or 503 | Processed normally, because nothing was stored |

### Two changes at the same time

The order lock lets them run one after the other.

| Pair | Result |
|---|---|
| Payment and cancellation by the customer, the restaurant or an admin | Always CANCELLED with `REFUND_PENDING` and one payment, in either order. Payment first: the ACCEPTED order is cancelled. Cancelled first: late payment |
| Payment and the timeout for unpaid orders | Payment first: ACCEPTED, the timeout does nothing. Timeout first: CANCELLED with `REFUND_PENDING` |
| Payment and the restaurant requesting ACCEPTED | The restaurant gets 200 if the payment was first, otherwise 409 `PAYMENT_REQUIRED`. The order ends ACCEPTED |
| Two different events for one order | One `SUCCEEDED`, one `DUPLICATE_PAYMENT`, both 200 |

An unpaid order that is older than 15 minutes but not yet cancelled can still be paid.

### Failures

| Failure | Result |
|---|---|
| Crash or error before the commit | Nothing is saved, also not the event id. The provider can send the event again |
| The connection breaks during `COMMIT` | 500, but the payment may be saved. Sent again, the event gets 409 if it was saved, and is processed if not. Both are correct |
| Deadlock or serialization error | The transaction is repeated, up to 3 times, then 503. Every repetition starts with the `INSERT` of the event |
| Order or event locked for more than 5 s, or no free connection | 503. Nothing is saved |
| Crash after the commit, before the live event (Section 8) | The payment is saved. The customer sees it in the next snapshot (§5.4) |
| Clock of the server wrong by more than 5 minutes | Every webhook gets `SIGNATURE_EXPIRED`. The metric shows it. Accepted, because the hosting platform sets the clocks (§8) |
| `WEBHOOK_SECRET` is missing | The app does not start (Section 1) |
| Redis is down | No effect: Section 5 does not use Redis |

### Mock provider and script

| Situation | Result |
|---|---|
| Order of another customer | 404, as for a missing order |
| Order was already paid by the harness, and is now paid with the mock | 200, recorded as `DUPLICATE_PAYMENT` |
| Cancelled order | 200, late payment with `REFUND_PENDING` |
| Our own server does not answer within 20 s, or the process is shutting down | 500 `INTERNAL_ERROR`. The message says that the result is unknown and that the client should read the order. Trying again is safe because the event id is fixed. 20 s is longer than the three waits of 5 s inside the webhook (connection, event, order). Repeated deadlocks could take longer; this is accepted |
| The script cannot reach the server, or gets wrong arguments | A clear message and exit code 1 |

### Accepted risk

The secret is public, so anybody can sign a webhook for the judged server, and pay any order whose id they know (§27). The code does not weaken this further: on a server with a private secret, all checks work unchanged.

## Part 5 — Test cases

Integration, race and contract tests use the real app with a real Postgres (Testcontainers) and send real HTTP requests, so that they include the raw parser. Every test signs its webhooks with a small helper of its own in `test/support/`, not with `sign()`.

### Unit tests (no Docker)

| File | Cases |
|---|---|
| `signature.spec.ts` | A fixed example whose signature was calculated with `openssl`: `verify()` accepts it and `sign()` produces it. One changed byte, other secret, new `t` with the old `v1`. Several `v1`: only the last is correct → accepted. `t` with leading zeros. Every row of the header table in part 3. Time window: exactly 300 s and 301 s, in both directions. Order of the checks: malformed and old → `INVALID_SIGNATURE`; forged and old → `SIGNATURE_EXPIRED` |
| `webhook-event.spec.ts` | Every row of the content table in part 4, each limit at its edge: `id` with 255 and 256 characters, amount 0.01, 0.005 (1 paisa), 0.004, 0, −1, 21474836.47, 21474836.474 (still the limit) and 21474836.48. Rounding: 19.99 → 1999. Unknown type without `data`. Unknown fields are kept in `raw`. Broken Unicode and zero characters in an unknown field and in a key: 400 for `payment.succeeded`, ignored for another type. The same for 32, 33 and 400,000 levels. The error names the field, such as `data.amount` |
| `public-routes.spec.ts` | The webhook is public; `mock-provider/pay` needs a token and documents its 403 |

### Integration tests

**`payment-webhook.int-spec.ts`**

- Normal payment → 200 `processed`. The order is ACCEPTED and `SUCCEEDED` with `accepted_at`; the timeline has `PAYMENT_SUCCEEDED` and `STATUS_CHANGED`; the rows in `payments` and `webhook_events` are complete, including `raw`, `signature_timestamp` and `processed_at`.
- The restaurant requests ACCEPTED: 409 before the payment, 200 without a change after it. Then READY works.
- Another amount → paid, `amount_mismatch` is true.
- Second payment with a new event → 200, `DUPLICATE_PAYMENT`; order and timeline unchanged. The same for an order that is DELIVERED, `REFUND_PENDING` and `REFUNDED`.
- Cancelled order → stays CANCELLED, `REFUND_PENDING`, one new timeline event; `cancel_reason` and `cancelled_at` unchanged.
- Unknown order, `order_id` that is not a UUID, unknown type → 200 `ignored`, the event is stored, no payment.
- The same event again → 409, also signed with a new `t`, with other content, and after an ignored event.
- Every rejected request (400, 409, 413, 415) → no new row in any table, and the order is unchanged.
- After a 400 for an invalid body: the corrected event with the same id → 200.
- Raw bytes: a body with extra spaces, line breaks, other key order and non-English text works. So do `text/plain` and a missing `Content-Type`, and the path with a final slash and in capital letters.
- Invalid JSON: forged → `INVALID_SIGNATURE`; signed → `VALIDATION_FAILED`.
- 200 kB → 200, over 1 MB → 413; `POST /api/orders` with 200 kB → still 413. Compressed → 415.
- `WEBHOOK_TOLERANCE_SECONDS` is used: with 60, a webhook that is 90 s old → `SIGNATURE_EXPIRED`.
- The last write of the transaction fails (forced in the test) → 500, nothing is saved, and the same event works afterwards.
- The second request waits while the first transaction is open. The first commits → 409. The first rolls back → 200.
- The webhook waits while a cancellation by the customer holds the order lock. After its commit: late payment, and the timeline has `CANCELLED` before `PAYMENT_SUCCEEDED`. The reverse, a cancellation that waits for a webhook: the timeline has `ACCEPTED` before `CANCELLED`. Both tests use `waitForLocks()`, so they do not depend on timing.
- The order is locked for more than 5 s → 503, the event is not stored, and sending it again works.
- With only one free connection (`withOneConnection()`) → 200.
- A log line `webhook.rejected` exists for each of its four reasons. An unknown order writes `webhook.ignored` with event id, order id and amount; a very long order id is shortened. No log line contains the signature or the body.
- `/metrics` counts each result once, also when the transaction was repeated.

**`order-status.int-spec.ts`** (extended)

- `refundLatePayment()` throws for an order that is not cancelled, and for one that is already paid. Nothing is saved.

**`mock-provider.int-spec.ts`**

- Own order → 200, the order is ACCEPTED, the event id is `evt_mock_<order id>`, and the amount matches.
- A second time → 409 `DUPLICATE_EVENT`, also with the order id in capital letters. Cancelled order → 200 with `REFUND_PENDING`.
- Order of another customer and unknown order → the same 404. No token → 401, other roles → 403, wrong body → 400.
- Eval mode off → 404 `EVAL_DISABLED`; the webhook itself still works.
- Both log lines have the same request id, and so has the error body.

### Race tests (`test/races/payments.race-spec.ts`)

Each runs 50 times in one test run.

| # | Race | Expected every time |
|---|---|---|
| P1 (§21 no. 7) | The same event 20 times at once | One 200, 19 times 409; one payment, one `PAYMENT_SUCCEEDED`, order ACCEPTED |
| P2 | 10 different events for one order | 10 times 200; one `SUCCEEDED`, 9 `DUPLICATE_PAYMENT`; one `PAYMENT_SUCCEEDED` |
| P3 | Payment against cancellation by the customer | Both 200. CANCELLED with `REFUND_PENDING` and one `SUCCEEDED` payment |
| P4 | Payment against `cancelUnpaid()` of an old order | ACCEPTED and `SUCCEEDED`, or CANCELLED and `REFUND_PENDING`; never CANCELLED and unpaid |
| P5 | Payment against the restaurant requesting ACCEPTED | The payment gets 200, the restaurant 200 or 409 `PAYMENT_REQUIRED`; the order is ACCEPTED with one status event |

No race may produce a 5xx. Before B2 is closed, the code is broken on purpose, for example with "`SELECT`, then `INSERT`" instead of `ON CONFLICT`, to show that the races find it.

### Contract test (`test/contract/payments.contract-spec.ts`)

One flow, written only from `docs/BRIEF.md`, with the secret `whsec_aiopen_r2_test` and exact paths, headers and field names:

1. `POST /api/eval/actors` with the body of the brief.
2. `POST /api/orders` with an `Idempotency-Key` → `id`, `status` and `total` exist, status PLACED.
3. Forged webhook → 400. Old webhook → 400. The order is still PLACED.
4. Correct webhook with `amount` = `total` → 200. `GET /api/orders/:id` → ACCEPTED.
5. The same webhook again → 409. The order is unchanged.
6. The restaurant marks the order READY → 200.

Section 7 continues this flow with offers.

### Script tests (`node --test`, fake server)

- `sign-webhook.test.mjs`: each option sends what part 3 describes, and the fake server checks the signature with its own calculation. Exit code 1 for an unexpected answer, an unreachable server and wrong arguments. The secret is never printed.
- `smoke.test.mjs`: each new step is broken once, and the check must name it.

### Live checks (`npm run smoke`)

The order check becomes: create, repeat, read, request ACCEPTED without a payment (409), **forged webhook (400), payment (200), read (ACCEPTED), same webhook again (409)**, cancel → CANCELLED with `REFUND_PENDING`. The secret comes from `WEBHOOK_SECRET`, or is the public value. Each run leaves one cancelled order that waits for its refund.

By hand, once: `sign-webhook` with every option against the live server, and `mock-provider/pay` in `/docs`.

Goal: at least 85 % coverage of `src/modules/payments/` (§21), measured when the section is closed.

There are no open questions in part 5.

## Part 6 — Comparison with the brief and the master plan

**`docs/BRIEF.md`: no mismatch.** Path, body, header format, signed text and secret are as required (contract). M6 is covered: the signature is verified, an event is processed once, and an order is accepted only after its payment. "Forged and replayed webhooks rejected" (checklist) is covered by 400 and 409. The brief does not name status codes for these cases, nor what happens with another amount; both are our decisions (D8, D9, D26).

**Already changed in the master plan**, with the answers to parts 2 to 4: §11.10, §15.2, §15.4, §15.5.

**Ten more mismatches.** None changes a decision of §26. The first one is in `CLAUDE.md`, all others are in the master plan. The owner accepted all recommendations on 2026-12-26, and the documents are updated.

| # | Where | Mismatch | Recommendation |
|---|---|---|---|
| M1 | `CLAUDE.md`, core design rules | "All expiry/time comparisons use the DB clock". Master plan §8 says that the freshness of a webhook uses the server clock, and the design follows §8. The database clock would need a query before the signature is checked, so forged requests could load the database | Add the exception to `CLAUDE.md` |
| M2 | §11.10 | The two `ignored` responses are shown without `"received": true`. The design always sends it | Update the plan: `received` is in every 200 |
| M3 | §11.10 | 413, 415 and 503 are missing in the table | Add them |
| M4 | §15.3 | The steps do not mention the order lock, and describe only the normal case | Add: lock the order after the event, then decide as in §15.4 |
| M5 | §12.4 | The global lock order starts with the order. The webhook inserts its event before that. This cannot cause a deadlock between payments and other changes, because only webhooks touch events | Add this sentence |
| M6 | §15.4 | "Already-paid order" does not say that it includes orders whose refund is pending or done | Update the wording |
| M7 | §11.14 | It does not say what `mock-provider/pay` returns | Add: the answer of the webhook, unchanged |
| M8 | §5.5 | The row of `payments` has neither the mock provider nor the guard of `eval` that it uses | Add both |
| M9 | §5.4 | The diagram verifies the signature inside the transaction. The design does it before, without a database connection | Correct the line in the diagram |
| M10 | §7, §25.3 | `scripts/tsconfig.json` and the payment steps of the smoke check are missing | Add them |

## Tasks

| ID | Task | Plan § | Files | Test | Risk |
|---|---|---|---|---|---|
| 5.1 | `sign()` and `verify()` | 15.2 | `src/modules/payments/signature.ts` | `signature.spec.ts` | medium |
| 5.2 | `readEvent()`: content, limits, unknown types | 11.10, 15.4, 10.6 | `src/modules/payments/webhook-event.ts`, `webhook.dto.ts` | `webhook-event.spec.ts` | low |
| 5.3 | Webhook endpoint: raw parser, checks before the database, log, metric, `/docs` | 11.10, 15.2, 17.2, 23 | `src/bootstrap.ts`, `src/api.module.ts`, `src/modules/payments/{payments.module,webhook.controller,webhook.service,webhook-metrics}.ts`, `src/common/metrics/metrics.module.ts`, `test/support/*` | `payment-webhook.int-spec.ts`, `public-routes.spec.ts` | medium |
| 5.4 | Processing in one transaction, all cases of §15.4, `refundLatePayment()` | 15.3, 15.4, 12.4 | `src/modules/payments/webhook.service.ts`, `src/modules/orders/order-status.service.ts` | `payment-webhook.int-spec.ts`, `order-status.int-spec.ts`, races P1 to P5 | high |
| 5.5 | Contract test of the judges' flow | 21, 27 | `test/contract/*`, `jest.integration.config.mjs` | `payments.contract-spec.ts` | low |
| 5.6 | `POST /api/mock-provider/pay` | 11.14, 15.5 | `src/modules/payments/mock-provider.*`, `payments.module.ts` | `mock-provider.int-spec.ts`, `public-routes.spec.ts` | medium |
| 5.7 | `scripts/sign-webhook.ts`, type check and lint for TypeScript scripts | 15.5 | `scripts/sign-webhook.ts`, `scripts/tsconfig.json`, `package.json`, `eslint.config.mjs` if needed | `sign-webhook.test.mjs` | low |
| 5.8 | Smoke check, README, deployment guide, `CLAUDE.md` commands, live checks, ADR, walkthrough notes | 19.5, 25.3 | `scripts/smoke.mjs` and its test, `README.md`, `CLAUDE.md`, `docs/deployment.md`, `docs/adr/0002-webhook-duplicates.md`, `docs/walkthrough.md` | `smoke.test.mjs`, live run | low |

## Batches

- [x] **B1** — 5.1, 5.2: the parts without a database or an endpoint.
- [x] **B2** — 5.3, 5.4, 5.5: the complete webhook. The high-risk task 5.4 is not separate, because an endpoint that handles only some cases must not go live, and the contract test proves the result before the push.
- [x] **B3** — 5.6, 5.7: both ways to send a webhook without a real provider. Both use `sign()`, and both need the finished webhook.
- [x] **B4** — 5.8: delivery. Separate because it can fail for reasons outside the code.

Every batch can be pushed when it is closed.

## Definition of done

- [x] All batch tests green, full suite green; race tests pass 50 times each
- [x] Coverage of `src/modules/payments/` at least 85 % (statements)
- [x] Code review report saved in `docs/reviews/section-05/` and resolved for every batch
- [x] Deployed; live check passed
- [x] Drift check run and resolved
- [x] PROGRESS.md updated
- [x] Owner given explanation + judge questions
- [x] ADR `docs/adr/0002-webhook-duplicates.md` and walkthrough notes written

## Notes and review findings

(One line per completed task and per review finding accepted / rejected, with date.)

**B1 (2026-12-26)** — report: `docs/reviews/section-05/B1-code-review.md`

- 5.1 done: `sign()` and `verify()` in `signature.ts`. Tests: `signature.spec.ts`, with examples calculated by `openssl`.
- 5.2 done: `readEvent()` in `webhook-event.ts`, request classes in `webhook.dto.ts`. Tests: `webhook-event.spec.ts`. `isFields()` and `toFields()` moved from `new-order.dto.ts` to `common/fields.ts`; `isStorable()` is now a function of its own.
- Decisions (owner, 2026-12-26): the event itself is level 1 of 32; an error in a field that we do not know has a message, but no `details.fields`.
- Finding 1 (invisible byte order mark in a test): accepted, now written as `\ufeff`.
- Finding 2 (the level check runs after the validation): accepted, part 4 corrected.
- Finding 3 (Node warning when `signature.ts` runs directly): accepted for B3, no change in B1.
- For B2: `readEvent()` is asynchronous and returns the amount in rupees (`toPaise()` for the column). The response classes of `webhook.dto.ts` are still missing. `verify()` needs the time in whole seconds.
- For B3 (5.7): hide the Node warning with `--disable-warning=MODULE_TYPELESS_PACKAGE_JSON`, as `npm run check:migrations` does. Do not add `"type": "module"` to `apps/api/package.json`.

**B2 (2026-12-26)** — report: `docs/reviews/section-05/B2-code-review.md`

- 5.3 done: `POST /api/payments/webhook` with a raw body parser, the checks before the database, log lines and the metric `payment_webhooks_total`. Tests: `payment-webhook.int-spec.ts`, `public-routes.spec.ts`.
- 5.4 done: processing in one transaction with all cases of §15.4, and `refundLatePayment()` in `orders`. Tests: `payment-webhook.int-spec.ts`, `order-status.int-spec.ts`, races P1 to P5 in `payments.race-spec.ts`.
- 5.5 done: the judges' flow from the eval hook to READY. Test: `payments.contract-spec.ts`, part of `npm run test:integration`.
- Decision (owner, 2026-12-26, while planning B2): `express` 5.2.1 is declared in `apps/api/package.json`, in the exact version of Nest, because `bootstrap.ts` imports the raw body parser from it. No new package is installed.
- Finding 1 (the notes did not record this decision): accepted, recorded above. No code change.
- Open check of the review (proof that the races find mistakes): done before the review, then undone. With `SELECT` then `INSERT` instead of `ON CONFLICT`, P1 fails. Without `FOR UPDATE` in `OrdersService.lock()`, P2, P3 and P4 fail. P5 passed in both cases: it checks the result, but does not prove that the lock is needed.
- When Nest is updated, update `express` to the version that Nest uses.
- For B3 (5.6): the answers of the webhook have the type `WebhookResponse`.
- For B4 (5.8): two sentences are outdated since B2: "Until payments are built …" in the status of the README, and "the webhook of Section 5 will call it" in `docs/walkthrough.md`.
- For Section 8: `WebhookService` ignores the change that `acceptPaid()` returns. Return it from the transaction, and publish it after the commit.

**B3 (2026-12-26)** — report: `docs/reviews/section-05/B3-code-review.md`

- 5.6 done: `POST /api/mock-provider/pay` signs an event for the customer's own order and sends it to our own webhook over HTTP. Tests: `mock-provider.int-spec.ts`; `public-routes.spec.ts` covers the new route without a change, because it reads all routes from `/docs-json`.
- 5.7 done: `npm run sign-webhook` with `--forge`, `--stale` and `--replay`; `npm run typecheck` and the lint also check `scripts/*.ts`. Tests: `sign-webhook.test.mjs`. `eslint.config.mjs` needed no change.
- Finding 1 (the script hid the reason of a connection error without a code): accepted, fixed with a test.
- For B4 (5.8): add `npm run sign-webhook` and the mock provider to the README, and the command to `CLAUDE.md`.
- For Section 10: new scripts in `scripts/*.ts` are type-checked automatically. They must not use syntax such as `enum`; the type check reports it.

**B4 (2026-12-26)** — report: `docs/reviews/section-05/B4-code-review.md`

- 5.8 done: the smoke check sends a forged webhook, pays its order and repeats the webhook; "Try the API" with a payment in the README, deployment guide, `CLAUDE.md` commands, ADR 0002, walkthrough notes. Tests: `smoke.test.mjs`; each new step is broken at least once, and the check must name it.
- Additions, approved with the batch plan: two rows in "Problems" of the deployment guide; the forged webhook has the same event id as the payment, so that a saved forged event would be found.
- Live, on commit `753b894` (B1 to B3): smoke check 7 of 7; `sign-webhook` without an option and with `--forge`, `--stale` and `--replay` as expected; the owner paid an order with `mock-provider/pay` in `/docs`, got 409 for the second click, and cancelled it (`REFUND_PENDING`).
- Coverage of `src/modules/payments/`: 99.2 % of statements, 82.3 % of branches, from the integration, race and contract tests alone. Decision (owner, 2026-12-26): the goal of 85 % means statements.
- Finding 1 (deployment guide: a wrong clock already stops the smoke check at the forged webhook): accepted, step name corrected.

**Section closed (2026-12-26)**

- Drift check (`docs/reviews/section-05/drift.md`): no mismatch with the brief. All 6 items accepted and fixed. No endpoint behaves differently: only documents and the descriptions in `/docs` changed.
- Live: smoke check 7 of 7 on `753b894` (B1 to B3). The new texts in `/docs` become visible with the next push; run the smoke check again after it.

**Design review (2026-12-26)** — reports: `docs/reviews/section-05/design-comprehension.md` (C) and `design-critic.md` (K). All decided by the owner. No finding contradicts the brief or a decision of §26.

- C1 (broken characters in events of an unknown type): accepted, only `id` and `type` are checked for them.
- C2 (`order_id` that is not a UUID): accepted, checked in `webhook.service.ts` before the query.
- C3, K3 (`refundLatePayment()`): guarded `UPDATE` and actor `system` accepted. A return value **rejected**, because the stream of a cancelled order is closed and Section 8 has nothing to publish.
- C4, K5 (413 and 415 in log and metric): text and test corrected. An error handler for them **rejected**, because the request log already shows path and status.
- C5, K6 (timeout of the mock provider): accepted, 20 s, and the message says that the result is unknown.
- C6 (when the metric counts): accepted, once after the transaction.
- C7, K8 (exact text of `t`, rounding of the time): accepted.
- C8, K9 (limits of the amount): accepted, they apply to the rounded paise. §15.4 is updated.
- C9 (mounting of the raw parser, missing body): accepted. Paths below the webhook need no rule; they get the normal 404.
- C10 (details of the script): accepted.
- C11 (incomplete file lists): accepted.
- K1 (deep nesting): accepted, at most 32 levels. Confirmed by a test: `class-transformer` fails at 5,000 levels.
- K2 (payment for an unknown order leaves no trace): accepted, log line `webhook.ignored` and separate results in the metric. §23 is updated.
- K4 (controlled tests for the order lock): accepted, one test per order of arrival.
- K7 (order id in capital letters): accepted, the mock provider uses the id of the loaded order.
