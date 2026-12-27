# Tomato Live

[![CI](https://github.com/AkshitGarg24/tomato-live/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/AkshitGarg24/tomato-live/actions/workflows/ci.yml)

**The backend of a food-delivery service: it finds the nearest free rider for each order within a second, never gives one order to two riders, and shows the customer the rider live on the way.**

|                       |                                                                                                                        |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| **Live dashboard**    | <https://api-production-30caa016.up.railway.app> ([test logins](#test-logins))                                         |
| **API documentation** | <https://api-production-30caa016.up.railway.app/docs>                                                                  |
| **Architecture**      | [ARCHITECTURE.md](ARCHITECTURE.md): diagrams, data model, trade-offs                                                   |
| **Proof**             | [Load test on the live server](docs/load-test-report.md): 100 riders, 300 orders in 2 minutes, zero double assignments |

![The dashboard with riders and open orders on a map of New Delhi](docs/images/dashboard.png)

Built with NestJS 11, TypeScript, PostgreSQL 16, Redis 7, BullMQ, Gemini, React and MapLibre. Runs on Railway as one Docker image in two roles, API and worker.

**Contents:** [Test logins](#test-logins) · [Feature status](#feature-status) · [Results](#results) · [How it works](#how-it-works) · [Three questions of the brief](#three-questions-of-the-brief) · [Setup](#setup) · [Environment variables](#environment-variables) · [API](#api) · [Tests](#tests) · [AI usage log](#ai-usage-log) · [Known limitations](#known-limitations) · [Documents](#documents)

## Test logins

For the live server. All four have the password `tomato-demo-2026`.

| Role       | Email                         | Where to log in                                                             | Can                                       |
| ---------- | ----------------------------- | --------------------------------------------------------------------------- | ----------------------------------------- |
| **Admin**  | `demo-admin@example.com`      | **[Dashboard](https://api-production-30caa016.up.railway.app)**, or the API | See riders, orders and the audit          |
| Customer   | `demo-customer@example.com`   | API only                                                                    | Order, pay, track, ask the AI support     |
| Restaurant | `demo-restaurant@example.com` | API only                                                                    | See its orders, mark them as READY        |
| Rider      | `demo-rider@example.com`      | API only                                                                    | Send locations, accept and deliver orders |

**The dashboard is only for the admin.** The other three roles have no screen, so the dashboard refuses them. To use them, open [`/docs`](https://api-production-30caa016.up.railway.app/docs), send `POST /api/auth/login`, copy the `token` from the answer, click **Authorize** and paste it. Automated tests need no login: `POST /api/eval/actors` returns ready-made tokens.

**See riders move.** Orders end after a few minutes, so usually the dashboard shows only delivered ones and an empty map. This starts 100 riders and 300 new orders in New Delhi, for about 3 to 5 minutes. Then reload the dashboard:

```bash
git clone https://github.com/AkshitGarg24/tomato-live.git
cd tomato-live
npm install
npm run eval-scenario -- https://api-production-30caa016.up.railway.app --skip-audit --near 28.6139,77.2090
```

## Feature status

|           | Requirement                                     | Status        | How it works, and where it is proven                                                                                                                                                                                       |
| --------- | ----------------------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **M1**    | Auth and roles                                  | ✅ Done       | JWT, four roles, checked input, one error format. An order of somebody else is a `404`, so its existence stays secret. Tests: `auth`, `public-routes`                                                                      |
| **M2**    | Order state machine, idempotent creation        | ✅ Done       | One [table of allowed changes](apps/api/src/modules/orders/transitions.ts). The key and the order are saved in one transaction. Tests: all 144 combinations of status and role; 20 equal requests at once create one order |
| **M3**    | Rider locations                                 | ✅ Done       | Redis GEO, no write to Postgres. Silent for 60 s means offline. Tests: `location`, `nearby-riders`, `offline-sweeper`                                                                                                      |
| **M4**    | Dispatch                                        | ✅ Done       | Queue and worker, nearest rider within 2, 4, then 7 km, 30 s to accept, then the next rider. Tests: races below, [load test](docs/load-test-report.md)                                                                     |
| **M5**    | Live tracking with ETA                          | ✅ Done       | Server-sent events with status, location and ETA. Continues after a lost connection. How exact the ETA is was not measured. Tests: `tracking`                                                                              |
| **M6**    | Payments                                        | ✅ Done       | Signed webhook on the raw bytes. Forged or old: `400`. Repeated: `409`. Only a payment accepts an order. Tests: `payment-webhook`, `payments.race-spec`                                                                    |
| **M7**    | AI support, delay reasons                       | ✅ Done       | Gemini gets the facts through tools, and our code checks its answer. Without Gemini, our own code answers. Rules in code find the reason for a delay. Tests: `support`, `delay-classifier`                                 |
| **G1**    | Tests for dispatch races                        | ✅ Done       | Real Postgres and Redis, most races repeated 50 times: [`dispatch.race-spec.ts`](apps/api/test/races/dispatch.race-spec.ts)                                                                                                |
| **G2**    | Simulator with 200 orders and 100 moving riders | ✅ Done       | `npm run eval-scenario -- <URL> --orders 200`. Riders move faster than real ones, so that a run takes only minutes                                                                                                         |
| **Bonus** | Rate limiting                                   | ✅ Done, live | Per user and endpoint, with `429` and `Retry-After`: [limits](docs/api-guide.md#rate-limits). Ask the AI support 11 times in a minute to see it                                                                            |
| **Bonus** | Batching two orders on one route                | ❌ Not built  | A rider can carry two orders, but we do not plan one route for them                                                                                                                                                        |
| **Bonus** | Surge-aware assignment                          | ❌ Not built  |                                                                                                                                                                                                                            |

**Also built:** a live dashboard, an [audit](apps/api/src/modules/admin/audit.service.ts) that checks ten rules in the database, a timeline of each order, metrics for Prometheus, and a check that tests a new deployment from the outside.

## Results

**Load test** of the final version on the live server, 2026-12-27: 100 riders and 300 orders in 2 minutes, with duplicate, forged and late requests in between.

|                                                                  | Target   | Measured   |
| ---------------------------------------------------------------- | -------- | ---------- |
| Orders with two riders, riders with too many orders, lost orders | 0        | **0**      |
| Answers 429 or 5xx                                               | 0        | **0**      |
| READY to the first offer, p95                                    | < 1 s    | **0.14 s** |
| READY to the assignment without the time of the rider, p95       | < 2 s    | **0.19 s** |
| Locations answered by the server within 50 ms                    | ≥ 95 %   | **96.8 %** |
| Location of the rider to the customer, with the network, p95     | < 500 ms | **171 ms** |

The audit of the live database was green. A harder run, in which nobody delivers and the riders fill up, was also correct, but answered only 93.6 % of the locations within 50 ms. All runs, also those that missed a target: [load-test report](docs/load-test-report.md).

**AI support** with the real `gemini-3.5-flash-lite`: 28 of 32 answers passed (87.5 %), below our target of 90 %. **No answer named a wrong status.** Three failures were outages of Google, where our own code answered correctly. The fourth was a true sentence that our test pattern forbids. [Details](docs/api-guide.md#ask-the-ai-support).

## How it works

```mermaid
flowchart LR
    U[Customer, restaurant,<br/>rider, admin] -->|HTTPS| API[API]
    P[Payment provider] -->|signed webhook| API
    API --> PG[(PostgreSQL<br/>decides)]
    API --> R[(Redis<br/>positions, queue,<br/>live messages)]
    R --> W[Worker<br/>finds riders]
    W --> PG
    API -->|location, status, ETA| U
```

1. A customer orders, and the payment provider confirms the payment with a signed webhook. Only then is the order accepted.
2. The restaurant marks it as READY. The API adds a job to a queue and answers at once.
3. The worker finds the nearest free rider and creates an offer for 30 seconds. Without an answer, the next rider gets it.
4. The rider accepts. One transaction in Postgres makes sure that nobody else can.
5. The rider sends a location every 5 seconds, and the customer sees it with a new ETA.

Data model, module structure, failures and trade-offs: [ARCHITECTURE.md](ARCHITECTURE.md).

## Three questions of the brief

**How do you prevent double assignment?** An accept is one Postgres transaction. It locks the order, then checks that the offer is open, its time is not over, and the order has no rider. Then it changes the offer, the order and the load of the rider together, or nothing. Below that, unique indexes allow only one accepted offer per order, and a `CHECK` limits the load of a rider. Redis only suggests who is near; it never decides. In the race test, 50 riders accept the same order at once, and exactly one gets it.

**What happens when a rider accepts after the timeout?** They get `409 OFFER_EXPIRED`, and nothing changes. The accept compares the end of the offer with the clock of the database. So it does not matter whether the job that ends the offer has already run.

**How do location writes scale?** A location never touches Postgres. It is one round trip to Redis, which replaces the old position, so the data grows with the number of riders and not of locations. More API servers can be added, and later one Redis per city, because an order never goes to a rider in another city.

More questions, with links to code and tests: [walkthrough notes](docs/walkthrough.md).

## Setup

You need Git, Node.js 26 and Docker ([macOS and Windows](docs/setup.md)).

```bash
git clone https://github.com/AkshitGarg24/tomato-live.git
cd tomato-live
npm install
cp .env.example .env
docker compose up -d --wait
npm run db:migrate
npm run build
npm run dev
```

`.env.example` works without changes. `docker compose` starts Postgres and Redis. `npm run build` is needed only for the dashboard.

| URL                                  | Shows                                                                                                |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| <http://localhost:3000>              | Dashboard. For a login, set `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.env` before `npm run db:migrate` |
| <http://localhost:3000/docs>         | API documentation (use Chrome: some browsers show an empty page over plain HTTP)                     |
| <http://localhost:3000/health/ready> | Whether Postgres and Redis are reachable                                                             |
| <http://localhost:3000/metrics>      | Prometheus metrics                                                                                   |

Next: [bring one order to the customer with `curl`](docs/api-guide.md). Deployment on Railway, step by step: [docs/deployment.md](docs/deployment.md).

## Environment variables

[`.env.example`](.env.example) lists all of them with comments. The app checks them at the start and names a wrong one.

| Variable                                         | Default                       | Meaning                                                                       |
| ------------------------------------------------ | ----------------------------- | ----------------------------------------------------------------------------- |
| `DATABASE_URL`, `REDIS_URL`                      | required                      | Postgres and Redis                                                            |
| `JWT_SECRET`                                     | required                      | Signs the tokens. The public value of `.env.example` is refused in production |
| `WEBHOOK_SECRET`                                 | required                      | `whsec_aiopen_r2_test`, given by the brief                                    |
| `EVAL_HOOKS_ENABLED`                             | off                           | `true` enables `POST /api/eval/actors` and the mock payment                   |
| `PROCESS_ROLE`                                   | `all`                         | `api`, `worker` or `all`                                                      |
| `NODE_ENV`, `PORT`                               | `development`, `3000`         |                                                                               |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`                  | none                          | The first admin, created by `npm run db:migrate`                              |
| `GEMINI_API_KEY`, `GEMINI_MODEL`                 | none, `gemini-3.5-flash-lite` | Without a key, our own code writes the support answers                        |
| `OFFER_TIMEOUT_SECONDS`, `RIDER_OFFLINE_SECONDS` | `30`, `60`                    | Time to accept, silence until a rider is offline                              |
| `DISPATCH_RADII_KM`                              | `2,4,7`                       | Search circles                                                                |
| `UNPAID_ORDER_TIMEOUT_MINUTES`                   | `15`                          | Then an unpaid order is cancelled                                             |
| `WEBHOOK_TOLERANCE_SECONDS`                      | `300`                         | Allowed age of a signature                                                    |
| `WORKER_CONCURRENCY`                             | `20`                          | Jobs at the same time per worker                                              |
| `JWT_EXPIRES_IN`                                 | `24h`                         | Lifetime of a token                                                           |
| `CORS_ORIGINS`, `METRICS_TOKEN`                  | none                          | Other sites that may call the API; protection of `/metrics`                   |

## API

All endpoints with fields, errors and examples: [`/docs`](https://api-production-30caa016.up.railway.app/docs). Those that the brief requires have exactly its names:

| Endpoint                                      | Who                         | Does                                                                                  |
| --------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------- |
| `POST /api/orders`                            | Customer                    | Creates an order. Repeating it with the same `Idempotency-Key` returns the same order |
| `GET /api/orders/:id`                         | Everybody involved          | The order with status, ETA and timeline                                               |
| `POST /api/orders/:id/status`                 | Depends on the status       | `READY`, `PICKED_UP`, `DELIVERED`, `CANCELLED`                                        |
| `GET /api/orders/:id/track`                   | Everybody involved          | Live stream (SSE), events below                                                       |
| `POST /api/riders/:id/location`               | Rider                       | Sends a location                                                                      |
| `GET /api/riders/:id/offers`                  | Rider                       | Open offers                                                                           |
| `POST /api/riders/:id/offers/:offerId/accept` | Rider                       | Accepts an offer                                                                      |
| `POST /api/payments/webhook`                  | Payment provider            | Signed payment event                                                                  |
| `POST /api/support/ask`                       | Customer, restaurant, admin | "Where is my order?"                                                                  |
| `POST /api/eval/actors`                       | Test harness                | Creates riders, restaurants and customers with tokens                                 |

Every error has the same form: `{"error": {"code", "message", "details", "request_id", "timestamp"}}`.

**Tracking events.** The token goes into the `Authorization` header. After a lost connection, send the last event id as `Last-Event-ID`.

| Event        | Sent                                                                                  |
| ------------ | ------------------------------------------------------------------------------------- |
| `snapshot`   | Once per connection: the whole order, and the location of the rider                   |
| `status`     | For each new status                                                                   |
| `dispatch`   | The search for a rider: an offer was made, declined or has expired, or nobody is free |
| `assignment` | A rider has accepted                                                                  |
| `location`   | For each location of the rider, with the new ETA                                      |
| `eta`        | The ETA has changed without a new location                                            |
| `delay`      | The order is late, or late for another reason: `reason_code`                          |
| `end`        | After DELIVERED or CANCELLED. Then the server closes the stream                       |

## Tests

|                                 | Number | Covers                                                                                          |
| ------------------------------- | ------ | ----------------------------------------------------------------------------------------------- |
| Unit                            | 1,130  | Rules without a database: status changes, signatures, ETA, delay reasons, check of AI answers   |
| Integration, races and contract | 889    | Every endpoint against real Postgres and Redis. The contract tests repeat the flow of the brief |
| Scripts                         | 50     | Smoke check, signing script, calculations of the load test                                      |

All passed on 2026-12-27. [CI](.github/workflows/ci.yml) runs them on every push, builds the Docker image and checks it. For important tests, we broke the code on purpose and saw them fail. The dashboard has no automated tests of its own; CI checks only that it is served.

| Command                                                        | Does                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`                                                  | Starts the app for development                                                                                                                                                                                                                                                                                          |
| `npm run dev:web`                                              | Starts the dashboard for development. Needs `npm run dev` for the API                                                                                                                                                                                                                                                   |
| `npm run lint`, `npm run format`, `npm run typecheck`          | Checks or formats the code                                                                                                                                                                                                                                                                                              |
| `npm test`                                                     | Unit tests, without Docker                                                                                                                                                                                                                                                                                              |
| `npm run test:integration`                                     | Tests with real Postgres and Redis containers. Not while `npm run dev` is running: both write to the same build folder                                                                                                                                                                                                  |
| `npm run db:migrate`                                           | Creates or updates the tables of the local database. Not while `npm run dev` is running                                                                                                                                                                                                                                 |
| `npm run db:generate -- --name <name>`                         | Writes a migration after a change in `apps/api/src/database/schema`. Read the SQL before you commit it                                                                                                                                                                                                                  |
| `npm run check:migrations`                                     | Checks that no migration is missing                                                                                                                                                                                                                                                                                     |
| `npm run evaluate:support`                                     | Asks the real Gemini the 32 questions of the evaluation. Needs `GEMINI_API_KEY` in `.env`, and uses up a large part of the free daily limit                                                                                                                                                                             |
| `npm run image:build`, then `npm run check:image`              | Builds the Docker image and checks it                                                                                                                                                                                                                                                                                   |
| `npm run smoke -- <URL>`                                       | Checks a running deployment. Each run leaves three test users, one delivered order, one cancelled order and two questions to the AI support                                                                                                                                                                             |
| `npm run create-demo-users -- <URL>`                           | Creates the [test logins](#test-logins) on a server. Needs `ADMIN_EMAIL` and `ADMIN_PASSWORD` in the environment                                                                                                                                                                                                        |
| `npm run eval-scenario -- <URL>`                               | Plays the judges' scenario: 100 riders and 300 orders in 2 minutes, with disturbances, then checks the result. Needs `ADMIN_EMAIL` and `ADMIN_PASSWORD` in the environment, or `--skip-audit`. `--no-delivery` lets the capacity run out. Each run takes up to 5 minutes and leaves about 220 test users and 300 orders |
| `npm run sign-webhook -- <URL> --order <id> --amount <rupees>` | Pays an order with a signed webhook. `--forge`, `--stale` and `--replay` show what the server rejects. The secret is `WEBHOOK_SECRET` from the environment, or the public value of the brief                                                                                                                            |

## AI usage log

This project was built by one person together with AI. This is who did what:

| Who              | Part                                                                                                                                                                                                                                                                        |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Akshit Garg**  | Chose the goal, the scope and the technologies. Decided the open questions, such as hosting, payment rules, limits, the AI provider, and what to leave out. Approved each section and rejected proposals that did not fit. Set up Railway and did checks on the live server |
| **Claude Code**  | Wrote code, tests and documents after these decisions, and ran the tests                                                                                                                                                                                                    |
| **claude.ai**    | Helped to plan, and to sort the findings of the plan review                                                                                                                                                                                                                 |
| **AI reviewers** | Reviewed designs and code until Section 9; the [reports](docs/reviews) show the findings and what was decided. After that, only a self-check, because of the deadline                                                                                                       |
| **Gemini**       | Part of the product: writes support answers, which our code checks                                                                                                                                                                                                          |

**How the work was controlled:** a written [workflow](docs/WORKFLOW.md) with a plan for each section, an owner who answers questions before code is written, tests that must fail when the code is broken, race tests, the audit, and the load test on the live server. Every decision and change is in the [progress log](docs/PROGRESS.md), and most commits by Claude Code name it as co-author.

**What AI got wrong, and how it was found:** the first version of the rate limits slowed locations down. The load test showed it (87 % within 50 ms instead of 97 %), and the high limits moved into memory.

## Known limitations

- **Not built:** batching, surge, screens for customers, restaurants and riders. Payments with a wrong amount and second payments are stored, but no page shows them.
- **Not measured:** how exact the ETA is. It uses the straight line, without traffic and real roads. The highest possible load was not searched either.
- **One** Postgres and **one** Redis, without a second copy.
- **Refunds and the payment provider** are mocked.

**Accepted risks of the judged server:** the brief publishes the webhook secret, so anybody can pay an order whose id they know. The test hook works without a login, as the brief requires. The demo admin is public, so anybody can cancel orders. A real server would have none of these.

## Documents

|                                                                                                                                    |                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| [ARCHITECTURE.md](ARCHITECTURE.md)                                                                                                 | Diagrams, data model, trade-offs, failures, scaling              |
| [Walkthrough notes](docs/walkthrough.md)                                                                                           | Answers to likely questions, with code and tests                 |
| [API guide](docs/api-guide.md)                                                                                                     | One order from start to end with `curl`; rate limits; AI support |
| [Load-test report](docs/load-test-report.md)                                                                                       | All numbers of all runs                                          |
| [Decision records](docs/adr)                                                                                                       | Why we chose something, and what we rejected                     |
| [Setup](docs/setup.md), [deployment](docs/deployment.md)                                                                           | macOS, Windows, Railway                                          |
| [Brief](docs/BRIEF.md), [master plan](docs/TOMATO_LIVE_MASTER_PLAN.md), [progress](docs/PROGRESS.md), [workflow](docs/WORKFLOW.md) | How the project was planned and built                            |

```text
apps/api      backend: src (modules, database, queue), test (unit, integration, races, contract)
apps/web      dashboard
scripts       load test, smoke check, signing script, checks for CI
docs          documents
```
