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

- [x] **B1** — 11.1

## Decided while building

- `@nestjs/throttler` as planned, with a small Redis store of our own instead of a second package.
- Live on 2026-12-27: the 6th registration and the 11th question got a 429, an invented `X-Real-IP` did not help, smoke check 9 of 9, and the judges' scenario got no 429.
- Found by that run: only 87.1 % of the locations were answered within 50 ms, instead of 96.6 % before. The limits of 1,500 are therefore counted in memory now; with that, the live scenario reached 96.8 %.
- Without Redis, nothing is limited.
- The address comes from `X-Real-IP`. Railway replaces this header at its edge, and the number of its proxies is not fixed, so counting proxies in `X-Forwarded-For` would be wrong. This comes from answers in Railway's forum. To check on the live server.
- Tests of other parts run without limits, because all their requests come from one address.

## Definition of done

- [x] Full suite green
- [x] Deployed; the 11th question gets a 429 on the live server, and an invented `X-Real-IP` does not help
- [x] The judges' scenario still gets no 429
- [x] README and `/docs` match the code
- [x] PROGRESS.md updated
