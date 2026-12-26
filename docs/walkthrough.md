# Walkthrough notes

Answers to likely questions, with links to the code and tests. Each section adds its part when it is built. The answers on double assignment, late accepts and location writes follow with Sections 6 and 7; their short versions are in the [master plan, §28](TOMATO_LIVE_MASTER_PLAN.md#28-walkthrough-preparation).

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

Before the commit, nothing is saved: no order, no event, no key, no change of the rider. After the commit, everything is saved. Work that follows the commit, such as starting dispatch, can be missed; the sweepers of Section 7 will find such orders.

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
