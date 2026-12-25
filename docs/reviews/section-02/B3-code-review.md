# Code review — docs/sections/02-database-schema.md — B3

## Checks run
- `npm run check:migrations`: pass ("The migrations match the schema.")
- `npm test`: pass (17 script tests, 97 unit tests)
- `npm run test:integration`: pass (9 suites, 98 tests)
- `npm run check:image`: pass, 8 of 8, including "the migration command applies every migration once". It ran against the existing local `tomato-live` image, built after the last commit; I did not rebuild it. The temporary database was dropped afterwards.
- `npm run lint`, `npm run typecheck`, `npm run format:check`, `npm run check:registry`: pass
- `git diff --check`, CRLF search, and a search for company-internal names in the lockfile, scripts, CI, README and deployment guide: clean
- Extra check: I ran `check-migrations.mjs` on a scratchpad copy of the migrations with `0002_offers.sql` deleted. It exits 0 (finding 3).
- Extra check: I downloaded the public `@railway/cli` package to the scratchpad and read its files, without installing it (finding 1).
- Not checked: anything on Railway. The live checks of task 2.8 are still open, and I did not verify the dashboard labels or the Railway behaviour the guide describes.

## Findings
1. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/docs/deployment.md`, "Look at the live database", step 1
   **Problem:** `npm install -g @railway/cli --registry=...` will probably not give a working command with this project's npm. The installed version is 12.2.3, whose documentation says install scripts not covered by `allowScripts` are blocked with a warning. `@railway/cli` 5.91.2 downloads its binary in a `postinstall` script. Without that binary, its launcher prints "could not find the CLI binary" and exits with 127. I read this in the npm documentation and the package source; I did not run the install.
   **Why it matters:** The live check "The 12 tables exist" depends on this tool.
   **Suggested fix:** Add `--allow-scripts=@railway/cli`, which npm documents for `npm install -g`. Try the command once before committing the guide.

2. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/docs/deployment.md`, Problems table, row "Migrations older than the newest applied one would be skipped"
   **Problem:** The advice is to generate the migration again with `npm run db:generate`. That alone does not work. While the old migration's snapshot is still present, drizzle-kit finds no schema change and writes nothing, or it reports a snapshot collision if both branches started from the same migration.
   **Why it matters:** This is a recovery instruction for a failed deploy, and following it literally leaves the deploy failing.
   **Suggested fix:** Say that the named migration's SQL file, snapshot and `_journal.json` entry must be removed first, then generate it again. State that this is allowed only because the migration was never applied to the live database. This also needs to fit the section rule "a migration that is on `main` is never edited".

3. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/scripts/check-migrations.mjs`, main block and header comment
   **Problem:** The check passes when a migration's `.sql` file is missing but its snapshot and journal entry exist. Reproduced by deleting `0002_offers.sql` from a copy: it prints "The migrations match the schema." and exits 0. The header comment mentions hand-edited SQL, but not a missing file.
   **Why it matters:** Forgetting to commit the SQL file is a realistic mistake, and `npm run check:migrations` is documented as "Checks that no migration is missing". The impact is limited, because the integration tests apply every journal entry and should fail later in the same CI run.
   **Suggested fix:** Check that every `tag` in `_journal.json` has a matching `.sql` file, and add a test for it.

4. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/scripts/check-image.mjs`, `migrate()`
   **Problem:** `JSON.parse(output)` parses stdout and stderr joined together. Any extra line on stderr, such as a Docker platform warning or a Node deprecation warning, makes the parse fail although the migration succeeded.
   **Why it matters:** CI would fail with a JSON syntax error that hides the real situation, and Railway would then not deploy.
   **Suggested fix:** Parse only stdout, and keep the combined output for the failure message.

## Summary
There are no blockers or major findings, and the code of task 2.7 does what the section file asks. The schema check fails for a missing migration and never changes the repository, and the image check migrates its own temporary database instead of the development one. The batch is ready to commit; I suggest correcting the two deployment-guide instructions (findings 1 and 2) first, because the owner will follow that guide. Task 2.8 is not complete until the Railway settings are made, the live checks pass, and the result of the planned failed pre-deploy test is written into `docs/deployment.md`.
