# Section 3 — Auth & roles, restaurants & menu, eval hook

**Track:** A   **Risk:** low (token guards and eval hook: medium)
**Master plan sections:** §4, §11.1–11.2, §11.11, §17.1–17.2 (plus §5.5 module rules, §8.3 Redis keys for rider positions)
**Status:** done

## Goal

Users can register, log in and call endpoints that their role allows. Restaurants have menus. The judges' harness can create riders, restaurants and customers with working tokens through `POST /api/eval/actors`, on the live deployment.

## Questions answered before starting

All answered by the owner on 2026-12-25.

- Q: How is the first admin created? → A: Optional `ADMIN_EMAIL` and `ADMIN_PASSWORD`; the migration command creates the admin if it is missing.
- Q: When is the demo data script built? → A: Section 12, when the frontend shows what it needs.
- Q: Upper and lower case in emails? → A: The API trims and lowercases them; a CHECK in Postgres guarantees lowercase.
- Q: Error for a duplicate email? → A: `409 EMAIL_TAKEN` (new code).
- Q: Error for a failed login? → A: `401 UNAUTHENTICATED`, the same for a wrong password and an unknown email.
- Q: Where is `GET /api/restaurants/:id/orders` built? → A: Section 4, in the `orders` module.
- Q: More than 500 actors of one type? → A: `400 VALIDATION_FAILED`.
- Q: Success status of `POST /api/eval/actors`? → A: `201`.

## Implementation choices (approved with this file)

**Package:** `@nestjs/jwt` 11 (public npm; already in the stack, §6). No other new package.

**Tokens and guards**
- Only HS256 is accepted when a token is checked. The guard makes no database query (§17.1), so a token stays valid until it expires, even if its user changes.
- `JwtAuthGuard` and `RolesGuard` are global. Without `@Public()`, an endpoint needs a token. Public: register, login, eval hook, `/health/*`, and `/metrics` (which keeps its own guard). `/docs` is not affected by guards.
- Order of checks: 401 (token) → 403 (role) → 400 (input) → 404 (not yours or missing).
- The request log line gets `user_id` and `role` (left over from Section 1).

**Passwords**
- argon2id with 19 MiB memory, 2 passes, 1 thread (OWASP minimum). The library's default of 64 MiB per login could fill the small Railway container when many users log in at once.
- 8–128 characters. A login with an unknown email, or for an eval user without a password, also does one hash check, so that response time does not reveal which emails exist.
- Login and register have no rate limit until Section 11 (§17.4).

**First admin**
- `migrate.js` creates the admin after the migrations. Both variables or neither must be set. An existing admin is left unchanged, so changing the variable does not change the password.
- If the email belongs to a user who is not an admin, the command fails with a clear message. It never promotes an existing account.
- On Railway the variables are set only on `api`. `worker` skips this step.

**Shapes the plan leaves open**
- `user`: `{ id, email, name, role, restaurant_id, created_at }`. `restaurant_id` is `null` for other roles.
- Restaurant list: `{ data: [{ id, name, lat, lng, is_open, avg_prep_minutes, distance_km }], next_cursor }`, nearest first, `limit` 20 by default and at most 100. Without `near`, it returns all restaurants in id order and `distance_km` is `null`.
- Menu: `{ restaurant_id, items: [{ id, name, price, is_available }] }`. New item: `{ name, price, is_available? }`, price in rupees with at most 2 decimals, stored in paise.
- `POST /api/admin/users`: `restaurant` is required for the role `restaurant`; `rider` is optional (capacity 2).

**Eval hook**
- A missing count is 0. `near` is required. `rider_capacity` is 1–5, default 2. Exact response keys from the brief, nothing added.
- `near.lat` must be within ±85, because Redis GEO stores no positions closer to the poles.
- All rows are created in one transaction with multi-row inserts. Rider positions go to Redis after the commit. If Redis fails, the caller gets an error and the created users stay unused.
- The `location` module starts here with one method that puts riders online (`geo:riders`, `riders:last_seen`, `rider:{id}:loc`). Section 6 adds pings and the offline sweeper. Until then riders never go offline.
- Emails are `eval-<uuid>@eval.invalid`, a domain that can never exist.

