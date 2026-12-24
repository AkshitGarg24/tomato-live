# Drift report — 2026-12-24

Scope: Section 1 (Foundations), treated as the only section marked done. Working tree at `3765393` plus the uncommitted edits to `README.md`, `docs/PROGRESS.md`, `docs/deployment.md` and `docs/sections/01-foundations.md`.

## Contract mismatches (BRIEF.md)
- None. The only fixed contract item due in Section 1 is OpenAPI at `/docs`, and it is served. The brief's order, rider, payment, eval and support endpoints do not exist yet. The roadmap assigns them to Sections 3–9, so they are not counted as drift.

## Drift

1. **Doc:** `docs/TOMATO_LIVE_MASTER_PLAN.md` §25.4 Local  **Code:** `apps/api/src/database/connect-database.ts:36-46`, `apps/api/src/redis/connect-redis.ts:32-41`, `package.json:11-24`
   **Mismatch:** The plan starts the stores with `docker compose up -d`, without `--wait`. The app tries each store once and exits if it is not ready, so following the plan can fail on a first start. `README.md` and `CLAUDE.md` correctly use `--wait`. The same block also lists `npm run simulate`, which does not exist yet (Section 10) and is not marked as future.
   **Fix in:** doc. Add `--wait` and mark `simulate` as coming in Section 10.

2. **Doc:** `docs/TOMATO_LIVE_MASTER_PLAN.md` §25.3 Release process, steps 1–2  **Code:** `.github/workflows/ci.yml:53-56`; deployment described in `docs/deployment.md` ("New versions", step 2)
   **Mismatch:** The plan says that CI builds the image and that the platform deploys `api` and `worker` "from the same image". CI builds an image only to check it and never publishes it. Railway builds each service separately from the same commit and `Dockerfile`. The section file records this deviation (B6 notes), but the plan was not updated. The Goal in `docs/sections/01-foundations.md` has the same "from one Docker image" wording.
   **Fix in:** doc. The deployed behaviour is intended. Say "same commit and Dockerfile".

3. **Doc:** `docs/TOMATO_LIVE_MASTER_PLAN.md` §25.1 Requirements  **Code:** no repository code; compare `docs/deployment.md` steps 3–4
   **Mismatch:** The plan requires "Managed Postgres 16 and Redis 7". The deployment runs the official `postgres:16-bookworm` and `redis:7-bookworm` images as ordinary services with volumes, by owner decision of 2026-12-24. The deployment guide explicitly says not to use Railway's own database options.
   **Fix in:** doc. The decision is made, and "managed" would be wrong in a walkthrough.

4. **Doc:** OpenAPI document, `GET /health/ready` and `GET /metrics`  **Code:** `apps/api/src/health/health.controller.ts:21-33`, `apps/api/src/common/metrics/metrics.controller.ts:13-20`, `apps/api/src/common/metrics/metrics-token.guard.ts:18-19`
   **Mismatch:** The code returns 503 with `error.details.checks` for readiness, and 401 `UNAUTHENTICATED` for a wrong metrics token. The generated document lists only `200` and a generic `default` error for both. The 503 appears only in the summary text, `details.checks` is not described, and the 401 is not mentioned.
   **Fix in:** code. Add explicit 503 and 401 response decorators, because judges read `/docs`.

5. **Doc:** `docs/TOMATO_LIVE_MASTER_PLAN.md` §10.1, "Request id"  **Code:** `apps/api/src/common/request-id/request-id.middleware.ts:7-12`
   **Mismatch:** The plan says the id is "generated, or echoed from the request". The code echoes it only if it is 1–128 characters of letters, digits, `.`, `_` or `-`, and otherwise replaces it with a UUID. The section file states this rule; the plan does not.
   **Fix in:** doc. The code is the approved, safer behaviour.

6. **Doc:** `docs/TOMATO_LIVE_MASTER_PLAN.md` §5.2 Process modes  **Code:** `apps/api/src/app.module.ts:18-22`, `apps/api/src/main.ts:27-31`
   **Mismatch:** The plan says `worker` has the "same modules and services, no HTTP server". In the code, `worker` loads the shared parts (configuration, logger, stores) plus `WorkerModule`, and not `ApiModule`. Health and metrics therefore do not exist in the worker.
   **Fix in:** doc. The code's separation is deliberate, and the owner has to explain it.

7. **Doc:** `docs/TOMATO_LIVE_MASTER_PLAN.md` §7 Repository structure  **Code:** `apps/api/src/app.module.ts`, `apps/api/src/bootstrap.ts`, `apps/api/src/swagger.ts`, `scripts/smoke.mjs`, `scripts/check-image.mjs`, `scripts/check-registry.mjs`
   **Mismatch:** These files exist but are missing from the tree, as is `docs/deployment.md`. `app.module.ts` matters most, because it is the root module of every role. Planned files that do not exist yet are not counted.
   **Fix in:** doc. Add the missing entries.

8. **Doc:** `docs/TOMATO_LIVE_MASTER_PLAN.md` §6 (CI row) and `docs/sections/01-foundations.md` task 1.12  **Code:** `.github/workflows/ci.yml:30-56`
   **Mismatch:** CI also runs a formatting check and, after the build, `check:image`. Neither document's step list has them. The plan's row also omits the registry check.
   **Fix in:** doc. The code does more than documented.

9. **Doc:** `docs/TOMATO_LIVE_MASTER_PLAN.md` §17.1 and §24, `JWT_SECRET`  **Code:** `apps/api/src/common/config/app-config.ts:46-47`
   **Mismatch:** §17.1 requires "at least 32 random bytes" and §24 shows "64 random characters". The code checks only for at least 32 characters. The deployment guide's command creates 32 random bytes as 64 characters, so the guide itself satisfies the plan.
   **Fix in:** doc. State the enforced minimum (32 characters) and keep 32 random bytes as the recommendation.

10. **Doc:** `docs/sections/01-foundations.md`, "Supporting packages" (`cross-env`: "Cross-platform scripts")  **Code:** `package.json:26`
    **Mismatch:** `cross-env` is installed, but no npm script or `.mjs` file uses it.
    **Fix in:** code. Remove it until a script needs it, or note that it is reserved for later.

## Summary
There are no contract mismatches. The Section 1 code matches its section file, `README.md`, `docs/deployment.md` and `.env.example` closely; all 19 configuration variables agree between the code, `.env.example` and master plan §24. Most drift is in the master plan, which was not updated after later decisions. Items 1 to 4 are the most useful to fix before closing.

**What was checked:**
- Passed: `npm test` (95 API unit tests, 12 script tests), lint, formatting check, typecheck and registry check.
- The OpenAPI document was generated locally from the existing build in `apps/api/dist`, using fake stores.
- Not run: integration tests, Docker image build and image check.
- Not checked: the live URL and the Railway dashboard settings. Statements about them rely on the documentation.
- No project files were edited. One temporary script was written to the session scratchpad, outside the repository.
