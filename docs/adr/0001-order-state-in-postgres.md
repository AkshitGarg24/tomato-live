# ADR 0001: Order status and idempotency are enforced by Postgres

**Status:** accepted, 2026-12-26 (Section 4)
**Master plan:** §9.3, §9.5, §12.4, decisions D11, D13, D32

## Context

Several requests can change the same order at the same moment: the restaurant marks it READY while the customer cancels it, or a rider sends DELIVERED twice. A change also has side effects, such as releasing the rider, and these must happen exactly once.

Clients also repeat `POST /api/orders` when they get no answer. A repeated request with the same `Idempotency-Key` must not create a second order, even if the first request is still running.

The API can run in several processes, so a check in the memory of one process protects nothing.

## Decision

Postgres decides both.

**Status changes** run in one transaction:

1. `SELECT … FOR UPDATE` locks the order row. A second change of the same order waits here.
2. The change is checked against the transition table (`transitions.ts`) with the status that was read after the lock.
3. `UPDATE orders … WHERE id = … AND status = <old status>` writes it. This condition is a second protection, against future code that forgets the lock.
4. The side effects and the timeline event are written in the same transaction. Locks are always taken in the order order → offer → rider, so that two changes do not normally block each other. If Postgres still reports a deadlock, the transaction is repeated, up to 3 times.

**Idempotency:** the key has a primary key on `(user_id, key)`. The transaction that creates the order first inserts the key with `ON CONFLICT DO NOTHING`, and saves the response in the same row at the end. A parallel request with the same key waits at this `INSERT` until the first transaction ends. Then it finds the stored response, or creates the order itself if the first one failed.

## Rejected alternatives

| Alternative | Why not |
|---|---|
| Read the status, check it in the app, then write | Two requests can both read the old status and both pass the check. Both would then run the side effects |
| Only the conditional `UPDATE`, without the lock | Safe for the status alone. But the visibility check, the rider and the error message need the current order, and an `UPDATE` without a result does not say why it failed. The order would have to be read again |
| Lock in Redis | The lock can expire while the transaction still runs, and Redis can lose it in a restart. Correctness would depend on a second system |
| Idempotency keys in Redis | The key and the order cannot be saved together. A crash between the two leaves a key without an order, or an order without a key |
| `SERIALIZABLE` transactions | Also correct, but conflicts appear as errors that must be repeated, instead of short waits |

## Consequences

- A crash or error at any point leaves either the complete change or nothing.
- Changes of the same order run one after the other. Changes of different orders do not wait for the order lock of each other.
- A request waits at most 5 s for a lock and then gets `503 SERVICE_UNAVAILABLE`. Nothing was saved, so it can be repeated.
- Work inside the transaction must be short and must not do anything outside Postgres, because the transaction can be repeated. Queue jobs and live events come after the commit. If the process crashes between the two, sweepers find the missed jobs (D31, Section 7), and open tracking streams find the missed events within 30 s (Section 8).
- Redis can be down without an effect on orders.

## Proof

- Race tests R1 to R7 in `apps/api/test/races/orders.race-spec.ts`, 50 rounds each, against a real Postgres.
- `order-status.int-spec.ts`, `idempotency.int-spec.ts` and `transaction.int-spec.ts` in `apps/api/test/integration/`.
- The tests were checked by breaking the code. For example, R1 created 10 orders for one key when the key was only read first and inserted at the end.