**Left to later sections**

| Item | Section |
|---|---|
| `GET /api/restaurants/:id/orders`; ownership of orders | 4 |
| Location pings, offline sweeper | 6 |
| Other admin endpoints (§11.13) | 10 |
| Rate limits | 11 |
| Demo data script | 12 |

## Tasks

| ID | Task | Plan § | Files | Test | Risk |
|---|---|---|---|---|---|
| 3.1 | Token service, `JwtAuthGuard`, `RolesGuard`, `@Public()`, `@Roles()`, `@CurrentUser()`; user id and role in logs; existing endpoints marked public | 4.1–4.3, 17.1 | `src/modules/auth/*`, `src/api.module.ts`, `src/health/*`, `src/common/{logger,metrics}/*` | `auth-guards.spec.ts`: missing, malformed, expired, wrongly signed and `alg: none` tokens → 401; wrong role → 403; public routes work; no token in the logs | medium |
| 3.2 | `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`; password hashing; migration for lowercase emails; `EMAIL_TAKEN` | 11.1, 17.1–17.2 | `src/modules/auth/*`, `src/common/errors/error-codes.ts`, `src/database/{schema,migrations}/*` | `auth.int-spec.ts`: full flow; email in other case logs in; duplicate and 10 parallel registrations → one 201, rest 409; same 401 for wrong password and unknown email; a `role` in the body is ignored; no password hash in any response | medium |
| 3.3 | Restaurant list by distance, menu, new menu item; shared helpers for id parameters, pagination and rupees ↔ paise | 11.2, 10.1, 10.6, 17.2 | `src/modules/restaurants/*`, `src/common/*` | `restaurants.int-spec.ts`: order and radius, every restaurant once across pages, bad `near`, malformed id → 400, foreign restaurant → 404, customer adds item → 403, admin allowed; `money.spec.ts` | low |
| 3.4 | `POST /api/admin/users` in one transaction, through the services of `auth`, `restaurants` and `riders` | 11.1, 5.5 | `src/modules/{admin,riders,restaurants,auth}/*` | `admin-users.int-spec.ts`: each role can log in afterwards with the right claims; missing `restaurant` → 400; failure leaves no half-created user; only admin | low |
| 3.5 | First admin in the migration command; two new variables | 24, 25.3 | `src/migrate.ts`, `src/common/config/app-config.ts`, `.env.example` | `migrate.int-spec.ts`: created once, second run and two parallel runs change nothing; not set → skipped; only one set → exit 1; email of a customer → exit 1; password never printed | medium |
| 3.6 | `POST /api/eval/actors`; `location` module with "put riders online" | 11.11, 8.3 | `src/modules/{eval,location}/*` | `eval-actors.int-spec.ts`: exact key sets from the brief; every token works for its role and id; distances within 2 and 3 km; riders in Redis; 5 menu items at ₹99–₹349; 500 of each works, 501 → 400; flag off → 404 `EVAL_DISABLED` | medium |
| 3.7 | Every `/api` route needs a token except the public list; smoke check for the eval hook; Railway variables; README, `docs/deployment.md` | 17.1, 25.3 | `test/integration/*`, `scripts/smoke.mjs`, `docs/deployment.md`, `README.md` | Test reads all routes from `/docs-json`; live checks below | low |

Paths starting with `src/` and `test/` are in `apps/api/`.

## Batches

- [x] **B1** — 3.1, 3.2: tokens and the endpoints that issue them. Neither can be tried without the other.
- [x] **B2** — 3.3, 3.4, 3.5: restaurants, and the two ways to create non-customer users. Admin user creation needs the restaurant service.
- [x] **B3** — 3.6: the judges' contract. Separate because every automated test starts with it.
- [x] **B4** — 3.7: delivery. Separate because it can fail for reasons outside the code, and it needs the owner's Railway account.

Before B4, a push to `main` already deploys B1–B3. This is safe: without the admin variables, the migration command skips that step.

## Live checks (B4)

