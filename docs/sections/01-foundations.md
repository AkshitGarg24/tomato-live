# Section 1 — Foundations

**Track:** A   **Risk:** low
**Master plan sections:** §5, §6, §7, §10.1–10.2, §23, §24, §25 (plus §17.3 headers and CORS, §11.14 platform endpoints)
**Status:** done (2026-12-24)

## Goal

A NestJS app that runs as `api`, `worker` or `all` from one `Dockerfile`, connects to Postgres and Redis, and has the shared error format, logging, `/docs`, health checks and metrics. It is tested in CI and live on Railway. It has no business features yet.

## Questions answered before starting

- Q: The laptop's global npm config points to a company registry. Override it with a project `.npmrc`? → A: Yes. Global config is not touched. (owner, 2026-12-22)
- Q: Is the repo-only Git identity `Akshit Garg <akshitgarg2412@gmail.com>` correct? → A: Yes. (owner, 2026-12-22)
- Q: Which Docker engine on this Mac? → A: Colima. Nothing in the repo may depend on it; Windows + WSL2 will use Docker Desktop or Docker Engine. (owner, 2026-12-22)
- Q: Error codes for 503 and 413? → A: Add `SERVICE_UNAVAILABLE` and `PAYLOAD_TOO_LARGE`. (owner, 2026-12-22)
- Q: Who sets up Railway? → A: The owner, in the dashboard, following written steps. (owner, 2026-12-22)
- Q: Which endpoint does Railway check? → A: `/health/live`. Startup fails if Postgres or Redis is unreachable, so a bad deploy is still blocked. (owner, 2026-12-22)
- Q: `JWT_SECRET` in `.env.example`? → A: A working placeholder for local use; startup fails if it is used with `NODE_ENV=production`. (owner, 2026-12-22)
- Q: `EVAL_HOOKS_ENABLED` in `.env.example`? → A: `true`. When the variable is not set, it is still `false`. (owner, 2026-12-22)
- Q: Default `PROCESS_ROLE`? → A: `all`. (owner, 2026-12-22)
- Q: (B3) What happens when Postgres or Redis is unreachable at startup? → A: One attempt per store, at most 5 s, then exit with a clear message. (owner, 2026-12-22)
- Q: (B3) What does `/health/ready` return? → A: The status of each store (`checks`), in both the 200 and the 503 response. (owner, 2026-12-22)
- Q: (B3) Time limits for later queries? → A: Postgres 10 s, Redis 5 s, fixed in code. Postgres also cancels a query itself after 8 s (review finding 1). (owner, 2026-12-22)
- Q: (B3) Who sets up Docker on this Mac? → A: The owner, with Claude's help. The project uses its own Docker config folder through `DOCKER_CONFIG`; nothing in the code refers to it. (owner, 2026-12-22)
- Q: (B4) What if an open request never finishes after `SIGTERM`? → A: After 15 s the app logs an error and exits with code 1. (owner, 2026-12-22)
- Q: (B6) Which Railway plan? → A: The free trial first, Hobby before the final load test and judging. Judging should finish within 30 days. (owner, 2026-12-24)
- Q: (B6) Which database images on Railway? → A: The official `postgres:16-bookworm` and `redis:7-bookworm`, as in local development and tests. (owner, 2026-12-24)
- Q: (B6) Protect `/metrics` with `METRICS_TOKEN` on Railway? → A: No, it stays open. (owner, 2026-12-24)

## Implementation choices (approved with this file)

**Versions**
- NestJS packages stay on major **11**. npm's `latest` is now 12, so versions are set explicitly.
- TypeScript **5.9.3**, the version NestJS CLI 11 uses. TypeScript 7 is not supported by `ts-jest` or `typescript-eslint`.
- Docker base image `node:26-bookworm-slim`.

**Supporting packages not named in the master plan**

| Package | Why |
|---|---|
| `pg` | Drizzle needs a Postgres driver |
| `pino`, `pino-http`, `pino-pretty` (dev) | Needed by `nestjs-pino`; readable local logs |
| `reflect-metadata`, `rxjs` | Required by NestJS |
| `eslint`, `typescript-eslint`, `prettier` | CI lint step |
| `ts-jest`, `@nestjs/testing`, `@nestjs/cli`, type packages | Build and tests |

