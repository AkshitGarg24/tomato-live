# Progress Log

> Updated at the end of every work session (by Claude Code or by hand). This file is how the claude.ai chat and Claude Code stay in sync: paste or upload it into either one to share the current state.

## Current status

- **Current section:** 1 — Foundations (not started)
- **Live URL:** — (not deployed yet)
- **Last updated:** 2026-12-21

## Sections

| # | Section | Status |
|---|---|---|
| 1 | Foundations (structure, NestJS, Postgres + Redis, errors, logging, /docs, health, Docker, CI, first deploy) | ⬜ Not started |
| 2 | Database schema (tables, constraints, migrations) | ⬜ |
| 3 | Auth & roles + restaurants/menu + `POST /api/eval/actors` | ⬜ |
| 4 | Orders & state machine (idempotency, transitions, cancellation, outbox) | ⬜ |
| 5 | Payments (signed webhook, replay protection, mock provider) | ⬜ |
| 6 | Rider locations (Redis GEO, offline detection, history batching) | ⬜ |
| 7 | Dispatch (queue, worker, offers, expiry, accept/decline, race tests) | ⬜ |
| 8 | Live tracking & ETA (SSE) | ⬜ |
| 9 | AI support (OpenAI tools, fallback, delay classifier) | ⬜ |
| 10 | Simulator, load test, audit | ⬜ |
| 11 | Bonus: rate limiting, batching, surge | ⬜ |
| 12 | Frontend (ops dashboard, customer, restaurant, rider) | ⬜ |
| 13 | Polish (README, ADRs, walkthrough, final checks) | ⬜ |

Status legend: ⬜ not started · 🟨 in progress · ✅ done (tests green + deployed)

## Decisions

| ID | Topic | Status |
|---|---|---|
| D9 | Duplicate webhook event id → 200 "duplicate" vs 4xx | ❓ Pending — ask before Section 5 |
| D10 | Auto-accept order on payment success | ❓ Pending — ask before Section 4 |
| D13 | Idempotency-Key required vs optional | ❓ Pending — ask before Section 4 |
| D19 | Offline rider may accept an offer? | ❓ Pending — ask before Section 7 |
| D30 | Hosting = Railway Hobby | ❓ Recommended, awaiting confirmation — ask before deploy in Section 1 |
| All others (D1–D29) | As written in the master plan §27 | ✅ Accepted as default unless changed |

## Changes to the master plan

(Record any change here with date + reason, and update the plan itself.)

- 2026-12-21: Switched pnpm → npm workspaces; Node 22 → Node 26 (user's installed version).

## Session notes

(Newest first. What was done, what's next, open questions.)

- 2026-12-21: Planning finished in claude.ai. Next: Section 1.
