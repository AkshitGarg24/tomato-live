# Section 2 — Database schema

**Track:** A   **Risk:** low (offers and the migration command: medium)
**Master plan sections:** §8.1, §8.2 (plus §25.3 step 3 and §25.4). §8.3 (Redis keys) is built by the sections that use the keys.
**Status:** done

## Goal

All tables of master plan §8.2 exist, locally and on Railway, created by committed migrations that run before each new version starts. Tests prove that Postgres itself rejects invalid data, such as two accepted offers for one order. No endpoint uses the tables yet.

## Questions answered before starting

- Q: `POST /api/orders` accepts `delivery.address` and `notes`, but §8.2 has no column for them. Add them? → A: Yes, `orders.dropoff_address` and `orders.notes`, both nullable. (owner, 2026-12-24)
- Q: Add stricter constraints than §8.2 lists? → A: Yes, see "Additions to §8". (owner, 2026-12-24)
- Q: Add the missing indexes? → A: Yes, see "Additions to §8". (owner, 2026-12-24)
- Q: Can one owner have several restaurants? → A: No, `restaurants.owner_user_id` is unique (D35). (owner, 2026-12-24)
- Q: Where do migrations run on Railway? → A: As pre-deploy command of both `api` and `worker`, with a Postgres advisory lock (D36). (owner, 2026-12-24)
- Q: How does the local database get migrations? → A: By hand, with `npm run db:migrate`. (owner, 2026-12-24)
- Q: Is `order_items.menu_item_id` a foreign key? → A: Yes. A menu item that was ordered cannot be deleted. (owner, 2026-12-25)
- Q: Defaults and empty columns that §8.2 does not state? → A: New orders start as `PLACED`, `PENDING`, `NOT_STARTED`. Coordinates, `promised_delivery_at`, `created_at` and `updated_at` are required; the other times are empty until they happen. `order_events.payload` defaults to `{}` and `actor_id` may be empty. `support_interactions.order_id` may be empty. `idempotency_keys` and `support_interactions` have foreign keys to `users` and `orders`. `cancelled_by` stays free text; Section 4 decides its content. (owner, 2026-12-25)
- Q: (B3) Does the old version keep running when the pre-deploy command fails? Railway does not document it. → A: Test it on purpose on `api`, after the real deploy works. (owner, 2026-12-25)
- Q: (B3) How to check the live tables? → A: With `railway ssh` and `psql`. Postgres stays private. (owner, 2026-12-25)
- Q: (B3) Time limit for the pre-deploy command? → A: 300 s on both services. (owner, 2026-12-25)

## Additions to §8 (approved, also written into the master plan)

| Table | Constraint | Prevents |
|---|---|---|
| `restaurants` | `owner_user_id` UNIQUE | A login with two restaurants; the token holds only one |
| `orders` | CHECK `total_paise = subtotal_paise + delivery_fee_paise` | A wrong total. Section 11 replaces it when it adds `surge_fee_paise` |
| `orders` | CHECK `subtotal_paise > 0` and `delivery_fee_paise >= 0` (added 2026-12-25, B2 review) | Negative amounts with a correct sum |
| `support_interactions` | CHECK: `fallback_reason` exists exactly when `mode` is `fallback` (added 2026-12-25, B2 review) | A contradictory audit trail |
| `orders` | CHECK: `PICKED_UP` and `DELIVERED` need a `rider_id` | A delivered order without a rider |
| `order_events` | `order_id` is a foreign key | Events without an order |
| `payments` | `provider_event_id` UNIQUE, foreign key to `webhook_events` | Two payments from one event |
| `payments` | Unique index on `order_id` WHERE `status = 'SUCCEEDED'` | An order paid twice; the second is `DUPLICATE_PAYMENT` |
| `payments.status`, `webhook_events.result`, `order_events.actor_type`, `support_interactions.mode` and `fallback_reason` | CHECK with the values from the master plan | Typing errors in text columns |

`order_events.type` and `orders.delay_reason` stay free text, because later sections add values.

