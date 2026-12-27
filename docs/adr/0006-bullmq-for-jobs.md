# ADR 0006: Background jobs run in BullMQ on Redis

**Status:** accepted; written down on 2026-12-27 (Section 13)
**Master plan:** §12.3, §12.7, decision D33

## Context

Dispatch must not run in the HTTP request. We need normal jobs (dispatch), delayed jobs (end of an offer after 30 s) and repeating jobs (sweepers) that run once, also with several workers.

## Decision

BullMQ on the same Redis that has the positions. A deduplication id per order keeps one order from being dispatched by two jobs at once. The worker registers its repeating jobs at the start and after each reconnect.

## Rejected alternatives

| Alternative | Why not |
|---|---|
| Kafka | Far too large for 50,000 orders a day, and has no delayed jobs |
| A queue in Postgres | Would work, but more load on the most important database. We need Redis anyway |
| Timers in the process | Lost in a crash, and run twice with two workers |

## Consequences

- Redis must run with `noeviction`, otherwise it could delete jobs.
- If Redis loses its data, jobs are gone. Sweepers find the work again in Postgres.
- A job can run twice, so each step checks the state after the lock.

## Proof

- `jobs.int-spec.ts`, `dispatch-sweepers.int-spec.ts`, race D5 with a real worker.
