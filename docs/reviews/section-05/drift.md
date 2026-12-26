# Drift report — 2026-12-26

Scope: Sections 1 to 4, plus Section 5 treated as done, including uncommitted changes in the working tree. All file paths are under the repository root.

## Contract mismatches (BRIEF.md)
- None. The webhook path, body, `X-Signature` format, signed text (`<t>.<raw body>`) and secret match the brief. So do the shapes of `POST /api/eval/actors`, the order fields `id`, `status` and `total`, and "accept only after payment". Contract endpoints that belong to Sections 6 to 9 are not built yet and were not counted.

## Drift

1. **Doc:** OpenAPI, descriptions of `POST /api/payments/webhook` and `POST /api/mock-provider/pay`  **Code:** `apps/api/src/modules/payments/webhook.service.ts:143-153`; the texts are in `apps/api/src/modules/payments/webhook.controller.ts:25-27` and `apps/api/src/modules/payments/mock-provider.controller.ts:29-31`
   **Mismatch:** `/docs` says "A successful payment moves the order to ACCEPTED". The code also answers `200` with `result: "processed"` in two cases where the order does not become ACCEPTED:
   - The order is cancelled and unpaid: it stays CANCELLED, with `REFUND_PENDING`.
   - The order is already paid: nothing changes, and the payment is recorded as `DUPLICATE_PAYMENT`.

   Master plan §15.4 describes both cases, but `/docs` does not. A client could read "processed" as "accepted".
   **Fix in:** code (Swagger text only). The behaviour is as designed.

2. **Doc:** OpenAPI, schema `PaymentDataDto`  **Code:** `apps/api/src/modules/payments/webhook.dto.ts:61` and `:67-72` (schema), `:23-32` (amount check); `apps/api/src/modules/payments/webhook.service.ts:125`
   **Mismatch:** the schema is stricter than the code in two places:
   - `order_id` has `format: uuid`, but any non-blank text is accepted and gets `200 ignored` with `ORDER_NOT_FOUND` (§11.10).
   - `amount` has `minimum: 0.01`, but the limit applies to the rounded paise (§15.4), so 0.005 passes validation. I confirmed this with a request to the built app.

   **Fix in:** code (Swagger text only). Add a description to each field; the validation follows the plan.

3. **Doc:** `docs/walkthrough.md`, "How are forged webhooks rejected?"  **Code:** `apps/api/src/modules/payments/signature.ts:31-36`
   **Mismatch:** the text says that a wrong signature or a changed `t` gets `400 INVALID_SIGNATURE`. The time window is checked before the signature. A forged webhook, or one with a changed `t`, therefore gets `400 SIGNATURE_EXPIRED` if `t` is more than 300 s away. The section file (part 3, "Signature header") states this correctly.
   **Fix in:** doc. Add "if `t` is within the time window"; the order of checks is fixed in §15.2.

4. **Doc:** `docs/TOMATO_LIVE_MASTER_PLAN.md` §4.3, permission matrix  **Code:** `apps/api/src/modules/payments/mock-provider.controller.ts:24-26`, `apps/api/src/modules/payments/mock-provider.service.ts:40`
   **Mismatch:** §4.1 lists "Pay" as a customer action, but the matrix has no row for it. The code allows `POST /api/mock-provider/pay` only for the customer's own order, and answers 403 for all other roles, including admin.
   **Fix in:** doc. Add a row: customer own, all others forbidden, eval mode only.

5. **Doc:** `docs/TOMATO_LIVE_MASTER_PLAN.md` §15.5  **Code:** `scripts/sign-webhook.ts:107-111`, `apps/api/src/modules/payments/mock-provider.service.ts:43`
   **Mismatch:** §15.5 says that the script "does the same from the command line". It differs in two ways:
   - Every run uses a new event id, `evt_cli_<uuid>`. Paying the same order in two runs gives `200` and a `DUPLICATE_PAYMENT`, not `409 DUPLICATE_EVENT` as with the mock provider.
   - It needs neither eval mode nor a customer token.

   The section file describes the event id correctly.
   **Fix in:** doc. One sentence about the event id is enough.

6. **Doc:** `docs/TOMATO_LIVE_MASTER_PLAN.md` §7, line for `common/`  **Code:** `apps/api/src/common/`
   **Mismatch:** the list names only the folders. It leaves out the shared files `money.ts`, `earth.ts`, `fields.ts` (new in Section 5), `with-timeout.ts` and `startup-line.ts`.
   **Fix in:** doc. Minor; add "and small shared helpers (money, distance, fields)".

Not counted as drift: `docs/PROGRESS.md` and `docs/sections/05-payments.md` still say "in progress", with open boxes in the definition of done. That is expected until the section is closed.

## What was checked

**Run, all passing**
- API unit tests: 677. Script tests: 35.
- Integration, race and contract suites matching payments, mock provider and order status: 140 tests in 6 suites, against real containers. I did not run the rest of the integration suite.
- Lint, format check, typecheck, migration check and registry check.

**OpenAPI and requests**
- I generated `/docs-json` from the existing build, which is as new as the source, and compared its endpoints and status codes with the code.
- Requests to that build gave 413, 415, `VALIDATION_FAILED` and `SIGNATURE_EXPIRED` as documented.

**By reading**
- Every variable in `.env.example` exists in `AppConfig`, and the reverse. Those for dispatch and AI are validated but not used until later sections.
- The hash `3842e289` in `docs/deployment.md` is correct for the secret of the brief.
- The smoke check has seven checks, as `docs/deployment.md` says.
- The transaction, lock order, log lines, metric labels and duplicate handling match §15, both ADRs and the section file.

**Not checked**
- The live deployment and the Railway settings.
- The README commands: compared with the scripts, but not run from a fresh clone.

## Summary
The code matches the brief, and the payment design is implemented as documented. I found six small mismatches, and none needs a change in behaviour. Items 1 to 3 are worth fixing before the section is closed, because judges will read `/docs` and the walkthrough; items 4 to 6 are small corrections in the master plan.
