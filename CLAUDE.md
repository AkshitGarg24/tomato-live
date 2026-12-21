# CLAUDE.md — Tomato Live

This file is read automatically by Claude Code at the start of every session. Keep it short and accurate; details live in the docs below.

## What this project is

A competition entry: **Tomato Live**, a food-delivery **order dispatch and live tracking backend** (NestJS + TypeScript, Postgres, Redis), plus a moderate frontend. Judges test the deployed API with an automated test harness and a simulator (100 riders, 300 orders in 2 minutes, zero double assignment), then hold a code walkthrough. **Goal: win** — all mandatory, good-to-have and bonus features, built to production quality, with proof (tests, audit, load-test report).

## Source-of-truth documents (read before working on a section)

1. `docs/BRIEF.md` — the original competition brief. **Never edit.** Contract items in it are fixed.
2. `docs/TOMATO_LIVE_MASTER_PLAN.md` — our full design (architecture, data model, API contract, dispatch algorithm, decisions). It is long: **read the sections relevant to the current task**, not the whole file every time. Table of contents at the top.
3. `docs/PROGRESS.md` — **the roadmap**, current section, status, pending decisions, change log. **Read it at the start of every session; update it at the end.**

4. `docs/WORKFLOW.md` — **how** each section is built (steps, review levels, prompts, section-file template).
5. `docs/sections/NN-name.md` — the task checklist for each section, created at its start.

If code and the master plan disagree, stop and ask. If the plan must change, update the plan *and* record the change in `docs/PROGRESS.md`.

## How to work: follow `docs/WORKFLOW.md`

**Read `docs/WORKFLOW.md` at the start of every section.** Summary:
- **Track A (low risk — Sections 1, 2, 3, 12, 13):** plan mode writes `docs/sections/NN-name.md` → owner approves → each batch of 1–3 tasks built with `/egm:egm-lite`.
- **Track B (medium/high risk — Sections 4–11):** `/egm:egm-draft` writes `docs/sections/NN-name.md` → `/egm:egm-review` → `/egm:egm-resolve` (same session as the draft) → owner approves → each batch built with `/egm:egm-lite` (spec review skipped unless the batch changes the reviewed design).
- Every batch: tests green, Goldfish code review findings shown to the owner, commit, plain-language explanation. Every section: deploy and live check before marking done.
- The owner's copy-paste prompts are in `docs/WORKFLOW.md` §6.

## Working rules (important)

- **Do not assume. Ask.** If anything is unclear, ambiguous or not specified, ask the user before writing code. Pending decisions are listed in `docs/PROGRESS.md` — ask about the relevant ones at the **start** of the section that needs them.
- **One section at a time**, in the order in `docs/PROGRESS.md`. Never start a section while an earlier one is broken.
- **Plan first:** every section starts with a section plan in `docs/sections/` (WORKFLOW.md Step 1) and waits for the owner's approval.
- **The fixed contract is sacred:** exact paths, field names and shapes from `docs/BRIEF.md` (`/api/eval/actors`, `/api/riders/:id/offers` → `{"offers":[{"offer_id","order_id"}]}`, webhook signature format, secret `whsec_aiopen_r2_test`, order JSON with `id`, `status`, `total`). Never rename them.
- **Every feature ships with tests.** A section is done only when tests pass, it is deployed, and `docs/PROGRESS.md` is updated.
- **Explain as you go.** The user has ~3 months of NestJS internship experience and basic Docker knowledge, and must defend every line in the walkthrough. After each section, give a plain-language explanation (no analogies, simple direct language), how to run/verify it, and likely judge questions with answers. Explain new jargon the first time it appears.
- **Small, reviewable commits** with Conventional Commit messages (`feat(orders): ...`, `test(dispatch): ...`). Don't commit secrets or `.env`.
- Don't add libraries beyond the plan's stack without asking.

## Tech stack (fixed — see master plan §6)

- Node.js **26** (same in Docker image), TypeScript strict, **npm workspaces** (not pnpm/yarn)
- NestJS 11 (Express adapter), `class-validator` + `class-transformer`, `@nestjs/swagger` at `/docs`
- PostgreSQL 16 via **Drizzle ORM** + drizzle-kit migrations
- Redis 7 (`maxmemory-policy noeviction`) via `ioredis`; **BullMQ** (`@nestjs/bullmq`) for queues, delayed jobs and repeatable sweeper jobs (no `@nestjs/schedule`)
- JWT (`@nestjs/jwt`), argon2; `@nestjs/throttler` (Redis storage); `nestjs-pino`; `prom-client`; `helmet`
- OpenAI SDK (tool calling) with a deterministic fallback
- Jest + Supertest + Testcontainers
- Frontend later: React + Vite + TS + Tailwind + MapLibre, served by the same deployable
- Deploy: Docker image, two services from one image via `PROCESS_ROLE=api|worker|all`; hosting Railway Hobby plan (D30, decided)

## Independent reviews (Elephant-Goldfish plugin)

- Review levels are defined in `docs/WORKFLOW.md` §1 (Track A: egm-lite per batch; Track B: egm-draft → egm-review → egm-resolve for the section design, then egm-lite per batch).
- Before submission: `/egm:egm-drift-report`.
- Review findings are suggestions; the owner decides. Never accept a finding that contradicts `docs/BRIEF.md`.

## Core design rules (do not violate)

- **Postgres is the source of truth.** Correctness (no double assignment, no over-capacity, legal transitions, idempotency) is enforced by **DB constraints + conditional `UPDATE ... WHERE` in transactions**, not by app-level checks alone. Redis locks are optimisations only.
- **All expiry/time comparisons use the DB clock (`now()`)**, never `Date.now()` across processes.
- **No dispatch or slow work inside HTTP requests** — use the queue/worker.
- **Location pings never write to Postgres** (one Redis pipeline). Every valid ping is applied; no speed/timestamp filtering.
- **State changes write an `order_events` row in the same transaction** (timeline). Publishing to Redis and enqueueing jobs happen **after commit**; sweepers recover anything missed (no outbox relay).
- **Global lock order for orders/offers/riders: order → offer → rider**, through one helper; retry on deadlock (`40P01`). Offer inserts use `ON CONFLICT DO NOTHING RETURNING`.
- **Dispatch correctness never depends on Redis**: capacity and pending offers are checked in Postgres.
- **Don't add configuration switches to postpone a decision** — ask the owner and record the decision.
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
