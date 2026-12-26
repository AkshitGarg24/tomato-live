# Code review — docs/sections/05-payments.md — B3

## Checks run
- `npm run typecheck` (now also runs `tsc -p scripts`): pass
- `npm run lint`: pass
- `npm run format:check`: pass
- `npm test`: pass. 33 script tests, 8 of them for `sign-webhook`; 677 unit tests in 24 suites
- `npm run test:integration`: pass. 441 tests in 23 suites, including `mock-provider.int-spec.ts`, the races and the contract test
- `npm run check:registry`: pass, every package comes from the public npm registry
- `npm run check:migrations`: pass
- `npm run sign-webhook` against a closed local port, and with `--amount -5`: exit code 1 both times, with a message (see finding 1)
- Not run: `npm run image:build` and `npm run check:image`, the script against a real running server, and anything on the live deployment

## Findings
1. **Severity:** Minor
   **Where:** `scripts/sign-webhook.ts`, `reasonOf()`
   **Problem:** The function uses the cause of a failed `fetch()` only if the cause has a `code`. Otherwise it prints the outer message. I ran the script with `http://127.0.0.1:1`, and it printed only `No answer: fetch failed`.
   **Why it matters:** The function exists to avoid this message, and part 4 of the section file asks for "a clear message" when the server cannot be reached. Common cases such as `ECONNREFUSED` have a code and work. The exit code is correct in every case, so only the explanation is lost.
   **Suggested fix:** If the cause is an `Error` without a `code`, print `cause.message`. Use the outer message only when there is no cause.

No blocker or major finding.

### Checked without a finding
- **Tasks:** 5.6 and 5.7 are built as described in parts 3 to 5 of the section file. I found no missing piece and no unrequested feature. The README, the command list in `CLAUDE.md` and the smoke check do not mention these features yet; the plan assigns that to 5.8 (B4).
- **Contract:** the webhook path, header format, signed text, body fields and public secret match `docs/BRIEF.md`.
- **Access:** token and role are checked by global guards, then eval mode, then the body. Ownership is checked with `getVisible()`, so a foreign order and an unknown order get the same 404.
- **Target of the internal request:** the host is fixed to `127.0.0.1` and the port comes from the socket, so the client cannot choose where it goes. Redirects are not followed.
- **Request id:** the forwarded id was already checked or replaced by the middleware, so it cannot inject a header.
- **Transactions and connections:** the transaction that reads the order ends before the HTTP call, so no database connection is held while waiting. The mock provider writes nothing itself.
- **Repeated payments:** the event id is fixed and built from the loaded order. Repeated clicks and capital letters in the id therefore cannot pay twice.
- **Timeout:** 20 s with an abort signal. A test shows that the payment can still succeed after the client got the 500, and that another try then gets 409.
- **Secrets:** the signature is not in the failure log, and the script never prints the secret. Both are tested.
- **Test quality:** the script tests calculate the signature themselves instead of using `sign()`. They cover wrong answers, an ignored event, an unreachable server and wrong arguments.
- **Independence and cross-platform:** the changes contain no company tool, host or package scope. The lock file change only declares the existing `@types/node` in the root. The new npm script has no bash-only syntax, and import paths match the file names.

## Summary
The batch does what tasks 5.6 and 5.7 require, and all checks that I ran pass. The only finding is a minor one about an unclear error message in the command-line script. **The batch is ready to commit**; the finding can be fixed now or left, as the owner decides.
