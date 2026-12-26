# Code review — docs/sections/05-payments.md — B4

Scope: task 5.8. I reviewed the uncommitted changes in `CLAUDE.md`, `README.md`, `docs/deployment.md`, `docs/walkthrough.md`, `scripts/smoke.mjs`, `scripts/smoke.test.mjs` and the new `docs/adr/0002-webhook-duplicates.md`.

## Checks run
- `npm test`: pass (35 script tests, 677 API unit tests)
- `npm run test:integration`: pass (23 suites, 441 tests, including the races P1 to P5 and the contract test)
- `npm run lint`: pass
- `npm run typecheck`: pass
- `npm run format:check`: pass
- `npm run check:registry`: pass (every package comes from the public npm registry)
- `git diff HEAD --check` and line endings: pass (all changed files are LF)
- Search of the diff for company-internal names: no match
- **Not run:** `npm run smoke` and `npm run sign-webhook` against the live server or a local one, because both write data. The "live run" in task 5.8 is therefore not confirmed by this review.

## Findings
1. **Severity:** Minor
   **Where:** `docs/deployment.md`, "Problems" table, row "Smoke check: `Pay the order` fails with `SIGNATURE_EXPIRED`"
   **Problem:** The row names the wrong step. The smoke check sends the forged webhook before the payment, and both use the current time of the same computer. `verify()` in `apps/api/src/modules/payments/signature.ts` checks the time window before the signature. If a clock is wrong by more than 5 minutes, the forged webhook already gets `400 SIGNATURE_EXPIRED` instead of `INVALID_SIGNATURE`. The check then stops at `Send a forged webhook`, and `Pay the order` never runs. I derived this from the code; I did not reproduce it with a wrong clock.
   **Why it matters:** Someone who searches the table for the message they see will not find it. The message they get looks like a fault in the rejection of forged webhooks, not like a clock problem.
   **Suggested fix:** Change the step name in this row to `Send a forged webhook`. The next row (`Pay the order` fails with `INVALID_SIGNATURE`) is correct.

## What I checked without a finding
- **Smoke check:** it follows the live checks in part 5 of the section file: forged (400), payment (200), read (ACCEPTED and `SUCCEEDED`), same webhook again (409), then cancel with `REFUND_PENDING`. The forged webhook has the same event id as the payment, so a server that saved forged events would be found. The signature is calculated from the brief, not with `sign()`. The path, header and body match `docs/BRIEF.md`.
- **Smoke tests:** each new step is broken at least once, and the test expects the name of that step. The choice of the secret is tested, and also that it is never printed.
- **Documents:** the statements in the ADR and the walkthrough about the order of checks, the transaction, the duplicate handling, late payments, mismatched amounts and the metric agree with `webhook.service.ts`, `signature.ts`, `order-status.service.ts` and the tests. The two outdated sentences noted for B4 are corrected. I could not verify the statement that P1 fails with `SELECT` then `INSERT`, because that needs a code change; the notes of B2 record it.
- **Security:** the only secret in the change is the public value of the brief.

## Summary
The batch does what task 5.8 asks for in code and documents, and all automated checks pass. There are no blockers or major findings, only one wrong step name in the troubleshooting table. It is ready to commit once the owner has decided on that finding; the live smoke run and the two manual live checks still have to be done after the deploy.
