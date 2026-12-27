# Section 12 — Frontend

**Track:** A   **Risk:** low
**Master plan sections:** §20, §11.13
**Status:** in progress

Started on 2026-12-27, a few hours before the deadline. Reduced to one screen, the ops dashboard, and built without a separate design because of the deadline.

## Goal

An admin sees the riders, the orders and the result of the audit live on one page.

## Tasks

| ID | Task | Plan § | Files | Test | Risk |
| --- | --- | --- | --- | --- | --- |
| 12.1 | `GET /api/admin/stats` and `GET /api/admin/riders` (from Section 10) | 11.13 | `src/modules/admin/{ops.service,ops.dto,admin.controller}.ts` | `admin-ops.int-spec.ts` | low |
| 12.2 | The dashboard, served by the API and part of the Docker image | 20 | `apps/web/`, `apps/api/src/web.ts`, `Dockerfile` | `check-image.mjs`; by hand in Chrome, also at phone width | low |

## Batches

- [x] **B1** — 12.1, 12.2

## Notes

- Live on 2026-12-27; the owner logged in and the audit was green.
- The page itself has no automated test, only a look at it in the browser with a running scenario.
- Helmet sent no `Referer`, and OpenStreetMap asks for one. The policy is now `strict-origin-when-cross-origin`.
- Not built: customer, restaurant and rider screens, demo accounts, surge zones, `GET /api/admin/orders` (not needed).
