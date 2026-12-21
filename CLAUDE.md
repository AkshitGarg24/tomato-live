# CLAUDE.md — Tomato Live

This file is read automatically by Claude Code at the start of every session. Keep it short and accurate; details live in the docs below.

## What this project is

A competition entry: **Tomato Live**, a food-delivery **order dispatch and live tracking backend** (NestJS + TypeScript, Postgres, Redis), plus a moderate frontend. Judges test the deployed API with an automated test harness and a simulator (100 riders, 300 orders in 2 minutes, zero double assignment), then hold a code walkthrough. **Goal: win** — all mandatory, good-to-have and bonus features, built to production quality, with proof (tests, audit, load-test report).

## Source-of-truth documents (read before working on a section)

1. `docs/BRIEF.md` — the original competition brief. **Never edit.** Contract items in it are fixed.
2. `docs/TOMATO_LIVE_MASTER_PLAN.md` — our full design (architecture, data model, API contract, dispatch algorithm, decisions). It is long: **read the sections relevant to the current task**, not the whole file every time. Table of contents at the top.
3. `docs/PROGRESS.md` — current section, status, pending decisions, change log. **Read it at the start of every session; update it at the end.**

If code and the master plan disagree, stop and ask. If the plan must change, update the plan *and* record the change in `docs/PROGRESS.md`.

## Working rules (important)

- **Do not assume. Ask.** If anything is unclear, ambiguous or not specified, ask the user before writing code. Pending decisions are listed in `docs/PROGRESS.md` — ask about the relevant ones at the **start** of the section that needs them.
- **One section at a time**, in the order in `docs/PROGRESS.md`. Never start a section while an earlier one is broken.
- **Plan first:** at the start of a section, present a short plan (files to create, what each does, tests to write) and wait for approval.
- **The fixed contract is sacred:** exact paths, field names and shapes from `docs/BRIEF.md` (`/api/eval/actors`, `/api/riders/:id/offers` → `{"offers":[{"offer_id","order_id"}]}`, webhook signature format, secret `whsec_aiopen_r2_test`, order JSON with `id`, `status`, `total`). Never rename them.
- **Every feature ships with tests.** A section is done only when tests pass, it is deployed, and `docs/PROGRESS.md` is updated.
- **Explain as you go.** The user has ~3 months of NestJS internship experience and basic Docker knowledge, and must defend every line in the walkthrough. After each section, give a plain-language explanation (no analogies, simple direct language), how to run/verify it, and likely judge questions with answers. Explain new jargon the first time it appears.
- **Small, reviewable commits** with Conventional Commit messages (`feat(orders): ...`, `test(dispatch): ...`). Don't commit secrets or `.env`.
- Don't add libraries beyond the plan's stack without asking.

## Tech stack (fixed — see master plan §6)

- Node.js **26** (same in Docker image), TypeScript strict, **npm workspaces** (not pnpm/yarn)
- NestJS (Express adapter), `class-validator` + `class-transformer`, `@nestjs/swagger` at `/docs`
- PostgreSQL 16 via **Drizzle ORM** + drizzle-kit migrations
- Redis 7 via `ioredis`; **BullMQ** (`@nestjs/bullmq`) queues; `@nestjs/schedule` sweepers
- JWT (`@nestjs/jwt`), argon2; `@nestjs/throttler` (Redis storage); `nestjs-pino`; `prom-client`; `helmet`
- OpenAI SDK (tool calling) with a deterministic fallback
- Jest + Supertest + Testcontainers
- Frontend later: React + Vite + TS + Tailwind + MapLibre, served by the same deployable
- Deploy: Docker image, two services from one image via `PROCESS_ROLE=api|worker|all`; hosting Railway (pending confirmation, D30)

## Core design rules (do not violate)

- **Postgres is the source of truth.** Correctness (no double assignment, no over-capacity, legal transitions, idempotency) is enforced by **DB constraints + conditional `UPDATE ... WHERE` in transactions**, not by app-level checks alone. Redis locks are optimisations only.
- **All expiry/time comparisons use the DB clock (`now()`)**, never `Date.now()` across processes.
- **No dispatch or slow work inside HTTP requests** — use the queue/worker.
- **Location pings never write to Postgres in the request path** (Redis pipeline; history batched).
- **State changes write an `order_events` row in the same transaction** (outbox).
- **One error format everywhere:** `{"error": {"code", "message", "details", "request_id", "timestamp"}}`.
- JSON fields are **snake_case**. Unknown request fields are stripped, not rejected.
- Webhook signature is verified on the **raw body**, constant-time compare, ±300 s timestamp window, event-id dedupe.

## Cross-platform rules (user is on macOS, moving to Windows + WSL2 soon)

- `.gitattributes` forces LF line endings; `.editorconfig` present.
- npm scripts must be cross-platform (use `cross-env`, Node-based scripts; no bash-only syntax like `VAR=x cmd` or `rm -rf`).
- File names lowercase kebab/dot style (`orders.service.ts`); imports must match file-name case exactly (production is Linux).
- `.nvmrc` + `engines` pin Node 26. `.env.example` lists every variable; real `.env` is never committed.

## Commands

(Fill in during Section 1.)

```
npm install
docker compose up -d        # postgres + redis
npm run dev                 # api + worker (PROCESS_ROLE=all)
npm test                    # unit
npm run test:integration    # needs Docker
```
