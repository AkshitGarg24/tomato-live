# ADR 0003: Postgres decides which rider gets an order

**Status:** accepted, 2026-12-27 (Section 7)
**Master plan:** §12.3–12.7, decisions D5, D31, D32, D33

## Context

Many orders are READY at the same time, and several workers look for riders for them. Riders accept, decline or do not answer, while restaurants, customers and admins change the same orders. Two rules must always hold: an order never has two riders, and a rider never has more orders than their capacity.

The search for near riders uses Redis, because positions change every few seconds. The jobs are in Redis too. Redis can lose data in a restart, a job can run twice, and a process can crash at any point.

## Decision

**Redis suggests, Postgres decides.** The search result and the jobs can be old or missing. Every decision is checked again in a Postgres transaction.

**1. Every change of an offer or of the rider of an order starts with a lock on the order row** (`SELECT … FOR UPDATE`). This is true for creating, accepting, declining and expiring an offer, and for cancelling an order. Then the state and the time (`clock_timestamp()`) are read. Locks are always taken in the order order → offer → rider.

**2. An accept changes three rows in one transaction**, each with its condition:

| Row | Condition |
|---|---|
| Offer → ACCEPTED | It is PENDING, and `expires_at` is later than the time after the lock |
| Order gets the rider | `rider_id IS NULL` and the status is READY |
| Rider: `active_orders + 1` | `active_orders < capacity` |

If one of them changes no row, all are undone.

**3. Rules of the tables stop code with a mistake:**

- one PENDING and one ACCEPTED offer per order (partial unique indexes);
- one PENDING offer per rider (partial unique index);
- `CHECK` on `active_orders`, between 0 and the capacity.

**4. An offer is created with `INSERT … ON CONFLICT DO NOTHING`.** If the rider has just got another offer, no row comes back, and the next candidate is tried in the same transaction. Afterwards, a new statement checks the capacity again, because the `INSERT` can have waited for an accept of the same rider.

**5. Jobs are added after the commit.** If one is lost, a sweeper finds the work in Postgres. A job that runs twice does nothing the second time.

## Rejected alternatives

| Alternative | Why not |
|---|---|
| Lock in Redis for each order or rider | The lock can end while the transaction still runs, and Redis can lose it in a restart. Then two riders could get the order |
| Check in the app, then write | Two requests can both see that the order has no rider. We tried it: race D1c fails |
| Only the conditional `UPDATE`s, without the lock | Safe for the accept itself. But the reason of a refusal would have to be read afterwards, when it can have changed again. The lock also makes the time of the check the same for all rows |
| Only one worker, one order at a time | No races between workers, but accepts and cancellations still come through the API at the same time. One slow search would delay all orders |
| `SERIALIZABLE` transactions | Also correct, but under load many of them fail and must be repeated. The lock makes them wait for a moment instead |
| A plain `INSERT`, and catching the error of the unique index | The error ends the transaction in Postgres, so the next candidate would need a new one |
| Saving jobs in Postgres in the same transaction (outbox) | No job could be lost, but another process would have to move them to the queue. The sweepers are needed anyway, for jobs that fail (D31) |

## Consequences

- With Redis down, riders can still accept and decline. Only new offers wait.
- Changes of the same order run one after the other. Different orders do not wait for each other, except for a moment when they want the same rider.
- One rare deadlock is possible, between two dispatches that each deleted an offer for a full rider. Postgres ends one of them, and it is repeated.
- A rider gets one offer at a time, although they may have room for two orders. After an accept, the next offer comes at once if there is room.
- A lost job costs time: up to 10 s for an order, about 11 s for an expiry, and up to 60 s for an order that is READY for 2 minutes or longer.
- The rules of the tables do not catch code that sets `rider_id` without raising the counter. Only `accept()` sets it, and the audit of Section 10 counts again.

## Proof

- Races D1 to D5 and D9 to D15 in `apps/api/test/races/dispatch.race-spec.ts` against a real Postgres, 50 rounds each. D5 has 10 rounds per run with a real worker, and ran 50 more rounds before its batch was closed.
- D1c and D2 remove the unique indexes for PENDING offers first, so they test the accept alone.
- The tests were checked by breaking the code. Without the lock, checks and conditions on the order, D1c fails. Without the condition on the capacity, D2 fails. Without the checks of the time, D3 fails. Without the lock and `ON CONFLICT` in the dispatch, D4 and D14 fail. In the first two cases, the rules of the tables still refused the wrong rows.
- `apps/api/test/contract/dispatch.contract-spec.ts` runs the flow of the brief over HTTP with a separate worker, also with a rider who does not answer. `npm run smoke` runs the flow on the live server.
