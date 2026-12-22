# Code review — docs/sections/01-foundations.md — B1

## Checks run
- `npm test`: pass (5 script tests, 35 Jest tests in 2 suites)
- `npm run lint`: pass
- `npm run typecheck`: pass. `tsc --noEmit -p apps/api/tsconfig.build.json`: pass
- `npm run test:integration`: exits 0 with "No tests found", as expected (the first integration tests are in B3)
- `npm run check:registry`: pass. All 658 `resolved` URLs in `package-lock.json` point to `registry.npmjs.org`
- `npm run format:check`: pass
- `npm audit --omit=dev`: 0 vulnerabilities
- `npm config get registry` in the repo: `https://registry.npmjs.org/`. Repo-local `user.email`: `akshitgarg2412@gmail.com`, matching the section file
- Independence search (`expedia`, `artifactory`, `tarmac`, `egencia`) in the lockfile, `package.json` and `.npmrc`: no matches
- CRLF search (excluding `node_modules`): no matches
- Started the existing `apps/api/dist/main.js` briefly on a spare port, then stopped it: it starts and answers. With bad configuration it exits 1, names both bad variables, and prints no values
- Not run: `npm run build`, because it writes files. The build type-check above passes and an existing `dist` runs, but I did not confirm that `dist` matches the current source

## Findings
1. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/src/common/config/load-config.ts` (placeholder check in `loadConfig`); `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/src/common/config/app-config.ts` (`NODE_ENV` default)
   **Problem:** The public `JWT_SECRET` placeholder is refused only when `NODE_ENV` is exactly `production`, but `NODE_ENV` silently defaults to `development`. The section's Railway setup does not list `NODE_ENV=production` among the variables to set, and nothing in this batch sets it.
   **Why it matters:** If `NODE_ENV` is forgotten on the deployment and the `.env.example` values are copied, the app starts with a publicly known signing secret. Anyone could then forge tokens. It takes two mistakes together, and nothing would report either one.
   **Suggested fix:** Keep the code and set `ENV NODE_ENV=production` in the Dockerfile's runtime stage (task 1.11), and add it to the Railway variable list. This need not block B1, but record it so B5 and B6 pick it up.

2. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/.npmrc`, `/Users/anjgarg/Desktop/Akshit/tomato-live/package.json` (`engines`)
   **Problem:** `engines` requires Node 26, but npm only warns on a mismatch unless `engine-strict=true` is set.
   **Why it matters:** `npm install` succeeds on the wrong Node version, for example after the move to WSL2. Problems then appear later as less obvious errors.
   **Suggested fix:** Consider adding `engine-strict=true` to `.npmrc`. It also applies to dependencies' `engines`, so confirm that a clean install still works.

## Summary
B1 is **ready to commit**. I found no blockers or major issues: tasks 1.1–1.3 are implemented as described, all 19 variables from master plan §24 are covered, and the tests include real failure cases (bad lockfiles, missing and invalid variables, no secret values in messages). Finding 1 should be carried into B5/B6; finding 2 is optional hardening.
