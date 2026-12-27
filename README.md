# Tomato Live

[![CI](https://github.com/AkshitGarg24/tomato-live/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/AkshitGarg24/tomato-live/actions/workflows/ci.yml)

Order dispatch and live tracking backend for food delivery, built with NestJS, PostgreSQL and Redis.

**Status:** in development. The foundations (configuration, logging, error format, health checks, metrics, Docker image, CI, deployment), the database schema, login and roles, restaurants and menus, the test hook that creates actors, orders with their status changes, payments through a signed webhook, rider locations, dispatch, live tracking with an ETA, and the AI support with the reasons for late orders are done. So are the audit and the load test with the judges' scenario; see the [roadmap](docs/PROGRESS.md).

**Live URL:** <https://api-production-30caa016.up.railway.app> ([API documentation](https://api-production-30caa016.up.railway.app/docs))

## Run it locally

You need Git, Node.js 26 and Docker. Set them up first: [macOS](#macos) or [Windows](#windows-with-wsl2).

```bash
git clone https://github.com/AkshitGarg24/tomato-live.git
cd tomato-live
npm install
cp .env.example .env
docker compose up -d --wait
npm run db:migrate
npm run dev
```

`docker compose` starts Postgres and Redis and waits until both are ready. `npm run db:migrate` creates or updates the tables; repeat it after pulling new migrations. `npm run dev` starts the API and the worker in one process and restarts them when the code changes.

| URL                                  | Shows                                                                            |
| ------------------------------------ | -------------------------------------------------------------------------------- |
| <http://localhost:3000/docs>         | API documentation (use Chrome: some browsers show an empty page over plain HTTP) |
| <http://localhost:3000/health/ready> | Whether Postgres and Redis are reachable                                         |
| <http://localhost:3000/metrics>      | Prometheus metrics                                                               |

`docker compose down` stops Postgres and Redis. The Postgres data is kept.

## Try the API

Almost every endpoint needs an access token. The quickest way to get some is the test hook, which works while `EVAL_HOOKS_ENABLED` is `true`, as in `.env.example`:

```bash
curl -X POST http://localhost:3000/api/eval/actors \
  -H 'Content-Type: application/json' \
  -d '{"riders": 1, "restaurants": 1, "customers": 1, "near": {"lat": 12.97, "lng": 77.59}}'
```

It creates a rider, a restaurant with a menu, and a customer, each with an `id` and a `token`. Send a token as `Authorization: Bearer <token>`. In `/docs`, click **Authorize** and paste the token without `Bearer`; `GET /api/auth/me` then shows whose token it is.

To order something, copy the `id` of the restaurant and the `token` of the customer from that response, and read the menu:

```bash
RESTAURANT_ID='<id of the restaurant>'
TOKEN='<token of the customer>'
curl http://localhost:3000/api/restaurants/$RESTAURANT_ID/menu -H "Authorization: Bearer $TOKEN"
```

Copy the `id` of an item, and create an order:

```bash
ITEM_ID='<id of the item>'
curl -i -X POST http://localhost:3000/api/orders \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: my-first-order' \
  -d "{\"restaurant_id\": \"$RESTAURANT_ID\", \"items\": [{\"menu_item_id\": \"$ITEM_ID\", \"quantity\": 2}]}"
```

Without a `delivery` position, the order goes to the default position of the customer. Send the same request again: the response has the same order and the header `Idempotent-Replayed: true`.

Only a payment accepts the order. The payment provider reports it with a signed webhook, and `npm run sign-webhook` plays the provider. First send two webhooks that the server must reject, one with a wrong signature and one that is 10 minutes old. Then send a valid one twice: the first pays the order, the second gets `409 DUPLICATE_EVENT`.

```bash
ORDER_ID='<id of the order>'
TOTAL='<total of the order>'
npm run sign-webhook -- http://localhost:3000 --order $ORDER_ID --amount $TOTAL --forge
npm run sign-webhook -- http://localhost:3000 --order $ORDER_ID --amount $TOTAL --stale
npm run sign-webhook -- http://localhost:3000 --order $ORDER_ID --amount $TOTAL --replay
```

Without a terminal, use `POST /api/mock-provider/pay` in `/docs` with the token of the customer: it signs a payment for the order and sends it to the same webhook. It works only while `EVAL_HOOKS_ENABLED` is `true`.

`GET /api/orders/{id}` now shows the status `ACCEPTED`. The next steps bring the order to the customer, who can watch them live. Open a second terminal, set `ORDER_ID` and `TOKEN` there too, and leave this command running:

```bash
curl -N http://localhost:3000/api/orders/$ORDER_ID/track -H "Authorization: Bearer $TOKEN"
```

It is a stream of server-sent events (SSE). Without `-N`, `curl` would hold the events back.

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

Each event has an `id`. To get everything that happened after a lost connection, open the stream again with the last `id` in the header `Last-Event-ID: <id>`. The missed events come first, then a new `snapshot`. Most SSE libraries do this by themselves. They also connect again after the last event, so a client must close its stream when it gets `end`. The token goes only into the `Authorization` header, never into the URL. The `EventSource` of browsers cannot send this header; use `fetch` or a library there.

Back in the first terminal, copy the `token` of the restaurant, and the `id` and the `token` of the rider, from the first response:

```bash
RESTAURANT_TOKEN='<token of the restaurant>'
RIDER_ID='<id of the rider>'
RIDER_TOKEN='<token of the rider>'
```

A rider sends their location every 5 seconds. Only riders whose last location is less than 60 seconds old get offers, so send one location, and mark the order as READY right after it:

```bash
curl -X POST http://localhost:3000/api/riders/$RIDER_ID/location \
  -H "Authorization: Bearer $RIDER_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"lat": 12.971, "lng": 77.591}'
curl -X POST http://localhost:3000/api/orders/$ORDER_ID/status \
  -H "Authorization: Bearer $RESTAURANT_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"status": "READY"}'
```

The worker now offers the order to the nearest free rider. Read the offers of the rider, and accept the offer within 30 seconds:

```bash
curl http://localhost:3000/api/riders/$RIDER_ID/offers -H "Authorization: Bearer $RIDER_TOKEN"
OFFER_ID='<offer_id from the response>'
curl -X POST http://localhost:3000/api/riders/$RIDER_ID/offers/$OFFER_ID/accept \
  -H "Authorization: Bearer $RIDER_TOKEN"
```

After 30 seconds, the accept gets `409 OFFER_EXPIRED`, and the order goes to the next rider. If there is no other rider, the same one gets a new offer after about 10 to 20 seconds, or up to about a minute once the order has been READY for 2 minutes. They must be online for this: send another location, and read the offers again.

After the accept, every new location of the rider appears in the stream. Send one with other coordinates to try it.

The rider picks up the order and delivers it:

```bash
for STATUS in PICKED_UP DELIVERED; do
  curl -X POST http://localhost:3000/api/orders/$ORDER_ID/status \
    -H "Authorization: Bearer $RIDER_TOKEN" \
    -H 'Content-Type: application/json' \
    -d "{\"status\": \"$STATUS\"}"
done
```

<http://localhost:3000/metrics> shows the time from READY to the accept (`dispatch_time_to_assign_seconds`), the offers by status (`dispatch_offers`), the waiting jobs (`queue_jobs`) and the riders who are online (`riders_online`). If the rider sends no more locations, they go offline after 60 seconds: the log of `npm run dev` shows `riders.offline` with their id. The next location brings them back.

A customer can cancel an order until it is READY. To try it, create another order with a new `Idempotency-Key`, copy its `id` to `ORDER_ID`, and cancel it. If you pay it first, its `payment_status` becomes `REFUND_PENDING`, and the worker marks it as `REFUNDED` within an hour:

```bash
curl -X POST http://localhost:3000/api/orders/$ORDER_ID/status \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"status": "CANCELLED"}'
```

### Rate limits

Every user can send a limited number of requests per minute to each endpoint. The answer shows it in the headers `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset`. Above the limit, it is `429 RATE_LIMITED`, with the seconds to wait in `Retry-After`.

| Endpoint                                       | Requests per minute                          |
| ---------------------------------------------- | -------------------------------------------- |
| Orders, tracking, locations, offers            | 1,500 per user                               |
| `POST /api/support/ask`                        | 10 per user                                  |
| `POST /api/auth/login`                         | 10 per address and email                     |
| `POST /api/auth/register`                      | 5 per address                                |
| Payment webhook, `/api/eval/actors`, `/health` | not limited                                  |
| Everything else                                | 600 per user, or per address without a token |

To see it, ask the AI support 11 times within a minute.

### Ask the AI support

A customer can ask about their order at any time:

```bash
curl -X POST http://localhost:3000/api/support/ask \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"question": "Where is my order?"}'
```

Without an `order_id`, the question is about the newest order that has not ended, otherwise about the newest one. A restaurant can ask about its orders, and an admin about every order, but an admin must send the `order_id`.

| Field                    | Meaning                                                                                                   |
| ------------------------ | --------------------------------------------------------------------------------------------------------- |
| `answer`                 | One to three sentences in English                                                                         |
| `status`, `eta`, `delay` | Always from the database, never from the AI model. `delay.reason_code` says why the order is late         |
| `mode`                   | `llm`: the AI model wrote the answer. `fallback`: our own code did                                        |
| `fallback_reason`        | `NO_API_KEY`, `LLM_ERROR`, `GUARD_REJECTED` (the answer of the model did not fit the facts) or `NO_ORDER` |
| `sources`                | The tools whose data the answer uses                                                                      |

It works without any setup: our own code then writes the answers from the same facts. To let Gemini write them, create a key in [Google AI Studio](https://aistudio.google.com), set `GEMINI_API_KEY` in `.env`, and restart `npm run dev`.

**What Google gets:** the question as it was typed, and the facts about the order without ids, addresses, coordinates, notes and names of persons. In the free tier, Google uses this content for its products, and people may read it. So nobody should type personal data into a question. For users in the EU, the UK and Switzerland, Google's terms require the paid tier.

**Limits:** the free tier allows 15 requests per minute and 500 per day for the whole project, and a question needs 2 or 3. Above that, our own answers take over. The check of an answer finds a wrong status, wrong minutes, and a wrong "late" or "on time". It does not find a wrong reason in other words; `delay.reason_code` is still right then.

**Evaluation with the real model:** on 2026-12-27, `gemini-3.5-flash-lite` answered 32 questions, each asked once. **28 of 32 passed (87.5 %)**, which misses our target of 90 %. No answer named a wrong status. Three failures were questions that Gemini did not answer (twice a 503 of Google, once more than 8 seconds), so our own code answered them correctly. The fourth was a true sentence, "Your order has not been delivered", which the pattern of the scenario forbids. The median time was 3.3 seconds. An earlier run on the same day, before the last change of the prompt, passed 30 of 32.

`npm run evaluate:support` repeats it with your key. It asks each scenario 3 times, which takes about 26 minutes and about 210 requests.

Rules in our code, not the model, decide why an order is late. The worker checks all active orders every 30 seconds. An admin sees the late orders with their reasons in `GET /api/admin/delays`.

### Other ways to get a token

- **Own account:** `POST /api/auth/register` creates a customer and returns a token.
- **Admin:** set `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.env`, stop `npm run dev` and run `npm run db:migrate`. Then log in with `POST /api/auth/login`. An admin creates users of any role with `POST /api/admin/users`.

## Dashboard

Open the start page of the server, <http://localhost:3000> or the live URL, and log in as an admin ([how to create one](#other-ways-to-get-a-token)). It shows the riders and open orders on a live map, the numbers of the last 24 hours, the reasons for late orders, the result of the audit, and the timeline of an order. To see riders move, run the load test with `--near 28.6139,77.2090` at the same time.

Locally, build the page once with `npm run build`, or run `npm run dev:web` next to `npm run dev`.

## Load test

`npm run eval-scenario` plays the scenario of the judges against the live server: 100 riders and 300 orders in 2 minutes, with duplicate, forged and late requests. Result of 2026-12-27:

|                                                                  | Target   | Measured |
| ---------------------------------------------------------------- | -------- | -------- |
| Orders with two riders, riders with too many orders, lost orders | 0        | 0        |
| Answers 429 or 5xx                                               | 0        | 0        |
| READY to the first offer, p95                                    | < 1 s    | 0.14 s   |
| READY to the assignment without the time of the rider, p95       | < 2 s    | 0.19 s   |
| Locations answered by the server within 50 ms                    | ≥ 95 %   | 96.8 %   |
| Location to the customer with the network, p95                   | < 500 ms | 171 ms   |

The audit of the live database was green. A harder run, in which nobody delivers and the riders fill up, was also correct, but answered only 93.6 % of the locations within 50 ms. All numbers: [load-test report](docs/load-test-report.md).

To simulate 200 orders with 100 moving riders, use `npm run eval-scenario -- <URL> --orders 200`.

**Not measured or built:** the riders of the scenario ride faster than real ones, so it says nothing about how exact the ETA is. Payments with a wrong amount and second payments are stored, but no page shows them.

## Commands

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
| `npm run eval-scenario -- <URL>`                               | Plays the judges' scenario: 100 riders and 300 orders in 2 minutes, with disturbances, then checks the result. Needs `ADMIN_EMAIL` and `ADMIN_PASSWORD` in the environment, or `--skip-audit`. `--no-delivery` lets the capacity run out. Each run takes up to 5 minutes and leaves about 220 test users and 300 orders |
| `npm run sign-webhook -- <URL> --order <id> --amount <rupees>` | Pays an order with a signed webhook. `--forge`, `--stale` and `--replay` show what the server rejects. The secret is `WEBHOOK_SECRET` from the environment, or the public value of the brief                                                                                                                            |

## Setup by system

### macOS

1. Install Node.js 26, for example with [nvm](https://github.com/nvm-sh/nvm): `nvm install 26`.
2. Install a Docker engine. Docker Desktop needs no further setup. Colima also works:

```bash
brew install colima docker docker-compose
colima start
```

If `docker compose` is not found, follow the note that Homebrew prints after installing `docker-compose`.

**Colima only:** the integration tests start their own containers and must find Colima. Set this in your own shell, for example in `~/.zshrc`, not in the repository:

```bash
export DOCKER_HOST=unix://${HOME}/.colima/default/docker.sock
export TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=/var/run/docker.sock
export NODE_OPTIONS=--dns-result-order=ipv4first   # only if connections are refused: Colima has no IPv6
```

Colima can take a few seconds to forward the port of a new container, so a first connection may fail.

### Windows with WSL2

1. Install WSL2 with Ubuntu: `wsl --install` in PowerShell, then restart Windows.
2. Install Docker Desktop and enable its WSL integration for Ubuntu. Docker Engine inside Ubuntu also works.
3. Run everything else in the **Ubuntu** terminal, and install Node.js 26 there with nvm.
4. Clone the repository into the Linux file system, such as `~/tomato-live`, not under `/mnt/c`. Files under `/mnt/c` are slow, and `npm run dev` may not notice changes there.

### Separate Docker settings (optional)

If this computer also uses Docker for other work, such as with a private registry, give this project its own Docker settings folder:

```bash
export DOCKER_CONFIG=${HOME}/.docker-tomato-live
```

Nothing in the repository depends on this folder.

## Documentation

- [Competition brief](docs/BRIEF.md)
- [Design](docs/TOMATO_LIVE_MASTER_PLAN.md): architecture, data model, API, dispatch algorithm and decisions
- [Walkthrough notes](docs/walkthrough.md): answers to likely questions, with links to code and tests
- Decision records: [order status and idempotency in Postgres](docs/adr/0001-order-state-in-postgres.md), [duplicate webhooks](docs/adr/0002-webhook-duplicates.md), [dispatch safety in Postgres](docs/adr/0003-dispatch-safety-in-postgres.md)
- [Load-test report](docs/load-test-report.md)
- [Deployment](docs/deployment.md)
- [Roadmap and progress](docs/PROGRESS.md)
- [How each section is built and reviewed](docs/WORKFLOW.md)