| New index | Used by |
|---|---|
| `offers (order_id, rider_id)` | Cool-down check, audit |
| `order_items (order_id)`, `payments (order_id)` | Reading one order. Section 4 replaced the first one with UNIQUE `(order_id, position)` |
| `menu_items (restaurant_id)` | Menu |
| `idempotency_keys (created_at)` | Hourly cleanup |
| `orders (id) WHERE payment_status = 'REFUND_PENDING'` | Refund sweeper |

## Implementation choices (approved with this file)

**Packages**
- `drizzle-kit` 0.31 (development only), the stable version next to the installed `drizzle-orm` 0.45. Version 1.0 is still a release candidate.
- Its dependency `esbuild` has an install script. It is recorded as denied in `allowScripts`, like the others, if it works without it.

**Schema**
- One file per group of tables in `apps/api/src/database/schema/`. Column names are snake_case in SQL and camelCase in TypeScript.
- Ids default to `gen_random_uuid()`, built into Postgres 16. `riders.id` has no default, because it equals the user's id.
- `offers.created_at` and `offers.expires_at` have no default. The insert must set both from `clock_timestamp()` (§8.2), and forgetting them must fail.
- Foreign keys do not cascade: deleting a row that is still used fails.
- `idempotency_keys.response_body` is `json`, not `jsonb`. `jsonb` changes the key order, and a replay must return the same body.
- Money is `int` (at most about ₹2.1 crore). Sections 4 and 5 must reject or handle larger amounts before they reach Postgres.

**Migrations**
- SQL files are generated by `drizzle-kit`, read by us, and committed. A migration that is on `main` is never edited; a correction is a new migration. Only exception: a migration that was never applied to the live database, because it failed or was skipped there, is corrected or generated again (B3 review, drift check).
- `migrate.ts` is a separate program in the same image: `node apps/api/dist/migrate.js`. It uses one connection of its own, without the 8 s query limit of the app.
- It checks all app settings first, takes the lock, applies what is missing in one transaction, and exits with 0 or 1. It waits at most 60 s for the lock or for a table that is in use.
- Drizzle silently skips a file that is older than the newest applied one. `migrate.ts` compares the files with the applied ones before it changes anything, and fails with the name of the skipped file. More applied migrations than files are allowed, so an older version can be deployed again.
- During a deploy the old version still runs on the new schema. Therefore migrations only add things; removing or renaming takes two deploys.

**Tests**
- The global setup migrates one template database. Each test file that needs tables creates its own copy (`CREATE DATABASE … TEMPLATE …`). Jest runs files in parallel, and later sweepers read whole tables, so files must not share rows.

**Left to later sections**

| Item | Section |
|---|---|
| First admin account; upper or lower case in emails | 3 |
| Demo data script (§19.6) | 12 |
| Transaction helper with lock order and retry (§12.4, D32) | 4, first use |
| `batch_id`, `is_batch`, `surge_fee_paise` | 11 |

## Tasks