`@nestjs/config` is not added: `class-validator` checks the variables and Node loads `.env` itself.

**Behaviour**
- An incoming `X-Request-Id` is reused only if it is at most 128 characters of letters, digits, `.`, `_` or `-`. Otherwise a new UUID is generated.
- Malformed JSON → `400 VALIDATION_FAILED` with the message "Request body is not valid JSON." and no `details.fields`. No separate code.
- Required variables: `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET` (at least 32 characters), `WEBHOOK_SECRET`. All others have defaults or are optional. `EVAL_HOOKS_ENABLED` defaults to `false`.

**Left to later sections**

| Item | Section |
|---|---|
| Tables, migrations, and the Railway pre-deploy migration step (§25.3 step 3) | 2 |
| JWT guards; user id and role in logs | 3 |
| Raw body for the webhook | 5 |
| BullMQ, job draining on shutdown | 7 (or the first section that needs a queue) |
| Closing SSE connections on shutdown | 8 |
| Domain metrics | With each feature |
| `apps/web` | 12 |

## Tasks

| ID | Task | Plan § | Files | Test | Risk |
|---|---|---|---|---|---|
| 1.1 | Repo setup. `.npmrc` is created **before any install**. npm workspaces, Node 26 pin, LF line endings, ignore rules (`.env`, `.DS_Store`); stop tracking `.DS_Store`. Script that fails if the lockfile contains a non-public registry URL | 6, 7 | `.npmrc`, `.nvmrc`, `.gitattributes`, `.editorconfig`, `.gitignore`, `package.json`, `package-lock.json`, `scripts/check-registry.mjs` | `npm config get registry` in the repo shows npmjs; script passes, and fails on a sample bad lockfile; `git config user.email` is the personal one | low |
| 1.2 | NestJS 11 skeleton: strict TypeScript, ESLint, Prettier, Jest (unit and integration configs). `argon2` hash/verify check on Node 26 | 6, 7 | `apps/api/{package.json,tsconfig*.json,nest-cli.json,jest*.config.*}`, `apps/api/src/{main,api.module}.ts`, `eslint.config.mjs`, `.prettierrc` | build, lint and typecheck pass; `argon2.spec.ts` | low |
| 1.3 | Typed configuration for all §24 variables. A missing or invalid variable stops startup with a message naming it, never printing its value | 24 | `apps/api/src/common/config/*`, `.env.example` | `config.spec.ts`: defaults, missing, invalid, number and list parsing, no secret in the message; `.env.example` lists every variable | low |
| 1.4 | Request id and JSON logs: method, path, status, duration, `request_id`. The path is logged without its query string, and the `Authorization` header is never logged | 10.1, 23 | `apps/api/src/common/{logger,request-id}/*` | `request-id.spec.ts`: generated, reused, unsafe value replaced; `logger.spec.ts`: a token in the header or the URL never appears in output | low |
| 1.5 | Global exception filter, `AppException`, error-code list, global `ValidationPipe` with `details.fields` | 10.1–10.4 | `apps/api/src/common/{errors,filters,pipes}/*` | `error-format.spec.ts` with a test-only controller: validation (nested field path), unknown field stripped, unknown route, malformed JSON → 400 `VALIDATION_FAILED`, large body → 413 `PAYLOAD_TOO_LARGE`, unsupported charset → 415 `UNSUPPORTED_MEDIA_TYPE`, at most 50 problems listed, crash → 500 with no stack in the response | medium |
| 1.6 | Swagger at `/docs` and `/docs-json` with the shared error schema; `helmet`; CORS allow-list | 6, 11.14, 17.3 | `apps/api/src/{bootstrap,swagger}.ts` | `platform.spec.ts`: both docs URLs → 200, security headers present, allowed and refused origins | low |
| 1.7 | `docker-compose.yml` (Postgres 16, Redis 7 with `noeviction`). Drizzle and ioredis providers; startup fails if either is unreachable; Redis version and eviction policy logged, warning if not `noeviction`. ioredis uses `family: 0` for Railway's private network. Testcontainers setup | 5.3, 6, 25.1, 25.4 | `docker-compose.yml`, `apps/api/src/{database,redis}/*`, `apps/api/test/integration/setup/*` | `providers.int-spec.ts`: query and ping work; wrong URL → clear startup failure within a time limit | medium |
| 1.8 | `GET /health/live` and `GET /health/ready`. Ready checks both stores with a short timeout and returns 503 `SERVICE_UNAVAILABLE`, naming the failed store | 11.14, 23 | `apps/api/src/health/*` | `health.int-spec.ts`: both up → 200; Redis stopped → ready 503 and live still 200; same for Postgres | low |
| 1.9 | Process modes: `api`, `worker` (no HTTP server), `all`. Clean shutdown on `SIGTERM`: stop accepting requests, finish open ones, close Postgres and Redis. Each process logs one startup line: role, `eval_hooks_enabled`, and `webhook_secret_sha256` (first 8 characters of the secret's SHA-256 hash), which shows the right value reached the process without printing a secret | 5.2, 25.3 | `apps/api/src/{main,worker.module}.ts` | `process-role.int-spec.ts` starts the built app as a child process: `worker` opens no port and stays running; each mode exits with code 0 on SIGTERM; an open request completes; the startup line shows the flag and hash, and never the secret itself | medium |
| 1.10 | `GET /metrics`: Node process metrics and request duration by route **template** (not the raw URL); optional `METRICS_TOKEN` | 11.14, 23, 24 | `apps/api/src/common/metrics/*` | `metrics.spec.ts`: histogram present, ids do not create new labels, wrong token → 401 when a token is set | low |
| 1.11 | Multi-stage Dockerfile: production dependencies only, non-root user, sets `NODE_ENV=production`, starts `node` directly so it receives `SIGTERM` | 6, 25 | `Dockerfile`, `.dockerignore` | Image starts as `api` and `worker` against compose; `/health/ready` → 200; `argon2` loads inside the image; no `.env` in the image | medium |
| 1.12 | GitHub Actions on push to `main` and on PRs: registry check → lint → format check → typecheck → unit → integration → image build → image check. `npm audit` (report only). Dependabot ignores **major** version updates for `@nestjs/*` and `typescript` (minor and patch updates still arrive), so it cannot propose NestJS 12 or TypeScript 6/7 | 6, 17.3 | `.github/workflows/ci.yml`, `.github/dependabot.yml` | Workflow green on GitHub; `dependabot.yml` has both `ignore` rules with `version-update:semver-major` | low |
| 1.13 | First Railway deploy. Written dashboard steps, smoke script for the live URL, README start (local setup for macOS and Windows + WSL2, CI badge). The macOS setup documents what Testcontainers needs with Colima (see below) | 25 | `docs/deployment.md`, `scripts/smoke.mjs`, `README.md` | Live checks listed below; `docs/deployment.md` contains the uptime-monitor note; searching the repo for "colima" finds it only in `README.md` and `docs/` | medium |

## Batches

- [x] **B1** — 1.1, 1.2, 1.3: the empty project. None is useful alone, and the registry must be correct before the first install. No Docker needed.
- [x] **B2** — 1.4, 1.5, 1.6: everything that shapes an HTTP response. Errors need the request id, and the docs need the error schema. No Docker needed.
- [x] **B3** — 1.7, 1.8: Postgres and Redis connections and the health checks that report them. First batch that needs Docker.
- [x] **B4** — 1.9, 1.10: how the process runs and is observed. Needs the connections from B3 to test clean shutdown.
- [x] **B5** — 1.11, 1.12: packaging and CI. Both build the same image, and CI runs all earlier tests.
- [x] **B6** — 1.13: separate because it can fail for reasons outside the code, and it needs the owner's Railway account.

## Testcontainers with Colima (README, macOS only)

Set in the developer's own shell, never in the repo:

```bash
export DOCKER_HOST=unix://${HOME}/.colima/default/docker.sock
export TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=/var/run/docker.sock
export NODE_OPTIONS=--dns-result-order=ipv4first   # only if connections are refused: Colima has no IPv6
```

The README also says that Colima can take a few seconds to forward a new container's port.

**Rule:** no code, test, npm script, `.env.example`, compose file or CI file mentions or depends on Colima. The test setup waits for both the port and the ready log message, which is correct on every Docker engine. CI runs the same tests on plain Docker, which proves it.

## Railway setup (B6; full steps go in `docs/deployment.md`)

- One project in **Singapore**, the closest listed region to India: Postgres 16, Redis 7, and services `api` and `worker`, both built from the GitHub repo's Dockerfile.
- Settings are entered in the dashboard. Railway's config files (`railway.json`) are deprecated, so none are added.
- `api`: `PROCESS_ROLE=api`, health check `/health/live`, public HTTPS domain. `worker`: `PROCESS_ROLE=worker`, no public domain, no HTTP health check.
- Both: "Wait for CI" on, 30 s draining time so `SIGTERM` can finish, sleeping when idle off, restart policy "always" (on the trial: "on failure", 10 restarts, because "always" needs a paid plan).
- Free trial first, Hobby before judging. After the upgrade: usage **email alert** at $10; no hard limit, because that could stop the services during judging. Hobby is $5/month including $5 of usage (checked 2026-12-24).
- **Set on both `api` and `worker`, exactly:** `EVAL_HOOKS_ENABLED=true` and `WEBHOOK_SECRET=whsec_aiopen_r2_test` (no quotes, no spaces). This secret is public in the brief, so it may appear in the docs.
- Also set on both: `NODE_ENV=production`. Without it the app assumes `development` and would accept the public `JWT_SECRET` placeholder. The Docker image sets it too (task 1.11).
- All other secrets, such as `JWT_SECRET`, are typed into Railway by the owner only, never pasted into chat or committed, and must be the same on both services.
- `docs/deployment.md` states: Railway checks only `/health/live`, so it does **not** notice a Postgres or Redis outage. The external uptime monitor must therefore check `/health/ready`, and alert on any response other than 200. (The monitor is switched on for judging, master plan §29.)
- Pushing to GitHub happens only after the owner agrees, using the personal GitHub account.

**Live checks**
- `scripts/smoke.mjs` passes against the live URL (`/health/live`, `/health/ready`, `/docs`, `/docs-json`, unknown route returns the standard error with a request id).
- `EVAL_HOOKS_ENABLED` and `WEBHOOK_SECRET` verified on **both** services: in each service's Variables tab, and in each service's startup log line, which must show `eval_hooks_enabled: true` and `webhook_secret_sha256: 3842e289`. The endpoints that use them are checked live when they exist: `/api/eval/actors` in Section 3, signed webhooks in Section 5.
- `worker` logs show it started and stays running.
- Logs show Redis 7 with `noeviction`; the Postgres version is 16.
- A redeploy shows a clean shutdown in the logs.

## Definition of done

- [x] All batch tests green, full suite green
- [x] Code review report saved in `docs/reviews/section-01/` and resolved for every batch
- [x] CI green on `main`
- [x] Deployed; live check passed
- [x] Drift check run (`docs/reviews/section-01/drift.md`) and resolved
- [x] `CLAUDE.md` Commands section filled in
- [x] PROGRESS.md updated, with the live URL
- [x] Owner given explanation + judge questions

## Notes and review findings

(One line per completed task and per review finding accepted / rejected, with date.)

**B1 (2026-12-22)**
- ✅ 1.1 Repo setup: public-registry `.npmrc`, npm workspaces, Node 26 pin, line-ending and ignore rules, `.DS_Store` untracked, lockfile check. Tests: `scripts/check-registry.test.mjs`.
- ✅ 1.2 NestJS 11 skeleton with strict TypeScript, ESLint, Prettier and two Jest configs. Test: `argon2.spec.ts`.
- ✅ 1.3 `AppConfig` with all 19 variables, checked at startup. Tests: `config.spec.ts`.
- Deviation: TypeScript 5.9.3 is pinned in the root `package.json` too; otherwise npm installs TypeScript 6 there and ESLint and `ts-jest` use it.
- Deviation: npm 12 blocks install scripts. `argon2` and `@parcel/watcher` (from Jest) are recorded as denied in `allowScripts`; both work without them.
- Review finding 1 (`NODE_ENV` can be forgotten on the deployment, so the JWT placeholder would be accepted): accepted. Added to task 1.11 and the Railway setup; to be done in B5 and B6.
- Review finding 2 (wrong Node version only warns): accepted. `engine-strict=true` in `.npmrc`.

**B2 (2026-12-22)**
- ✅ 1.4 Request id and one JSON log line per request, also for unreadable bodies. Tests: `request-id.spec.ts`, `logger.spec.ts`.
- ✅ 1.5 `AppException`, error-code list, global exception filter and `ValidationPipe`. Tests: `error-format.spec.ts`.
- ✅ 1.6 `/docs`, `/docs-json`, `helmet` defaults, CORS allow-list. Tests: `platform.spec.ts`.
- Deviation: tokens in URLs removed from the design (D34); 415 code and 50-problem limit added.
- Deviation: `@scarf/scarf` (usage statistics, from Swagger UI) is recorded as denied in `allowScripts`.
- Review finding 1 (a crash after the response started was logged as `info`): accepted, logged as `error`.
- Review finding 2 (such a response looked complete to the client): accepted, the connection is closed instead.
- Review finding 3 (`/docs` may be blank over plain HTTP in some browsers): rejected. `helmet` keeps its defaults; use Chrome locally.

**B3 (2026-12-22)**
- ✅ 1.7 `docker-compose.yml`; Postgres (Drizzle) and Redis (ioredis) connections with time limits; startup fails with a clear message; versions and eviction policy logged; Testcontainers setup. Tests: `providers.int-spec.ts`, `with-timeout.spec.ts`.
- ✅ 1.8 `/health/live` and `/health/ready`. Tests: `health.spec.ts`, `health.int-spec.ts` (outage and recovery of each store).
- Deviation: `main.ts` connects before Nest starts and passes the connections to the modules. Inside a provider, Nest would print a stack trace and exit before our message.
- Deviation: the Postgres version is logged too (needed for the B6 live check). Closing the connections is already done here; `SIGTERM` handling stays in 1.9.
- Deviation: `cpu-features`, `protobufjs` and `ssh2` (from Testcontainers) are recorded as denied in `allowScripts`.
- Review finding 1 (a client-side query timeout could leave a transaction open, and the next user of the connection could save its changes): accepted, reproduced and fixed with `statement_timeout` 8 s, below `query_timeout` 10 s. Test added.
- Review finding 2 (a Redis command that timed out during an outage was still sent after the reconnect): accepted, reproduced and fixed with `enableOfflineQueue: false`. Test added.
- Review finding 3 (`/health/ready` reports Postgres as down when all 10 connections are busy for more than 2 s): no code change. In Section 7, choose the pool size together with `WORKER_CONCURRENCY` (default 20).
- For B6: the README explains the optional `DOCKER_CONFIG` folder and `docker compose up -d --wait`.

**B4 (2026-12-22)**
- ✅ 1.9 Roles `api`, `worker` and `all`; clean shutdown on `SIGTERM` and Ctrl+C with a 15 s limit; one startup line with role, eval flag and secret hash. Tests: `process-role.int-spec.ts` (starts the built app as a child process).
- ✅ 1.10 `GET /metrics`: process metrics and request duration by route template, optional `METRICS_TOKEN` as a Bearer token. Tests: `metrics.spec.ts`.
- Deviation: new `app.module.ts` sets up configuration, logger and stores once for every role. Two copies would close the same Postgres pool twice in `all`.
- Deviation: `npm run test:integration` builds the app first and replaces `dist`. Don't run it while `npm run dev` is running.
- Review finding 1 (requests whose client gave up were not measured): accepted. They are counted with the status `aborted`. Test added.
- Review finding 2 (shutdown waited about 5 s for an unused connection, which could exceed the 15 s limit): accepted. `Connection: close` is now decided when the response is sent. Test added.
- Review finding 3 (`prom-client` is deprecated): accepted. Replaced by its successor `@prometheus-io/client`; master plan §6 updated.
- For B6: decide whether to set `METRICS_TOKEN` on Railway. The 30 s draining time is required: Railway's default is 0 s.
- For later: Section 3 keeps `/metrics` and `/health/*` outside the JWT guard. Section 7 decides how the metrics of a separate worker are exposed, because it has no port, and finishes running jobs within 15 s. Section 8 closes SSE streams at shutdown and keeps them out of the request-duration histogram.

**B5 (2026-12-23)**
- ✅ 1.11 Multi-stage `Dockerfile` (production packages only, user `node`, `NODE_ENV=production`, starts `node` directly) and an allow-list `.dockerignore`. Tests: `scripts/check-image.mjs` (7 checks), also tried against two images broken on purpose.
- ✅ 1.12 `ci.yml` and `dependabot.yml`. CI is green on GitHub for pull request #1 and on `main` (`3978600`), and both Dependabot update jobs succeeded.
- `npm audit` reports 19 moderate findings, all from `glob` and `minimatch` in development tools (Jest, NestJS CLI). Runtime packages: 0. Not fixed, because the proposed fix installs NestJS CLI 12.
- Decisions (owner, 2026-12-23): the image checks are a committed script that also runs in CI; Dependabot runs weekly, with minor and patch updates grouped, for npm and GitHub Actions.
- Deviation: `docker-compose.yml` has a fixed project name, because the image check uses its network. New scripts: `npm run image:build` and `npm run check:image`.
- Deviation: Dependabot also ignores major updates of `@types/node`, which must match Node 26.
- Review finding 1 (a waiting CI run on `main` could be cancelled by a newer push): accepted. Every commit on `main` has its own group.
- Review finding 2 (`docker stop --time` is an old option name): accepted, replaced by `-t`.
- For later: Section 12 must add `apps/web` to `.dockerignore` and the `Dockerfile`.

**B6 (2026-12-24)**
- ✅ 1.13 First Railway deploy at <https://api-production-30caa016.up.railway.app>, smoke script, step-by-step deployment guide, README. Tests: `scripts/smoke.test.mjs`.
- Live checks run from outside: smoke check 5 of 5; HTTPS (plain HTTP is redirected); security headers; our own `X-Request-Id` comes back unchanged through Railway's proxy; malformed JSON returns the standard error; `/docs` files load; `/metrics` shows Node 26 and about 104 MB of memory for `api`.
- Checks inside the dashboard (variables, startup lines of both services, database versions, `worker` running, clean shutdown) were done by the owner following `docs/deployment.md` step 8.
- The account has a Limited Trial (restricted outgoing connections). It does not affect Section 1; check OpenAI access at the start of Section 9.
- Deviation: Railway builds `api` and `worker` separately from the same commit, not one shared image.
- Review finding 1 (Railway might check health only during a deploy): rejected. Railway's documentation says that it keeps checking after the deploy and restarts a replica that repeatedly fails.
- Review finding 2 (the guide did not say how shared variables reach a service): accepted, reference lines added.
- Review finding 3 (`noeviction` has no effect without a memory limit): accepted, `--maxmemory 400mb` on Railway. Check the real use in the Section 10 load test.
- Review finding 4 (`CLAUDE.md` and `PROGRESS.md` still named only the Hobby plan): accepted, updated.
- Review finding 5 (README used `.nvmrc` before the clone): accepted, `nvm install 26`.
- For later: Railway closes an HTTP request after 15 minutes, or after 5 minutes without data. Section 8 needs regular messages on the SSE stream and clients that reconnect.

**Drift check (2026-12-24)** — report: `docs/reviews/section-01/drift.md`. No mismatch with the brief. All 10 items accepted and fixed:
- Items 1–3 and 5–9: master plan §5.2, §6, §7, §10.1, §17.1, §24, §25.1, §25.3, §25.4 and this file now describe what the code and the deployment do.
- Item 4: `/docs` shows the 503 of `/health/ready` and the 401 of `/metrics`, through the new decorator `ApiErrorResponse`. Later endpoints use it for their errors. Tests: `platform.spec.ts`.
- Item 10: `cross-env` removed, because no script used it. It is added again when a script needs it.
