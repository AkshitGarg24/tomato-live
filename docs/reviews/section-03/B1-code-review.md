# Code review — docs/sections/03-auth-eval.md — B1

## Checks run
- `npm run lint`: pass
- `npm run typecheck`: pass
- `npm test`: pass (18 script tests; 11 suites / 136 unit tests)
- `npm run test:integration`: pass (10 suites / 126 tests, including the 10 parallel registrations)
- `npm run check:migrations`: pass (migrations match the schema)
- `npm run check:registry`: pass (every package comes from registry.npmjs.org)
- `npm run format:check`: pass
- Search of `apps/`, `package.json` and `package-lock.json` for company-internal names in tracked files, plus reading the new files: nothing found
- CRLF search in `apps/api/src` and `apps/api/test`: nothing found
- Read-only probe of the built `LoginDto` through the real validation pipe with a malformed Unicode email: throws `URIError` (finding 1)

## Findings
1. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/src/modules/auth/auth.dto.ts:14` (`@IsEmail()`, used by both login and register)
   **Problem:** An email containing a lone Unicode surrogate, such as the valid JSON body `{"email":"\ud800a@example.com","password":"xxxxxxxx"}`, makes the `validator` library call `encodeURI`, which throws `URIError: URI malformed`. I confirmed that this error leaves `createValidationPipe()` as it is. `ApiExceptionFilter` maps an error that is neither an `HttpException` nor marked `expose` to 500, so the caller should get `500 INTERNAL_ERROR` instead of `400 VALIDATION_FAILED`. I tested the pipe directly, not the full HTTP request.
   **Why it matters:** Two public endpoints return a server error for bad client input and write an error log line with a stack. The name field already has a guard against this kind of 500 (the zero character). No data is damaged.
   **Suggested fix:** Reject malformed strings before `IsEmail` runs. For example, have the email `@Transform` return a value that fails validation when `!value.isWellFormed()`. Add this case to the `refuses $field = $value` table and to the login tests.

2. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/src/common/logger/logger.ts`, `hideQueryValues`
   **Problem:** The hook removes query values only when the `DrizzleQueryError` is the first log argument or its `err` property. If a later error wraps it (`new Error('...', { cause: queryError })`), or it is logged under another key, it is not cleaned. The pino error serializer adds the messages and stacks of all causes to the line, so a wrapped error would print the values, including an email and a password hash.
   **Why it matters:** Nothing in this batch wraps a query error, so nothing leaks today. Later sections (worker, eval hook) could reintroduce the leak without any test failing. This is from reading the hook and the serializer; I did not run it.
   **Suggested fix:** Walk the `cause` chain and clean every `DrizzleQueryError` in it, with a test for a wrapped error. Otherwise, state the limit in the function's comment.

## Summary
The batch does what tasks 3.1 and 3.2 ask, and I found no blocker or major problem. Tokens are limited to HS256, both guards are global and run in the right order, and duplicate registration is decided by the database constraint. Failed logins give one answer and always do one hash check. The tests cover the failure cases listed in the tasks. **The batch is ready to commit**; finding 1 is a small fix worth making first, and finding 2 can be fixed now or recorded for later.