| ID | Task | Plan § | Files | Test | Risk |
|---|---|---|---|---|---|
| 2.1 | `drizzle-kit` setup and the first migration: `users`, `restaurants`, `menu_items`, `riders` | 8.2 | `apps/api/drizzle.config.ts`, `apps/api/src/database/schema/*`, `apps/api/src/database/migrations/*`, `package.json` files, `tsconfig.json`, `.prettierignore` | `schema-actors.int-spec.ts`: duplicate email, second restaurant of one owner, price 0, capacity 0 and 6, `active_orders` below 0 and above capacity are rejected; defaults are correct | low |
| 2.2 | Migration command with lock, clear messages and skipped-file check; SQL files copied into `dist`; `npm run db:generate` and `npm run db:migrate` | 25.3, 25.4 | `apps/api/src/migrate.ts`, `apps/api/src/database/run-migrations.ts`, `apps/api/nest-cli.json` | `migrate.int-spec.ts`: empty database → all applied; second run changes nothing; two at once → each applied once, both exit 0; broken SQL → exit 1 and nothing saved; skipped file → exit 1; password never printed | medium |
| 2.3 | One database per test file | 21 | `apps/api/test/integration/setup/*` | Two copies do not see each other's rows; existing integration tests stay green | low |
| 2.4 | `orders`, `order_items`, `order_events`, `idempotency_keys` | 8.2 | `schema/*`, `migrations/*` | `schema-orders.int-spec.ts`: wrong total, delivered without rider, quantity 0, event without order, same key twice for one user are rejected; same key for two users is allowed; event ids increase | low |
| 2.5 | `offers` with its three unique partial indexes | 8.2 | `schema/*`, `migrations/*` | `schema-offers.int-spec.ts`: second pending offer per order and per rider, second accepted offer per order are rejected; many expired or declined ones are allowed; `ON CONFLICT DO NOTHING RETURNING` returns no row and the transaction continues; 20 inserts at once → one pending offer; an insert without `expires_at` fails | medium |
| 2.6 | `payments`, `webhook_events`, `support_interactions` | 8.2 | `schema/*`, `migrations/*` | `schema-payments.int-spec.ts`: same event twice, two payments per event, second `SUCCEEDED` per order, unknown status are rejected; `DUPLICATE_PAYMENT` is allowed | low |
| 2.7 | Checks in CI: the TypeScript schema and the migrations match; the image contains a working migration command | 6, 25.3 | `scripts/check-migrations.mjs` and its test, `scripts/check-image.mjs`, `.github/workflows/ci.yml` | The check passes, and fails for a schema change without a migration; the image check migrates a temporary database, not the development one | low |
| 2.8 | Railway pre-deploy command on `api` and `worker`; README, `docs/deployment.md` and `CLAUDE.md` commands | 25.3, 25.4 | `docs/deployment.md`, `README.md`, `CLAUDE.md` | Live checks below | medium |

## Batches

- [x] **B1** — 2.1, 2.2, 2.3: the first tables and the tools to create them. The command and the test databases need at least one real migration.
- [x] **B2** — 2.4, 2.5, 2.6: the remaining tables. They refer to each other and use the same test setup. Offers and payments need orders.
- [x] **B3** — 2.7, 2.8: delivery. Separate because it can fail for reasons outside the code, and it needs the owner's Railway account.

Pushing B1 or B2 to `main` before B3 is safe: no code uses the tables, and the live database stays empty until B3.

## Live checks (B3)

The owner sets the pre-deploy command `node apps/api/dist/migrate.js` on both services, after a version that contains it is on `main`.

- The pre-deploy logs of `api` and `worker` both end successfully. Together they applied each migration once.
- The tables exist in the live database.
- A redeploy applies nothing and succeeds.
- `npm run smoke` still passes 5 of 5.

If the pre-deploy command fails, Railway does not continue that deployment. Its page does not say whether the old version keeps running; check this in the dashboard and write it into `docs/deployment.md`.

## Definition of done

- [x] All batch tests green, full suite green
- [x] Code review report saved in `docs/reviews/section-02/` and resolved for every batch
- [x] Deployed; live check passed (three checks skipped by the owner, see the B3 notes)
- [x] Drift check run and resolved
- [x] PROGRESS.md updated
- [x] Owner given explanation + judge questions

## Notes and review findings

(One line per completed task and per review finding accepted / rejected, with date.)

**B1 (2026-12-25)**
- ✅ 2.1 `drizzle-kit` and the first migration `0000_actors`: `users`, `restaurants`, `menu_items`, `riders`. Tests: `schema-actors.int-spec.ts`.
- ✅ 2.2 Migration program with lock, 60 s lock limit, clear messages and skipped-file check; `npm run db:generate` and `npm run db:migrate`. Tests: `migrate.int-spec.ts` (starts the built program).
- ✅ 2.3 One database per test file, copied from a migrated template. Tests: `test-database.int-spec.ts`.
- Decisions (owner, 2026-12-24): all app settings are checked before a migration; a lock is waited for at most 60 s; `db:migrate` builds and runs the production program, so `npm run dev` must be stopped first.
- Deviation: skipped files are found before anything is applied, by comparing files instead of counts.
- Deviation: the failing-SQL test uses the real migration and a `users` table that already exists, not a broken file.
- `npm audit` reports 23 moderate findings instead of 19. The new ones come with `drizzle-kit`, which is not in the image.
- Review finding 1 (no test for deploying an older version on a newer database): accepted, test added.
- Open: 2 of the last 8 integration runs had one failing test, each time a different one from Section 1: "refuses a write during an outage at once and never sends it later" (Redis) and "role api answers requests" (404 instead of 200). The other 6 runs passed. Cause not known; both tests use `freePort()`, so a port conflict is possible but not proven. Not checked whether it also happens without B1.
- For B2: `npm run db:generate -- --name <name>` names a migration. A new test file that needs tables must call `createTestDatabase()`.
- For B3: the README and `CLAUDE.md` do not list the two new commands yet (task 2.8).

