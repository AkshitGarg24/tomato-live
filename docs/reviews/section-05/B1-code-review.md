# Code review — docs/sections/05-payments.md — B1

Scope reviewed: tasks 5.1 (`sign()` / `verify()`) and 5.2 (`readEvent()`), plus the small extractions into `common/fields.ts` and `isStorable()`. No changes are staged.

## Checks run
- `npm test`: pass. 25 script tests and 677 Jest tests in 24 suites, including both new spec files.
- `npm run lint`: pass
- `npm run typecheck`: pass
- `npm run format:check`: pass
- Recalculated both hard-coded signatures in `signature.spec.ts` with `openssl dgst -sha256 -hmac whsec_aiopen_r2_test`: both match. The fixtures are independent of the code under test.
- Imported `signature.ts` directly with Node 26.15.1, without a build: works. `sign()` followed by `verify()` succeeds. Node prints a `MODULE_TYPELESS_PACKAGE_JSON` warning (finding 3).
- Searched the new source files and `apps/api/test/unit` for `expedia` and `tarmac`: no match. The diff touches no lockfile or config file.
- Integration tests not run: the batch has no database code or endpoint. The one existing production path it touches, `new-order.dto.ts`, only has helpers moved, with no change in logic.

## Findings
No blockers or major findings.

1. **Severity:** Minor
   **Where:** `apps/api/test/unit/webhook-event.spec.ts:75`
   **Problem:** The byte order mark in "may start with a byte order mark" is a literal, invisible character in the source. It is present now, but an editor, copy-paste or clean-up tool could remove it unnoticed.
   **Why it matters:** Without the character the test still passes, but no longer tests anything.
   **Suggested fix:** Write it as the escape `﻿` in the template string.

2. **Severity:** Minor (documentation)
   **Where:** `docs/sections/05-payments.md`, part 4, row "More than 32 levels", compared with `readEvent()` in `apps/api/src/modules/payments/webhook-event.ts:38-43`
   **Problem:** The plan says the level check runs before the validation library. The code runs it after. This is safe, because validation only receives the four known fields and `withoutNesting()` has already replaced any object or list in them with `null`. The tests with 400,000 levels confirm it, in both known and unknown fields.
   **Why it matters:** Behaviour is correct, but the approved plan describes a different mechanism, which could confuse the walkthrough.
   **Suggested fix:** Correct the sentence in the section file. No code change is needed.

3. **Severity:** Minor (for B3, not a defect in this batch)
   **Where:** `apps/api/src/modules/payments/signature.ts`, when run directly by Node
   **Problem:** `apps/api/package.json` has no `"type"`, so Node first tries CommonJS, then reparses the file as an ES module and prints a warning.
   **Why it matters:** `npm run sign-webhook` may show this warning on stderr. It does not affect the result.
   **Suggested fix:** Decide in task 5.7 whether to accept or suppress it. Do not add `"type": "module"` to the API package just for this, because it would change how the whole app is loaded.

## What was verified in the code
- **Contract:** the header format, the signed text `<t>.<raw body>` and the hex HMAC-SHA256 match `docs/BRIEF.md`. `t` is signed exactly as received.
- **Signature safety:** only 32-byte values reach `timingSafeEqual`, so it cannot throw. The order of checks (header, then time, then signature) matches master plan §15.2. The window is inclusive at 300 s in both directions.
- **Content rules:** the amount limits apply to the rounded paise and match the integer column. The storability check covers unknown fields and keys only for `payment.succeeded`, as decided in C1. An `order_id` that is not a UUID passes through for B2 to handle, as decided in C2.
- **Event id length:** the validator's `Length` counts emoji and variation selectors leniently. The longest accepted id is still about 1.8 kB, below the Postgres index limit of about 2.7 kB, so it cannot cause a 500.
- **Tests:** they cover the header table, the content table and the limits listed in part 5, including the failure cases.

## Summary
B1 does what tasks 5.1 and 5.2 describe, with no missing parts, unrequested features or contract deviations, and all checks I ran pass. **The batch is ready to commit.** The three findings are minor: a quick test-robustness fix, a wording correction in the plan, and a note for B3.
