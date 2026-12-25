# Drift report — 2026-12-25

Scope: Sections 1 and 2 (Section 2 treated as done). Code: `main` at `34aa1ea`, plus the uncommitted edits in `docs/deployment.md` and `docs/sections/02-database-schema.md`. Paths are relative to `/Users/anjgarg/Desktop/Akshit/tomato-live/`.

## Contract mismatches (BRIEF.md)
- None. The contract endpoints belong to later sections and do not exist yet. The part that exists (`/docs`, the order statuses, the constraints on offers and rider load) matches the brief.

## Drift

1. **Doc:** `docs/sections/02-database-schema.md`, "Migrations" ("A migration that is on `main` is never edited; a correction is a new migration. Only exception: a migration that was skipped") and `docs/deployment.md`, "Problems", row "`Migration failed:` and another reason" ("Correct the migration in a new commit")  **Code:** `apps/api/src/database/run-migrations.ts:46` (Drizzle's `migrate`)
   **Mismatch:** The two documents disagree, and the section file's rule cannot work for a migration that fails on the live database. All missing migrations run in order in one transaction, so the failing file runs again before any correction added after it, and every deploy fails. The failing file itself must be changed, which the rule forbids.
   **Fix in:** doc. Widen the exception to any migration that was never applied to the live database, and say so in the "Problems" row. Also note that a local database that already applied the old file will not notice the edit, because only creation times are compared (`run-migrations.ts:82-100`).

2. **Doc:** `docs/sections/02-database-schema.md`, notes for B2 ("decide the response to a payment for an unknown order … the plan does not cover it")  **Code:** `apps/api/src/database/schema/payments.ts:35-54`
   **Mismatch:** The plan does cover it. Master plan §11.10 says `200 { "result": "ignored", "reason": "ORDER_NOT_FOUND" }`. The tables support this: store a `webhook_events` row with `result = 'ignored'` and no `payments` row. Only the §15.4 table lacks the case.
   **Fix in:** doc. Correct the note and add the row to §15.4, so that Section 5 does not reopen a settled point.

3. **Doc:** `docs/deployment.md`, "Problems" ("Look at the deploy log of the failing service first") and "How it fits together" ("`api` and `worker` stop at startup if the databases do not exist yet")  **Code:** `apps/api/src/migrate.ts:9-16`
   **Mismatch:** The migration command now runs first, checks all settings and connects to Postgres. `Invalid configuration`, `Cannot connect to Postgres` and all migration errors therefore appear in the log of the pre-deploy command, and the app never starts. The guide treats that log as separate from the deploy log (step 6, "Result").
   **Fix in:** doc. Name the pre-deploy log as the first place to look.

4. **Doc:** Master plan §7, repository tree  **Code:** `apps/api/src/migrate.ts`, `apps/api/drizzle.config.ts`, `apps/api/test/support/`
   **Mismatch:** The tree lists `main.ts` but not `migrate.ts`, the second program in the image and the one Railway runs before each deploy. `drizzle.config.ts` and `test/support/` are also missing.
   **Fix in:** doc. At least `migrate.ts` belongs there, because it is an entry point.

5. **Doc:** Master plan §25.3 step 5 ("A smoke-test script runs against the live URL: actors → order → webhook → dispatch → accept → audit")  **Code:** `scripts/smoke.mjs:53-98`
   **Mismatch:** The script checks only `/health/live`, `/health/ready`, `/docs`, `/docs-json` and the error for an unknown route. It is also started by hand, not by the release process.
   **Fix in:** doc. Describe today's five checks and mark the business flow as a later addition.

6. **Doc:** Master plan §8.2, `webhook_events` and `idempotency_keys`  **Code:** `apps/api/src/database/schema/payments.ts:19-32`, `apps/api/src/database/schema/orders.ts:195-217`
   **Mismatch:** `processed_at`, `result`, `response_status` and `response_body` can be empty until the end of the transaction, but neither §8.2 nor the section file says so. `signature_timestamp` is described as "the `t` value" (Unix seconds), but the column is `timestamptz`, so the `$t` in the §15.3 SQL needs a conversion.
   **Fix in:** doc. The code is right, and Section 5 will build from this text.

7. **Doc:** Master plan §5.5, "Each module owns its tables"  **Code:** `apps/api/src/database/schema/support.ts:9`
   **Mismatch:** `support_interactions` has no owner in the module table. The other 11 tables have one.
   **Fix in:** doc. Add it to the `support` row.

8. **Doc:** Master plan §8.1, entity diagram  **Code:** `apps/api/src/database/schema/orders.ts:149,211`, `payments.ts:42-45`, `support.ts:13-17`
   **Mismatch:** The diagram omits `webhook_events`, `idempotency_keys` and `support_interactions`, and the link from `order_items` to `menu_items`. All have foreign keys in the code.
   **Fix in:** doc. Add them, or state that the diagram shows only the main tables.

9. **Doc:** Master plan §6 ("Alternatives for each major choice are recorded in ADRs as each section is built") and §19.5  **Code:** `docs/adr/` does not exist
   **Mismatch:** Sections 1 and 2 are built, including the constraints behind the planned ADR "DB constraints for dispatch safety", but there are no records. The roadmap in `docs/PROGRESS.md` puts ADRs in Section 13.
   **Fix in:** doc. Choose one time for writing them and state it in both places.

10. **Doc:** `.env.example`, comment above `JWT_SECRET` (`randomBytes(48)`, 96 characters)  **Code:** `apps/api/src/common/config/app-config.ts:49` (at least 32 characters)
    **Mismatch:** Master plan §17.1 and §24 and `docs/deployment.md` step 2 recommend 32 random bytes, written as 64 characters. Both values work.
    **Fix in:** doc. Use `randomBytes(32)` in `.env.example`, so that there is one instruction.

## Summary
The 12 tables, their constraints and their indexes match master plan §8.2, and all 19 settings match `.env.example` and §24. The most important fix is item 1, because following the written rule after a failed live migration would keep every deploy failing; item 2 prevents a needless decision in Section 5. All ten fixes are in documents, none in code.

**Checked by running:** lint, format check, typecheck, `check:migrations`, `check:registry`, 18 script tests, 97 unit tests and 98 integration tests pass. The smoke check passes 5 of 5 on the live URL, and the live `/docs-json` matches the controllers.

**Not checked:** the Docker image (`npm run check:image`), the Railway dashboard settings, and the live tables themselves.

**Outside the listed documents:** `CLAUDE.md:87` says that all expiry comparisons use `now()`. Master plan §8 and `apps/api/src/database/schema/offers.ts:32-33` require `clock_timestamp()` for offers, because `now()` is the start of the transaction. Correct this before Section 7.