The owner sets `ADMIN_EMAIL` and `ADMIN_PASSWORD` on `api` in Railway, never in chat or in the repository.

- `npm run smoke` passes. It now also creates one actor of each type and calls `GET /api/auth/me` with each token. Each run leaves three eval users in the live database.
- The admin can log in on the live URL.
- 100 riders, 20 restaurants and 100 customers in one call succeed; the response time is noted.
- The log of `api` contains no token and no password.

## Definition of done

- [x] All batch tests green, full suite green
- [x] Code review report saved in `docs/reviews/section-03/` and resolved for every batch
- [x] Deployed; live check passed
- [x] Drift check run and resolved
- [x] PROGRESS.md updated
- [x] Owner given explanation + judge questions

## Notes and review findings

(One line per completed task and per review finding accepted / rejected, with date.)

**B1 (2026-12-25)**
- ✅ 3.1 `TokenService`, global `JwtAuthGuard` and `RolesGuard`, `@Public()`, `@Roles()`, `@CurrentUser()`; `user_id` and `role` in the request log line; `/health/*` and `/metrics` marked public. Tests: `auth-guards.spec.ts`, `logger.spec.ts`.
- ✅ 3.2 `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`; argon2id passwords; `EMAIL_TAKEN`; migration `0004_lowercase_emails`. Tests: `auth.int-spec.ts`, `password.spec.ts`, `schema-actors.int-spec.ts`.
- Decisions (owner, 2026-12-25): a password of the wrong length at login gets 401, like any wrong password; `name` is trimmed, has 1–100 characters and no zero character; `me` returns 401 if the user no longer exists; `expires_in` is in seconds; passwords are not trimmed.
- Deviation: the parts that `common` and `health` also need are in `src/common/auth/`, because `common` must not import from `modules` (§5.5). `src/common/validation/` starts here instead of in B2.
- Addition: the values of a failed query, such as a password hash, are removed from the log, and more field names are masked. An error must be logged directly or as `err`.
- Exception to "401 → 403 → 400": a body that is not valid JSON or is too large gets 400 or 413 before the token check, because it is read before the guards run.
- Review finding 1 (an email with broken Unicode caused a 500): accepted, reproduced and fixed. Tests added for register and login.
- Review finding 2 (a failed query inside another error still put its values into the log): accepted, reproduced and fixed. Test added.
- Not checked: the "Authorize" button in `/docs` in a browser.
- For B2: use `@IsName()` for the names of restaurants and menu items. Create users with `PasswordService` and `ON CONFLICT DO NOTHING`, as in `AuthService.register`, so that the transaction of 3.4 is not aborted.
- For later: a new endpoint needs a token by default. Test controllers without a token need `@Public()`.

**B2 (2026-12-25)**
- ✅ 3.3 `GET /api/restaurants`, `GET /api/restaurants/:id/menu`, `POST /api/restaurants/:id/menu-items`; shared helpers `@IdParam()`, `PageQuery` and `toPage()`, `toPaise()` and `toRupees()`, `@IsPrice()`, `@IsLat()`, `@IsLng()`. Tests: `restaurants.int-spec.ts`, `money.spec.ts`.
- ✅ 3.4 `POST /api/admin/users` in one transaction; new modules `admin` and `riders`. Tests: `admin-users.int-spec.ts`.
- ✅ 3.5 First admin in the migration command; `ADMIN_EMAIL` and `ADMIN_PASSWORD`. Tests: `migrate.int-spec.ts`, `config.spec.ts`.
- Decisions (owner, 2026-12-25): `radius_km` is 5 by default and at most 50, and without `near` it is checked but not used; a restaurant created by an admin is open at once; `restaurant` and `rider` are ignored for a role that does not use them; a menu item costs at most ₹100,000; the menu is sorted by name; `POST menu-items` returns the item as in the menu; an unknown cursor gives an empty page; `distance_km` has 2 decimals; the first admin is named "Admin"; both admin variables are empty in `.env.example`.
- Deviation: `@IsPassword()` in `src/common/validation/` is used for registration and for `ADMIN_PASSWORD`. `normalizeEmail` moved there from `auth.dto.ts`.
- Review finding 1 (`"capacity": null` caused a 500): accepted, reproduced and fixed. Test added.
- For B3: `RestaurantsService.create` and `RidersService.create` insert one row each; the eval hook needs multi-row inserts. `near.lat` needs its own limit of ±85, because `@IsLat()` allows ±90.
- For B4: `migrate.js` prints extra log lines when the admin variables are set. Without them it prints one line, which `check-image.mjs` reads as JSON.
- For later: `@IsOptional()` also accepts `null`; use a default value instead where Postgres does not allow `null`. Section 4: `PageQuery` expects a sort order that ends with the id. Section 7: a restaurant may have a latitude up to ±90, but Redis GEO searches only up to about ±85.

