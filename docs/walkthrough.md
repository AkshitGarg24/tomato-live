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

Only through a successful payment. Before it, a restaurant that requests ACCEPTED gets `409 PAYMENT_REQUIRED`. The method [`acceptPaid()`](../apps/api/src/modules/orders/order-status.service.ts) exists; the webhook of Section 5 will call it.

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