**B2 (2026-12-25)**
- ✅ 2.4 `orders`, `order_items`, `order_events`, `idempotency_keys` (migration `0001_orders`). Tests: `schema-orders.int-spec.ts`.
- ✅ 2.5 `offers` with its three unique partial indexes (migration `0002_offers`). Tests: `schema-offers.int-spec.ts`.
- ✅ 2.6 `webhook_events`, `payments`, `support_interactions` (migration `0003_payments`). Tests: `schema-payments.int-spec.ts`.
- Addition: helpers that create valid rows are shared in `test/integration/setup/test-rows.ts`. `migrate.int-spec.ts` now expects exactly 12 tables.
- The index for a customer's newest orders needs `.desc().nullsFirst()`. Drizzle writes `NULLS LAST` by default, and Postgres then sorts the rows itself.
- Unstable tests from B1: `freePort()` chose ports that macOS also gives to other programs. Two programs can then share a port, and a request can reach the wrong one (reproduced with a 404). Fixed in a separate commit (`4db24ef`); the integration tests then passed 10 times in a row. Not proven that this caused the failures in B1.
- Review finding 1 (no test for many orders competing for one rider): accepted, test added.
- Review finding 2 (negative amounts with a correct sum): accepted, `orders_amounts_range` added.
- Review finding 3 (`mode` and `fallback_reason` can contradict each other): accepted, `support_interactions_reason_only_for_fallback` added.
- For Section 4: decide the content of `orders.cancelled_by`. Every update of an order must set `updated_at`; the default is only for new orders.
- For Section 5: a payment for an unknown order gets `200 ignored`, `ORDER_NOT_FOUND` (master plan §11.10, §15.4). The foreign key rejects a payment row, so only the event is stored.

**B3 (2026-12-25)**
- ✅ 2.7 `npm run check:migrations` in CI, and a migration check in `npm run check:image`. Tests: `check-migrations.test.mjs`. The image check also fails for an image without one of the migrations (tried by hand).
- ✅ 2.8 Pre-deploy command on `api` and `worker`, and the documents. Commit `34aa1ea` is live with green CI.
- Live checks done: the owner saw `Migrations applied` in one pre-deploy log and `Database is up to date` in the other; the smoke check passes 5 of 5.
- Live checks **not done** (owner's decision, 2026-12-25): listing the tables with `psql`, a redeploy without new migrations, and the failure test. That the live tables exist is therefore known only from the log. Whether the old version keeps running after a failed pre-deploy command stays unknown; `docs/deployment.md` says so.
- Deviation: all image checks use the temporary database, so that later background jobs cannot change development data.
- Review finding 1 (Railway's command line tool needs its install script): accepted, `--allow-scripts` added to the guide. Not tried.
- Review finding 2 (wrong advice for a skipped migration): accepted, guide corrected and exception added under "Migrations".
- Review finding 3 (missing SQL file not noticed): accepted, check and test added.
- Review finding 4 (warnings break the image check): accepted, only stdout is parsed.

**Section closed (2026-12-25)**
- Drift check (`docs/reviews/section-02/drift.md`): no mismatch with the brief. All 10 items and the note on `CLAUDE.md` accepted and fixed; only documents and a comment in `.env.example` changed.
