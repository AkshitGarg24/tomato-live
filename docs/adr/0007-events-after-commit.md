# ADR 0007: Jobs and messages are sent after the commit, and sweepers repair the rest

**Status:** accepted; written down on 2026-12-27 (Section 13)
**Master plan:** §5.4, §12.7, decision D31

## Context

A status change is saved in Postgres, but it must also start a job and a message in Redis. The two cannot be saved together. A crash between them must not leave an order behind.

## Decision

The change and its row in `order_events` are saved in one transaction. The job and the message follow after the commit, for at most 1 s. Sweepers look for missing work in Postgres: READY orders without a rider and an offer every 10 s (every 60 s if they are READY for 2 minutes or longer), and offers that are over every 10 s.

## Rejected alternatives

| Alternative | Why not |
|---|---|
| Send before the commit | A worker could start before the change is visible, or for a change that is undone |
| An outbox table with its own process | Guarantees the delivery, but is one more part to run and to watch. A delay of 10 s after a rare crash is acceptable |

## Consequences

- Normally there is no delay.
- After a crash, an order waits up to 10 s, or 60 s for older ones.
- Redis can be down without an effect on accepts and status changes.

## Proof

- "brings orders to a rider although no job was ever added" in `dispatch-sweepers.int-spec.ts`.
- "without Redis" in `rider-offers.int-spec.ts`.
