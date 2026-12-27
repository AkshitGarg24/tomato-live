# Section 11 — Bonus

**Track:** B   **Risk:** medium
**Master plan sections:** §17.4, §18
**Status:** in progress

Started on 2026-12-27, a few hours before the deadline. The owner asked to go on without waiting, so rate limiting was built directly from §17.4, without a design of its own.

## Goal

At least one bonus feature works on the live server. Order: rate limiting → batching → surge.

## Tasks

| ID | Task | Plan § | Files | Test | Risk |
| --- | --- | --- | --- | --- | --- |
| 11.1 | Rate limiting | 17.4 | `src/common/rate-limit/`, `src/modules/auth/auth.module.ts`, `src/bootstrap.ts`, all controllers with a limit of their own | `rate-limit.int-spec.ts` | medium |
| 11.2 | Batching, only if time is left | 18.1 | – | – | high |
| 11.3 | Surge, only if time is left | 18.2 | – | – | high |

## Batches

- [ ] **B1** — 11.1

## Decided while building

- `@nestjs/throttler` as planned, with a small Redis store of our own instead of a second package.
- Without Redis, nothing is limited.
- The address comes from `X-Real-IP`. Railway replaces this header at its edge, and the number of its proxies is not fixed, so counting proxies in `X-Forwarded-For` would be wrong. This comes from answers in Railway's forum. To check on the live server.
- Tests of other parts run without limits, because all their requests come from one address.

## Definition of done

- [ ] Full suite green
- [ ] Deployed; the 11th question gets a 429 on the live server, and an invented `X-Real-IP` does not help
- [ ] The judges' scenario still gets no 429
- [ ] README and `/docs` match the code
- [ ] PROGRESS.md updated
