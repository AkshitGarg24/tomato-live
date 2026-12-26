# Code review — docs/sections/07-dispatch.md — B7

## Checks run
- `npm run lint`: pass
- `npm run format:check`: pass
- `npm run typecheck`: pass
- `npm test`: pass (37 script tests, 735 unit tests)
- `npm run test:integration` (integration, race and contract tests, with Docker): pass (38 suites, 676 tests, 81 s). This includes the new `dispatch-metrics.int-spec.ts` and `dispatch.contract-spec.ts`.
- `npm run check:registry`: pass, every package comes from the public npm registry. The batch adds no dependencies.
- `npm run check:migrations`: pass, the migrations match the schema
- Line endings: LF in all changed and new files
- Search of the diff of tracked files for company-internal names: no matches. I read the new files in full and saw none there either.
- Not run: `npm run smoke` against the live server, the manual live checks, `npm run image:build`, and the coverage measurement. The 85 % coverage goal in the definition of done is therefore not confirmed here.

## Findings

1. **Severity:** Minor
   **Where:** `docs/deployment.md`, new live check "An offer moves to the next rider"
   **Problem:** The check says to send a location of both riders first, then wait 30 s for the offer to move. It does not mention the time limit. The second rider must still be online when the first offer expires, about 30 s after READY. Riders go offline 60 s after their last location, so READY must follow the locations within about 30 s. In `/docs`, that includes changing the token for each rider and for the restaurant.
   **Why it matters:** A slower tester sees no offer for the second rider, although the code is correct. This check is also part of the section's definition of done.
   **Suggested fix:** Tell the tester to send the second rider's location again while the first offer is open, for example about 15 s after READY.

2. **Severity:** Minor
   **Where:** `docs/walkthrough.md`, "What happens when a rider accepts after the timeout?"
   **Problem:** The text says "The rider who did not answer gets this order again only if nobody else is there." In `candidates.ts` this holds for only 2 minutes (`COOL_DOWN_SECONDS = 120`). After that, the rider competes normally again and can go before riders who were never asked. With 30 s offers, this can happen once about four more riders have let the order expire.
   **Why it matters:** The owner will use this answer in front of the judges, and the code contradicts it as an absolute statement.
   **Suggested fix:** Write "For 2 minutes, the rider who did not answer gets this order again only if nobody else is available, and never within the first 10 seconds."

No Blocker or Major findings. Points I checked specifically:

- **Time to assign:** it uses `ready_at` and the time read from the database after the lock, so only the DB clock is involved. It is recorded after the commit, once per assignment. A repeated accept, a refused accept and a decline do not count, and this is tested. A missing `ready_at` cannot make a saved accept fail.
- **Accept response:** the controller returns only `response`, so the HTTP shape is unchanged.
- **`dispatch_offers`:** simultaneous requests share one query, the result is kept for 10 s, and a failure is not kept. The rejected promise is handled.
- **`queue_jobs`:** it uses the shared Redis connection, which fails at once while Redis is down. With Redis down or not answering, all other metrics are still returned, and this is tested through a proxy. For Postgres, the tests replace the query with one that fails or never answers.
- **Contract test:** it is written from the brief without types or constants of our code. It uses a real worker with its own connections and covers the refused late accept.
- **Smoke check:** the delivery has its own order, accepts twice and goes to DELIVERED. The script tests break each new step. The random place prevents a rider of an earlier run from taking the order.

## Summary
The batch does what tasks 7.11 and 7.12 ask for in code, tests and documents, and all checks that I ran pass. The two findings concern documentation only and are quick to correct. The batch is ready to commit, preferably with both texts fixed first. The deploy, the smoke run on the live server, the manual live checks and the coverage measurement are still open before the section can be marked done.
