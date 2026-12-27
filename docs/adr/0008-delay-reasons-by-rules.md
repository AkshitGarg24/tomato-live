# ADR 0008: Rules in code find the reason for a delay

**Status:** accepted; written down on 2026-12-27 (Section 13)
**Master plan:** §16.4, decision D27

## Context

Ops needs a reason for each late order, and customers ask "why is it late?". The answer must be true and must be the same each time.

## Decision

A pure function checks fixed rules in a fixed order: first what is wrong now, such as a silent rider, otherwise the stage that lost the most time. A job runs it every 30 s for active orders and stores the reason. The AI model only writes a sentence about this reason.

## Rejected alternatives

| Alternative | Why not |
|---|---|
| The AI model chooses the reason | Can invent one, can change its mind, costs a request for each order, and does not work without the model |
| The reason is chosen by hand | Too slow for ops and for the question of the customer |

## Consequences

- Each reason can be tested and explained.
- A new reason needs new code.
- The stored reason can be up to 30 s old.

## Proof

- `delay-classifier.spec.ts`, `delays.int-spec.ts`, race S1.
