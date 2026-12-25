# Drift report — 2026-12-25

Scope: Sections 1, 2 and 3 (Section 3 treated as done). Code: `main` at `222a7bc`, clean working tree. Paths are relative to `/Users/anjgarg/Desktop/Akshit/tomato-live/`. "Master plan" is `docs/TOMATO_LIVE_MASTER_PLAN.md`.

## Contract mismatches (BRIEF.md)
- None. `POST /api/eval/actors` has the exact path, request fields and response keys of the brief, and is controlled by an env flag. The roles, the single error format and `/docs` also match. The other contract endpoints belong to later sections and do not exist yet.

## Drift

1. **Doc:** OpenAPI document (`/docs-json`); master plan §29 ("`/docs` documents every endpoint, body, response and error"); `docs/sections/01-foundations.md`, "Drift check", item 4 ("Later endpoints use it for their errors")  **Code:** `apps/api/src/modules/restaurants/restaurants.controller.ts:30-62`, `apps/api/src/modules/admin/admin.controller.ts:16-24`, `apps/api/src/modules/eval/eval.controller.ts:17-25`, `apps/api/src/modules/auth/auth.controller.ts:21-53`
   **Mismatch:** Some errors that the endpoints return are covered only by the generic `default` response:
   - **401** is missing on the three restaurant endpoints and on `POST /api/admin/users`.
   - **403** is missing on `POST /api/admin/users` and `POST /api/restaurants/:id/menu-items`. I called both with a customer token and got `403 FORBIDDEN`.
   - **400** is missing on every endpoint that validates input, including the eval hook.
   - The 401 of `GET /api/auth/me` does not mention that the user may no longer exist (`auth.service.ts:82`).

   **Fix in:** code. `ApiErrorResponse` already exists for this, and the judges score API docs and errors.

2. **Doc:** `docs/sections/03-auth-eval.md`, B2 decisions ("`radius_km` … is ignored without `near`"); OpenAPI description "Only used together with "near""  **Code:** `apps/api/src/modules/restaurants/restaurants.dto.ts:45-54`
   **Mismatch:** Without `near` the value is not used, but it is still validated. `GET /api/restaurants?radius_km=100` returns `400 VALIDATION_FAILED`.
   **Fix in:** doc. Say "not used, but still validated". Rejecting an invalid value is reasonable.

3. **Doc:** Master plan §11.2  **Code:** `apps/api/src/modules/restaurants/restaurants.dto.ts:10,50-54`, `apps/api/src/common/validation/is-price.decorator.ts:4-5`, `apps/api/src/common/validation/is-name.decorator.ts:5`, `apps/api/src/modules/restaurants/restaurants.service.ts:48-53`
   **Mismatch:** The "full contract" omits rules that clients can notice. They are recorded only in the section file:
   - `radius_km` is above 0 and at most 50.
   - A price is ₹0.01 to ₹100,000.
   - Names have 1–100 characters. This also applies to the users in §11.1.
   - The menu is sorted by name.
   - An unknown cursor gives an empty page.

   **Fix in:** doc. The owner approved most of these on 2026-12-25; the contract section should list them.

4. **Doc:** Master plan §10.1, row "Auth" ("`Authorization: Bearer <JWT>` on every endpoint")  **Code:** `@Public()` in `auth.controller.ts:22,34`, `eval.controller.ts:12`, `apps/api/src/health/health.controller.ts:11`, `apps/api/src/common/metrics/metrics.controller.ts:12`
   **Mismatch:** Register, login, the eval hook, `/health/*` and `/metrics` need no user token. §11.1, §11.11 and the README say so, but §10.1 allows no exception.
   **Fix in:** doc. Add "except the public endpoints" and list them. The payment webhook joins them in Section 5.

5. **Doc:** OpenAPI, query parameters of `GET /api/restaurants`  **Code:** `restaurants.dto.ts:45-54`, `apps/api/src/common/pagination/page.ts:17-20`
   **Mismatch:** The document gives no lower limit for `radius_km`, but the code requires more than 0. It shows `cursor` as any text, but the code accepts only a UUID and otherwise returns 400.
   **Fix in:** code. Add an exclusive minimum of 0 and `format: 'uuid'` to the decorators.

6. **Doc:** Master plan §11.1, §11.11 and §17.1 (tokens last 24 h); OpenAPI, `ActorDto.token` ("valid for 24 hours")  **Code:** `apps/api/src/modules/auth/auth.module.ts:23`, `apps/api/src/modules/eval/eval.dto.ts:58`
   **Mismatch:** The lifetime comes from `JWT_EXPIRES_IN`; 24 h is only its default. With another value, the text in `/docs` is wrong.
   **Fix in:** doc and the Swagger text. Write "24 hours by default (`JWT_EXPIRES_IN`)".

7. **Doc:** Master plan §10.3, row 200 ("Reads, status changes, accepts, webhook processed")  **Code:** `auth.controller.ts:33`
   **Mismatch:** Login also returns 200. §11.1 is correct, but this table does not list it.
   **Fix in:** doc. Add "login".

8. **Doc:** `docs/sections/03-auth-eval.md`, "Eval hook" ("Until then riders never go offline")  **Code:** comment in `apps/api/src/modules/eval/eval.service.ts:36-39`
   **Mismatch:** The comment says that riders left after a Redis failure can look online "until they have been silent for 60 seconds". Nothing removes them yet, because the offline sweeper is built in Section 6. The section file is right.
   **Fix in:** code (comment only). Add "once the offline sweeper exists (Section 6)".

9. **Doc:** Master plan §7, repository tree, line `common/` ("errors, filters, pipes, guards, logger, request id, config")  **Code:** `apps/api/src/common/`, `apps/api/src/modules/auth/`
   **Mismatch:** `common/` has no guards folder. The global guards are in `modules/auth/`, and the metrics guard is in `common/metrics/`. The line also omits `auth`, `validation`, `pagination`, `metrics` and `shutdown`.
   **Fix in:** doc. Update the one line.

10. **Doc:** `docs/sections/02-database-schema.md`, "Left to later sections" (demo data script → Section 3)  **Code:** no such script exists in `scripts/` or `apps/api/`
    **Mismatch:** The script was moved to Section 12 (master plan §19.6, `docs/PROGRESS.md`, Section 3 file). The Section 2 file still names Section 3.
    **Fix in:** doc. Change the number, or leave it as history.

## Summary
The Section 3 code matches the brief and the approved design, including token rules, role checks, eval actors, first admin, lowercase emails and Redis keys. All ten items are small. Item 1 matters most, because `/docs` is part of the judged API and does not list several errors explicitly. No fix changes how an endpoint behaves: items 1 and 5 change Swagger decorators, item 8 changes a comment, and the rest are text.

**Environment variables:** `AppConfig`, `.env.example` and master plan §24 list the same variables. The settings for webhook tolerance, OpenAI, dispatch, offline riders, unpaid orders and worker concurrency are validated but not used yet. They belong to later sections, so I did not count them as drift.

**Checked by running:** `npm test` passes (24 script tests, 174 API unit tests). I also started the existing build in `apps/api/dist` with fake stores, read its `/docs-json`, and confirmed items 1, 2 and 5 and the `404 EVAL_DISABLED` answer.

**Checked by reading only:** the database schema, the migration program, the Dockerfile, CI, the smoke script and the deployment guide.

**Not checked:** integration tests, the Docker image, the live URL, and the Railway settings. The admin login and the log check on Railway are still marked open in `docs/sections/03-auth-eval.md` (B4 notes).

`docs/adr/` and `docs/walkthrough.md` do not exist yet, as planned.
