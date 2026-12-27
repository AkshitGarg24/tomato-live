# ADR 0005: Customers follow an order with server-sent events

**Status:** accepted; written down on 2026-12-27 (Section 13)
**Master plan:** §14.1, decisions D7, D34

## Context

A customer must see status, position and ETA live. The data goes only from the server to the customer. The brief allows SSE or WebSocket.

## Decision

`GET /api/orders/:id/track` is an SSE stream. The id of a timeline event is the id of its row in `order_events`, so a client continues with `Last-Event-ID`. Processes tell each other about changes through Redis pub/sub. A location is sent on directly; every other message only starts a new reading of Postgres. Each stream also looks into Postgres every 30 s.

## Rejected alternatives

| Alternative | Why not |
|---|---|
| WebSocket | Works in both directions, which nobody needs here. Needs its own login, error format and way to continue |
| The client asks again and again | Slower, and many requests without news |
| Token in the URL, for the `EventSource` of browsers | URLs end up in logs |

## Consequences

- Browsers need `fetch` or a library, because `EventSource` cannot send the `Authorization` header.
- A lost message is repaired within 30 s, or when the client connects again.
- A deploy closes the streams, and the clients connect again.

## Proof

- `tracking.int-spec.ts`, `tracking.race-spec.ts` (T1 to T3).
- Load test: location to the customer in 171 ms (p95).
