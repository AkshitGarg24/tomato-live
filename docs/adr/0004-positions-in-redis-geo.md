# ADR 0004: Live positions are only in Redis

**Status:** accepted; written down on 2026-12-27 (Section 13)
**Master plan:** §8.3, §13, decision D23

## Context

Each online rider sends a location every 5 seconds. Dispatch needs the nearest riders, and customers need the latest position. An old position has no value.

## Decision

A location is one Redis transaction, sent in one round trip: position (`GEOADD`), last-seen time, and the latest position with speed and heading. It never touches Postgres. `GEOSEARCH` finds the nearest riders. A rider who is silent for 60 s is offline: a sweeper removes them every 5 s, and the search checks the time itself.

## Rejected alternatives

| Alternative | Why not |
|---|---|
| PostGIS | Every location would be a write to disk, in the database that must stay fast for orders and payments |
| Positions in Redis and a history in Postgres | Nothing in the product needs a history |

## Consequences

- Losing Redis loses the positions. Each rider is back with the next location, within 5 s.
- There is no history of positions.
- Redis only suggests riders. Postgres checks capacity and open offers.

## Proof

- `location.int-spec.ts` (runs with a database that answers no query), `nearby-riders.int-spec.ts`, `location.race-spec.ts`.
- Load test: 96.8 % of the locations answered within 50 ms (`docs/load-test-report.md`).
