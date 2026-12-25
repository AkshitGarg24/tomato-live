# Code review — docs/sections/03-auth-eval.md — B4

## Checks run
- `npm test`: pass (23 script tests; 174 unit tests in 14 suites, including the new `public-routes.spec.ts`)
- `npm run test:integration`: pass (239 tests in 13 suites)
- `npm run lint`, `npm run typecheck`, `npm run format:check`: pass
- `npm run check:registry`: pass, every package comes from the public npm registry
- `git diff --check` and a CR search in `smoke.mjs` and `public-routes.spec.ts`: clean, LF only
- Search for company-internal names in the source, tests, scripts, README, deployment guide, lockfile and `.npmrc`: no matches
- Not run: `npm run smoke` against a real server (local or live). It writes users to the target database. The smoke script was only exercised against the stub server in `smoke.test.mjs`.

## Findings
1. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/scripts/smoke.mjs`, `checkToken`
   **Problem:** The id comparison also passes when both values are missing. If the eval hook returned an actor without `id`, and `/api/auth/me` returned a user without `id` (or `restaurant_id`), it would compare `undefined` with `undefined`.
   **Why it matters:** The smoke check could report `ok` for a broken contract. It needs two simultaneous faults, and `eval-actors.int-spec.ts` is planned to check the exact keys, so the practical risk is low.
   **Suggested fix:** Add `assert.ok(id, 'the actor has no id')` before the comparison.

2. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/test/unit/public-routes.spec.ts`, `beforeAll`
   **Problem:** The route list comes only from `/docs-json`. A future route hidden from Swagger (for example with `@ApiExcludeEndpoint()`) and marked `@Public()` would not be tested. No such route exists today: a search for `ApiExclude` in `apps/api/src` finds nothing.
   **Why it matters:** The test does not fully guarantee "every `/api` route needs a token except the public list". This follows the task as written ("Test reads all routes from `/docs-json`"), so it is a limitation and not a deviation.
   **Suggested fix:** Accept it, or state the limitation in a comment.

No Blocker or Major findings.

## Summary
The code and documentation part of B4 does what task 3.7 asks. The route test covers both the guard's behaviour and the padlock in the documentation. The smoke check creates one actor of each type, verifies each token's role and id, and hides tokens in its error output, with failure cases tested. The README and deployment guide match the code I compared them with (admin creation, `api`-only variables, log messages, smoke output).

The batch is **ready to commit**; both findings are optional. The live checks in the section file (smoke on the live URL, admin login, 220 actors in one call, no secrets in the logs) can only be done after deployment. I did not verify them, so they remain open before the batch and section can be closed.
