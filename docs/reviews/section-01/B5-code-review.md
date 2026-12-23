# Code review — docs/sections/01-foundations.md — B5

## Checks run
- `npm run check:registry`: pass. All 813 lockfile download URLs are on `registry.npmjs.org`.
- `npm run lint`, `npm run format:check`, `npm run typecheck`: pass
- `npm test`: pass (5 script tests, 95 unit tests)
- `npm run test:integration`: pass (3 suites, 26 tests, about 30 s)
- `npm run check:image`: pass, 7 of 7 checks. I ran it against the existing `tomato-live:latest` image (arm64, created 13:13:59 today, about when the batch files were last changed). I did not rebuild the image.
- `docker build --check .`: pass, no warnings
- Image contents: `/app` holds only `.npmrc`, the two `package.json` files, the lockfile, `node_modules` and `apps/api/dist`. There is no source code and no `.env`. The user is `node`, and `NODE_ENV=production` is set.
- `npm audit`: 19 moderate findings. `npm audit --omit=dev`: 0, so none reach the production packages.
- Search for company-internal names and Colima in the change, lockfile, scripts and app code: no matches

**Not verified:**
- The workflow running on GitHub. Task 1.12's test is "Workflow green on GitHub", and the files are not committed yet.
- That the `actions/checkout@v7` and `actions/setup-node@v7` tags exist.
- The image on amd64. CI will be the first run there.

## Findings

1. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/.github/workflows/ci.yml`, `concurrency` block
   **Problem:** The comment says "On main, every commit is checked", but the settings do not guarantee that. All pushes to `main` share the group `ci-refs/heads/main`. By default, GitHub keeps one running and one pending run per group. `cancel-in-progress: false` protects only the running one, so a newer push cancels the pending one.
   **Why it matters:** With three quick pushes, the middle commit gets a cancelled run and is never tested. With Railway's "Wait for CI", that commit would probably not be deployed either. The newest commit is still checked, so the effect is limited.
   **Suggested fix:** Give each `main` commit its own group, for example `group: ci-${{ github.event_name == 'pull_request' && github.ref || github.sha }}`. Or keep the behaviour and correct the comment.

2. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/scripts/check-image.mjs`, `assertStopsCleanly`
   **Problem:** It uses `docker stop --time 20`. The installed Docker CLI (29.10.2) lists only `-t, --timeout` in its help. `--time` still works, but as an old, undocumented name.
   **Why it matters:** If a later Docker version removes it, the image check fails in CI although the image is fine.
   **Suggested fix:** Use the short form `-t 20`, which works with both old and new versions.

## Summary
B5 does what tasks 1.11 and 1.12 ask, apart from the GitHub run that can only happen after a push. The image has production packages only, runs as non-root, refuses the public JWT placeholder, and starts and stops cleanly as `api` and `worker`. The CI steps are in the required order, and Dependabot has both required major-version ignore rules, plus a sensible extra one for `@types/node`.

**The batch is ready to commit.** Both findings are small and do not block it. Task 1.12 should count as fully proven only after the first green run on GitHub.