**B3 (2026-12-25)**
- ✅ 3.6 `POST /api/eval/actors`; new modules `eval` and `location` (`putOnline()`). Tests: `eval-actors.int-spec.ts`, `random-point.spec.ts`.
- Decisions (owner, 2026-12-25): every eval restaurant has the same menu of 5 items (₹99, ₹179, ₹229, ₹299, ₹349); names are numbered in each call ("Eval Rider 1"); a new eval rider has no `speed` and `heading` in `rider:{id}:loc`; a Redis failure gives `500 INTERNAL_ERROR`; `ts` is in epoch milliseconds.
- Deviation: `auth`, `restaurants` and `riders` got methods that insert many rows, because each module writes its own tables (§5.5). `EARTH_RADIUS_KM` moved to `src/common/earth.ts`, and `@IsLat()` accepts another limit.
- Master plan §8.3 now names the eval hook as a writer of the rider keys, and the format of `ts`.
- Review finding 1 (after a partial Redis failure, riders without a usable token can look online): risk accepted by the owner, comment corrected. Dispatch could offer them an order for at most about 60 seconds.
- Measured on the Mac: 100 riders, 20 restaurants and 100 customers in 0.04 s; 500 of each in 0.17 s.
- Not checked: the endpoint in `/docs` in a browser.
- For Section 6: `speed` and `heading` can be missing. Until the offline sweeper exists, eval riders stay in Redis.
- For Section 7: riders put online by the eval hook must also trigger the rider-available matcher. All integration test files share one Redis, so tests that read all riders need a database number of their own.

**B4 (2026-12-25)**
- ✅ 3.7 Every documented route needs a token except the public list; smoke check for the eval hook; admin variables and live checks in `docs/deployment.md`; "Try the API" in the README. Tests: `public-routes.spec.ts`, `smoke.test.mjs`.
- Decisions (owner, 2026-12-25): test actors of the live checks are placed at latitude 0 and longitude 0, so that riders left online never get a real order; the route test is a unit test, because the token check answers before a store is used; the README gets a short usage part.
- Addition: the route test also covers `/health/*` and `/metrics`, and checks that `/docs` shows a padlock exactly on the routes that need a token. The smoke check hides tokens in its error messages.
- Review finding 1 (the smoke check passed if both ids were missing): accepted and fixed. Test added.
- Review finding 2 (a route hidden from the documentation is not tested): limitation accepted, comment added.
- Live checks passed on the version with B1–B3 (`5c9d7b9`): smoke check 6 of 6; 220 actors in one call: 201 in 0.60 s.
- Checked by the owner on Railway (2026-12-25): first admin created, admin login and "Authorize" in `/docs` work, no token and no password in the log of `api`.
- For later: a new public route must be added to the list in `public-routes.spec.ts` (Section 5: the payment webhook).

**Section closed (2026-12-25)**
- Drift check (`docs/reviews/section-03/drift.md`): no mismatch with the brief. All 10 items accepted and fixed. No endpoint behaves differently: only documents, a comment and the descriptions in `/docs` changed.
- Every endpoint lists its 400, 401 and 403 errors in `/docs`, and `public-routes.spec.ts` checks this. `@Roles()` documents the 403 itself. A new endpoint needs `@ApiNeedsToken()` and, if it has input, `@ApiInvalidInput()`.
- Live: commit `7aa6c53`, green CI, smoke check 6 of 6.
