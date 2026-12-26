# ADR 0002: The event id in Postgres makes each webhook count once

**Status:** accepted, 2026-12-26 (Section 5)
**Master plan:** §15.2–15.4, §12.4, decisions D8, D9, D25, D26

## Context

A payment provider sends a webhook again when it gets no answer, and it can send the same one several times at once. An attacker who captures a webhook can also send it again. Its signature is still valid, because nothing in it was changed.

Each event must pay an order at most once. An event must also not be lost: if processing fails, the provider must be able to send it again.

The API can run in several processes, so a list of known events in the memory of one process protects nothing.

## Decision

**1. The event id is the primary key of `webhook_events`.** One transaction does everything:

1. `INSERT … ON CONFLICT DO NOTHING RETURNING id` saves the event id. If it returns no row, the event is a duplicate, and the answer is `409 DUPLICATE_EVENT`.
2. The order is locked, and its state decides what happens (§15.4).
3. The payment, the order and its timeline are written, and the event is marked as processed.

A parallel request with the same event id waits at step 1 until the first transaction ends. If that one commits, the second request gets the `409`. If it rolls back, the second request processes the event.

**2. A time window rejects old webhooks.** The signed text contains the time of the signature. If it differs from our time by more than 300 s, the answer is `400 SIGNATURE_EXPIRED`. This check and the signature check come before the transaction, so a forged request costs no query.

**3. A second payment is not a duplicate event.** If a new event id pays an order that is already paid, the payment is recorded as `DUPLICATE_PAYMENT` and the answer is `200`. The money has arrived, so it must be visible. The order does not change.

## Rejected alternatives

| Alternative | Why not |
|---|---|
| `SELECT` the event id, then `INSERT` it | Parallel requests can all find no row. We tried it: race P1 fails |
| Save the event in its own transaction, then process it | A crash between the two leaves an event that counts as processed, but no payment. The provider would get a `409` for a payment that we never recorded |
| Event ids in Redis | The id and the payment cannot be saved together, and Redis can lose data in a restart |
| Only the time window | The same webhook could be sent many times within 300 s |
| Save the event, answer at once, and process it in a queue | The answer could no longer say whether the order was paid. The transaction is short, so a queue would add a second place for failures without a benefit |
| `200` for a duplicate | Common among providers, because it ends their repetitions. The brief asks that replayed webhooks are rejected, and `409` shows this clearly (D9) |

## Consequences

- A crash or error at any point leaves either the complete payment or nothing. After a `400`, `500` or `503`, the same event can be sent again.
- An event counts as used even if it was ignored, for example because its order is unknown. A later payment of that order needs a new event.
- Only the id decides. The same id with other content is also a duplicate.
- Events are never deleted, so a duplicate is found at any time. The table grows by one small row per event.
- A provider that repeats after every answer other than 2xx would continue after a `409`. This changes nothing in our data. For such a provider, the answer would have to become `200`.
- A clock that is wrong by more than 5 minutes makes the server reject every webhook. The metric `payment_webhooks_total` shows this as `signature_expired`.

## Proof

- Race tests P1 (the same event 20 times at once) and P2 (10 events for one order) in `apps/api/test/races/payments.race-spec.ts`, 50 rounds each, against a real Postgres.
- `payment-webhook.int-spec.ts` in `apps/api/test/integration/`: an equal event waits, and is refused or processed depending on how the first transaction ends; a failure at the last write saves nothing.
- The contract test in `apps/api/test/contract/` and `npm run smoke` send a forged and a repeated webhook. Both calculate the signature without the code of the API.
