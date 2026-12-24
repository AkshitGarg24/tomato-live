# Code review — docs/sections/02-database-schema.md — B1

## Checks run
- `npm run lint`: pass
- `npm run typecheck`: pass
- `npm run format:check`: pass
- `npm test`: pass (12 script tests, 97 unit tests)
- `npm run test:integration`: pass (6 suites, 47 tests, one run)
- `npm run check:registry`: pass (every package in `package-lock.json` comes from `https://registry.npmjs.org/`)
- `drizzle-kit check`: pass
- `drizzle-kit export` (prints SQL only) compared by eye with `0000_actors.sql`: the type, the four tables, their constraints and the foreign keys match. My output was cut off before the index line, so I checked `menu_items_restaurant` by reading the schema and SQL files instead.
- Lockfile compared with `HEAD`: no existing package was removed or changed version. The added packages I listed (`drizzle-kit` and its dependencies) are all development-only. My list left out the `@esbuild/*` platform packages. The large diff is mostly moved lines.
- `npm approve-scripts --allow-scripts-pending` (read-only): no unreviewed install scripts
- Search for company-internal names in `apps`, the package files and `.npmrc`: nothing found
- Search for CRLF line endings in `apps/api/src`, `apps/api/test` and `apps/api/*.ts`: none

Not run: the Docker image build and `npm run check:image`. By reading, `.dockerignore` allows `apps/api/src`, and the build copies the SQL files and `meta/_journal.json` into `dist`. Task 2.7 adds the image check for migrations.

## Findings
1. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/test/integration/migrate.int-spec.ts` (missing case); behaviour in `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/src/database/run-migrations.ts`, `findMissingMigrations`
   **Problem:** The section file promises that "more applied migrations than files are allowed, so an older version can be deployed again". No test covers this. The nearest test inserts a newer applied row, but the real migrations are missing there, so it proves only the refusal.
   **Why it matters:** The code handles this case correctly today. A later change to the comparison, for example to equal counts, would block a rollback, and no test would fail.
   **Suggested fix:** Run the program once, insert an extra row with a later `created_at` into `drizzle.__drizzle_migrations`, and run it again. Expect exit 0, "Database is up to date" and unchanged tables.

## Summary
The batch is ready to commit; there are no blockers or major findings. The four tables match master plan §8.2 and the approved additions. The migration command takes the lock before it reads the applied migrations, applies the missing ones in one transaction, and reports failures without the password. The tests cover every case listed for tasks 2.1 to 2.3, including two programs competing for the lock. The one minor finding is a missing test for behaviour that already works, and can be added now or in B2.
