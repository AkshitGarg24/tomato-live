# Code review — docs/sections/01-foundations.md — B2

## Checks run
- `npm test`: pass. 5 script tests and 75 API tests in 6 suites.
- `npm run lint`: pass.
- `npm run typecheck`: pass.
- `npm run format:check`: pass.
- `npm run check:registry`: pass. Every lockfile package comes from the public npm registry. A search for "expedia", "tarmac" and "artifactory" in the app code, package files and `.npmrc` found nothing.
- `npm audit`: 19 moderate, 0 high or critical. The part of the output I looked at was `minimatch`, where npm's proposed fix is a breaking upgrade to `@nestjs/cli` 12. I did not trace the other advisories. Audit is report-only by plan (task 1.12).
- `node -e` script using the installed `pino-http` with the same `customLogLevel` rule: confirmed finding 1.
- Not run: `npm run build` (it writes files), and the app was not started as a real process.

## Findings
1. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/src/common/logger/logger.ts:35` (`customLogLevel`), with `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/src/common/filters/api-exception.filter.ts:31-39`
   **Problem:** The log level depends only on `res.statusCode`. If a handler crashes after the response has started, the status is already 200. The filter sets `res.err`, so the line contains the error and stack, but its level is `info`. The existing test "ends a response that had already started" checks only that the error text is in the log, not the level.
   **Why it matters:** Searching or alerting on `level=error` misses these crashes. The SSE tracking stream (Section 8) is where they are most likely.
   **Suggested fix:** Use `res.statusCode >= 500 || err || res.err ? 'error' : 'info'`, and assert `level: 'error'` in the crash-midway test.

2. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/src/common/filters/api-exception.filter.ts:36-38`
   **Problem:** After a crash midway, `res.end()` finishes the response normally. In my script, a client reading a response ended this way saw it as complete (`response.complete === true`).
   **Why it matters:** For a non-SSE streamed response, the client cannot tell truncated data from a full answer. For SSE the effect is small, because the client reconnects either way.
   **Suggested fix:** Consider `res.destroy()`, so the client sees a broken connection. If a clean end is intended for SSE, keep it. If it changes, update the crash-midway test, which currently expects a normal 200.

3. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/src/bootstrap.ts:24` (`helmet()`)
   **Problem:** Helmet's default Content-Security-Policy includes `upgrade-insecure-requests`, which tells the browser to load page assets over HTTPS. Locally the app serves only HTTP. The tests use Supertest, which does not apply this policy, so they cannot detect a problem.
   **Why it matters:** `/docs` can be blank when opened over plain HTTP on a LAN address, and possibly on `http://localhost` in Safari. Chrome treats localhost as secure. The HTTPS deployment is not affected. I did not test this in a browser.
   **Suggested fix:** Open `/docs` locally in the browsers you use. If it fails, set `upgradeInsecureRequests: null` in the CSP directives outside production.

## Summary
The batch does what tasks 1.4, 1.5 and 1.6 ask, and I found no blocker or major problem. The error codes and statuses match master plan §10.4. The tests cover the listed failure cases, including tokens in headers and URLs, malformed JSON, 413, 415, the 50-problem limit and refused CORS origins. I found no conflict with `docs/BRIEF.md`; it does not mention a token in the URL, so removing `?access_token=` (D34) breaks nothing it states.

**Ready to commit.** Finding 1 is a one-line fix worth making now; findings 2 and 3 are the owner's choice.
