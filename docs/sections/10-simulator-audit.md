# Section 10 — Simulator, load test and audit

**Track:** B   **Risk:** medium
**Master plan sections:** §19.1–19.3, §22, §11.13, §1.4 (plus §12.6 for the scenario, §14 for the stream, §25.3 for the smoke check)
**Status:** done on 2026-12-27, without `simulate.ts` (10.4)

Written in one go on 2026-12-27, because the submission is due at 12 AM IST. The questions and answers are in part 7.

## Goal

One command plays the judges' scenario (100 riders, 300 orders in 2 minutes) against the live server and proves with numbers that no order got two riders and no rider got too many orders. An admin can check the same rules in the database at any time.

## Part 1 — Scope

| # | What | Plan § | Batch |
|---|---|---|---|
| 1 | `GET /api/admin/audit`: ten checks in SQL | 19.1, 11.13 | B1 |
| 2 | `scripts/eval-scenario.ts`: the judges' scenario with chaos, its own checks, the numbers of §1.4, the audit, a report | 22.2, 19.2, 19.3, 1.4 | B1 |
| 3 | A run against the live server, results in `docs/load-test-report.md` and the README | 19.2 | B1 |
| 4 | `scripts/simulate.ts`: 200 orders, 100 moving riders at real speed (G2) | 22.1 | B2, only if time is left |
| 5 | `GET /api/admin/stats` | 11.13 | B2, only if time is left |

**Not in this section:** `GET /api/admin/orders` and `GET /api/admin/riders` (M1), rate limiting (Section 11), the dashboard (Section 12).

**G2 without B2:** the riders of `eval-scenario.ts` also move and send locations, and `--orders 200` is allowed. If B2 is dropped, this script is our answer to G2.

**What exists already:** the timeline in the Order JSON has the database time of READY, every offer, every end of an offer and the assignment. So the script can calculate the dispatch times without a new endpoint. `/metrics` on the live server is public and measures every route.

## Part 2 — Files and modules

| File | Change | Batch |
|---|---|---|
| `apps/api/src/modules/admin/audit.service.ts`, `audit.dto.ts` | New: the checks and their response | B1 |
| `apps/api/src/modules/admin/admin.controller.ts`, `admin.module.ts` | `GET /api/admin/audit` | B1 |
| `apps/api/test/integration/audit.int-spec.ts` | New | B1 |
| `scripts/load-client.ts` | New: HTTP requests with their times and status codes, reading a stream, signing a webhook. Shared with B2 | B1 |
| `scripts/load-report.ts` | New: pure functions for percentiles, dispatch times, the script's own checks and the Markdown text. Shared with B2 | B1 |
| `scripts/load-report.test.mjs` | New | B1 |
| `scripts/eval-scenario.ts` | New: arguments, riders, orders, chaos, end of the run | B1 |
| `package.json` | `npm run eval-scenario`, in B2 also `npm run simulate` | B1, B2 |
| `docs/load-test-report.md`, `README.md`, `docs/walkthrough.md`, master plan | Results and accepted changes | B1 |
| `scripts/simulate.ts` | New | B2 |
| `apps/api/src/modules/admin/stats.service.ts`, `stats.dto.ts`, controller, module, `test/integration/stats.int-spec.ts` | New or changed | B2 |

No new package (`fetch` of Node is built on `undici`), no new table, no migration, no new setting. The scripts run directly in Node, like `sign-webhook.ts`: no `enum`, and imports end with `.ts`.

## Part 3 — Interfaces and data flow

### `GET /api/admin/audit`

Admin only. The response is the one of §19.1: `{ ok, checked_at, checks: [{ name, ok, violations }] }`. It is always `200`, also with violations: the request itself worked. All checks run in one read-only transaction with `ONE_SNAPSHOT`, as in `delays.service.ts`. Otherwise an accept between two queries would look like a violation. `checked_at` is the database time. The audit covers the whole database, not only one run.

| Name | A violation is |
|---|---|
| `no_double_assignment` | an order with more than one `ACCEPTED` offer |
| `rider_matches_accepted_offer` | an order with a rider but without an `ACCEPTED` offer of this rider, or an `ACCEPTED` offer whose order has no rider or another one |
| `no_rider_over_capacity` | a rider with `active_orders > capacity` |
| `no_rider_over_capacity_recounted` | a rider with more READY and PICKED_UP orders than `capacity` |
| `rider_load_is_correct` | a rider whose `active_orders` differs from that count |
| `one_pending_offer_per_order` | an order with more than one `PENDING` offer |
| `no_late_accept` | an `ACCEPTED` offer with `responded_at >= expires_at`, or without `responded_at` |
| `one_order_per_idempotency_key` | a key without an order, or whose stored response names another order (M4) |
| `delivered_orders_have_a_rider` | a PICKED_UP or DELIVERED order without a rider |
| `webhook_events_processed_once` | an event with the result `processed` that does not have exactly one payment (M4) |

### The command

```bash
npm run eval-scenario -- <URL> [--riders 100] [--orders 300] [--seconds 120] [--near lat,lng]
                               [--no-delivery] [--skip-audit] [--report docs/load-test-report.md]
```

- `ADMIN_EMAIL` and `ADMIN_PASSWORD` come from the environment, never from an argument. The script logs in **before** the run, so a wrong password costs no run. Without them it stops, unless `--skip-audit` is given; the report then says that the audit did not run.
- `WEBHOOK_SECRET` from the environment, otherwise the public value of the brief.
- `--near` is by default a random place in the Atlantic, as in the smoke check. Orders left by one run could otherwise be offered to the riders of the next one, or to riders of the judges.
- `--no-delivery` is the hardest case for the capacity: nobody delivers, so 100 riders have room for only 200 of the 300 orders.
- Exit code 1 if a check fails or a target is missed.

### One run

1. Log in, read `/metrics`, create 100 riders, 20 restaurants and 100 customers with `POST /api/eval/actors`.
2. **Riders:** each sends a location at once and then every 5 s, and asks for offers every second. After an accept, the rider moves in a straight line to the restaurant and then to the customer, sends PICKED_UP and DELIVERED on arrival, and is free again after 10–30 s. This is faster than a real ride, on purpose: only then can 300 orders finish in minutes.
3. **Orders:** one every 0.4 s: create with an `Idempotency-Key`, pay with a signed webhook, READY at once. One run of these steps never waits for another one.
4. **Streams:** the customers of the first 50 orders open `/track` before READY.
5. **Chaos**, always on (§22.2):

| What | How often | Expected |
|---|---|---|
| Create request sent twice with the same key | 5 % of orders | `201`, same id |
| Webhook sent twice | 5 % of orders | `200`, then `409 DUPLICATE_EVENT` |
| Forged webhook, stale webhook | 10 each | `400 INVALID_SIGNATURE`, `400 SIGNATURE_EXPIRED` |
| Accept sent 5 times at once | 10 % of accepts | five times `200`, one assignment |
| Offer declined | 5 % | `200`, next rider |
| Offer ignored | 10 % | it disappears after 30 s, next rider |
| Offer accepted 1 s after `expires_at` | 3 % | `409 OFFER_EXPIRED` |
| Rider goes silent after 30 s, once they have delivered what they carry | 5 riders | from 65 s after the last location, no new offer |

6. **End:** the riders go on until every order is DELIVERED, at most 3 minutes after the last order (with `--no-delivery`: 60 s). Then the script reads every order, reads `/metrics` again, calls the audit and prints the report. A full run takes at most about 5 minutes.

### Checks of the script

These use only what the script saw from outside, as the judges' simulator does. They do not depend on the audit:

- For each order, at most one rider got a `200` for an accept, and it is the `rider_id` of the order.
- No rider carried more than `capacity` orders at the same time.
- None lost: every created order can be read, and is DELIVERED, or has a rider, or is READY and waiting. Orders that still wait are counted in the report.
- No 429, no 5xx, no request without an answer, and no status code other than the expected one.

### How each number of §1.4 is measured

| Number | Source |
|---|---|
| READY → first offer (p95 < 1 s) | Timeline: `STATUS_CHANGED` READY → first `OFFER_CREATED`. Only database time |
| READY → assignment without the rider's own time (p95 < 2 s) | Timeline: (READY → `RIDER_ASSIGNED`) minus the time in which an offer was open. Orders with `DISPATCH_NO_RIDER` waited for a free rider, so they are shown in a row of their own without a target (M2) |
| Ping (p95 < 50 ms) | `/metrics` after the run minus before: the share of `202` answers of the location route in the bucket `le="0.05"` must be at least 95 %. The time seen by the laptop is shown too, without a target (M3) |
| Ping → customer (p95 < 500 ms) | On the laptop's clock: ping sent → `location` event with the same coordinates received. It includes the way to Singapore and back |
| 429 and 5xx | Counted by the script |

## Part 4 — Edge cases and failure modes

| Case | Behaviour |
|---|---|
| A request gets no answer (network) | Counted and shown, and the run fails. Nothing is sent again, so that the report never hides a problem |
| A rider has no room | Cannot happen with one offer at a time; a `409 RIDER_AT_CAPACITY` is an unexpected status and fails the run |
| An offer expires while the accept is on its way | `409 OFFER_EXPIRED` is allowed if the accept was sent less than 1 s before `expires_at`; otherwise it fails the run |
| The clock of the laptop is wrong | Late accepts use `expires_in_seconds`, not the clock. The signature needs a clock that is right within 5 minutes |
| The laptop is too slow | The script measures the delay of its own event loop. Above 100 ms (p95), the report warns that the two numbers measured on the laptop are not reliable |
| `api` restarts or runs as more than one instance | The counters of `/metrics` start again or differ. If a counter is lower than before, the ping number is "not measured" and the run fails |
| Other traffic during the run | It is part of the ping number. The other numbers use only our own orders |
| The run is stopped with Ctrl+C | Nothing to clean up: riders go offline after 60 s, unpaid orders end after 15 min, waiting orders after 30 min |
| `/api/admin/audit` is slow | Postgres ends a query after 8 s, the answer is an error, and the run fails. With a few thousand orders this is not expected |
| Secrets | The report and the output contain no token, no password and no email |

**If the live run fails:** a wrong assignment, a lost order or a 5xx is fixed first, before anything else in the roadmap. A missed time target is written into the report as it is, and the owner decides.

## Part 5 — Test cases

**`audit.int-spec.ts`** (own database):
1. A database with orders in every status, an expired offer and a cancelled order after its assignment → `ok: true`, ten checks, all 0.
2. One case per check: the test drops the constraint or index that prevents it, writes the broken rows, and expects exactly this check to fail with the right number.
3. No token → 401, customer → 403.

**`load-report.test.mjs`**, with fixed timelines:
1. Percentiles with 1, 2 and 100 values, and without values ("not measured", never 0).
2. Dispatch time with one accept, with an expired and then an accepted offer, and with `DISPATCH_NO_RIDER`.
3. Two riders with a `200` for one order → failed. Three orders at once with a capacity of 2 → failed. A lost order → failed.
4. Ping share from two readings of `/metrics`; a counter that went down → not measured.

**By hand:** first 10 riders and 30 orders in 20 s against `npm run dev`, then the full run there, then live. The script itself has no automated run in CI: 5 minutes per push are too long.

**B2:** `stats.int-spec.ts` (counts, p50 and p95 with known times, no orders at all, 403). `simulate.ts` is tried by hand.

## Part 6 — Batch 2, short

- **`simulate.ts`:** arguments and behaviour of §22.1, built on `load-client.ts` and `load-report.ts`. Riders move at 15–30 km/h and send their speed. It also measures the error of the ETA at pickup (median and p90), as noted in Section 8. After the last order it waits up to 15 more minutes (M6). `--chaos` turns on the table of part 3.
- **`GET /api/admin/stats`:** `{ orders_by_status, time_to_assign_seconds: { p50, p95 }, expired_offers, riders_online }` for the last 24 hours. `riders_online` comes from Redis and is `null` if Redis fails. Response names are ours, because §11.13 names none.

## Part 7 — Mismatches and questions

**`docs/BRIEF.md`: no mismatch.** The brief does not say whether the judges' riders deliver, whether they send locations, or how fast they accept. Riders without locations go offline after 60 s, as M3 requires, and then get no new offers (known, §27).

**Mismatches with the master plan. None changes a decision of §26.** The owner accepted all recommendations on 2026-12-27; the master plan is updated with task 10.3.

| # | Where | Mismatch | Recommendation |
|---|---|---|---|
| M1 | §11.13 | `GET /api/admin/orders` and `GET /api/admin/riders` have no place in the two batches | Move them to Section 12, which needs them for the dashboard. `GET /api/orders` already shows an admin all orders |
| M2 | §1.4 | READY → assignment under 2 s is impossible for orders that wait for a free rider (left open in Section 7, M10) | Target only for orders without `DISPATCH_NO_RIDER`; the others get their own row |
| M3 | §1.4 | Ping under 50 ms does not say where it is measured. One way to Singapore and back takes about 90–120 ms from this laptop (measured today), so from here it can never be met | Measure in the server, show the laptop's number next to it |
| M4 | §19.1 | Two checks can never fail as written: a key row holds only one order, and the payments of one event are limited by a unique index | Use the stricter checks of part 3 |
| M5 | §25.3 | "Section 10 adds the audit" to the smoke check. The smoke check has no admin login | Leave it out. `eval-scenario` runs the audit. Correct §25.3 |
| M6 | §22.1 | "10 minutes are long enough for every order". An order created at the end, with a ride of 2–4 km at 15–30 km/h, needs up to about 15 minutes more | Keep the 10 minutes for creating orders, then wait up to 15 minutes. Only for B2 |
| M7 | §19.2, §22.2 | The script always writes `docs/load-test-report.md`. A local test run would overwrite the live numbers | Only with `--report` |
| M8 | §6, §7 | "Scripts using `undici`"; the two shared script files are missing in the list | Say "`fetch` of Node"; add the files |
| M9 | §22.2 | Nobody says what happens after the assignment | Deliver after 10–30 s by default; a second run with `--no-delivery` |

**Questions for the owner.** On 2026-12-27, the owner approved all recommendations (M1 to M9, Q1, Q4 to Q6). Still open, and needed before the live run: whether Railway is on the Hobby plan (Q2), and whether the admin login works there (Q3).

- Q1: Do you accept the recommendations M1 to M9?
- Q2: Is Railway already on the Hobby plan? D30 and `docs/deployment.md` ask for it before the final load test and judging, and judging starts after tonight. Recommendation: upgrade before the live run, so the numbers belong to the server that is judged.
- Q3: Do `ADMIN_EMAIL` and `ADMIN_PASSWORD` on `api` work on the live server? The audit needs them. Recommendation: you start the live run in your own terminal, so that the password never appears in this chat.
- Q4: May the live run be done twice, with and without delivery? Each leaves 220 test users and 300 orders in the live database. Recommendation: yes. The second run is the stronger proof for the capacity.
- Q5: What comes after B1? The brief gives up to 30 points for "any bonus feature, working live", and none is built yet. G2 has no points of its own in the checklist, and `eval-scenario.ts` covers most of it. Recommendation: rate limiting (Section 11) before B2.
- Q6: When do we stop with B2? Recommendation: B2 starts only if B1 is live and its run has passed by 22:00 IST; otherwise it is dropped and listed in the README as not built.

## Tasks

| ID | Task | Plan § | Files | Test | Risk |
|---|---|---|---|---|---|
| 10.1 | `GET /api/admin/audit` with ten checks | 19.1, 11.13 | `src/modules/admin/{audit.service,audit.dto,admin.controller,admin.module}.ts` | `audit.int-spec.ts` | medium |
| 10.2 | The judges' scenario with chaos, own checks, numbers and report | 22.2, 19.3, 1.4 | `scripts/{load-client,load-report,eval-scenario}.ts`, `package.json` | `load-report.test.mjs`, local runs | medium |
| 10.3 | Deploy, live runs, report, README, walkthrough answers, accepted changes of the master plan | 19.2, 25.3, 28 | `docs/load-test-report.md`, `README.md`, `docs/walkthrough.md`, `docs/TOMATO_LIVE_MASTER_PLAN.md` | The live runs | medium |
| 10.4 | The simulator with real speed and the error of the ETA | 22.1, 19.3 | `scripts/simulate.ts`, `package.json` | By hand | low |
| 10.5 | `GET /api/admin/stats` | 11.13 | `src/modules/admin/{stats.service,stats.dto,admin.controller,admin.module}.ts` | `stats.int-spec.ts` | low |

## Batches

- [x] **B1** — 10.1, 10.2, 10.3: the proof for the 20 points of dispatch. The run needs the audit on the live server, so they belong together. Order: 10.1 and 10.2 → local runs → push → live runs.
- [x] **B2** — only 10.5; 10.4 was dropped when the section was closed. Planned as: 10.4, 10.5, **only if time is left** (Q6): separate, because nothing else depends on it.

**Time for B1:** about 35 minutes plus the build on Railway, which was not measured, plus your approvals and any fixes. Writing the code and documents takes me about 5 minutes. The rest is waiting: about 5 minutes for the test suites (as in CI), 6 for the local runs, 7 for CI after the push, and up to 10 for the two live runs.

## Definition of done

- [x] All batch tests green, full suite green
- [x] Self-check done for every batch
- [x] Deployed; live run passed: audit without violations, own checks green, no 429, no 5xx
- [x] Numbers of §1.4 in `docs/load-test-report.md` and the README, also the missed ones
- [x] README, `.env.example` and `/docs` match the code
- [x] PROGRESS.md updated
- [x] Owner given explanation + judge questions
- [x] If B2 is dropped: written in the README and in PROGRESS.md

## Notes

**B1 (2026-12-27)**

- 10.1 done: `GET /api/admin/audit` with ten checks in one snapshot. Test: `audit.int-spec.ts`, with a broken case for every check.
- 10.2 done: `npm run eval-scenario`. Tests: `load-report.test.mjs`, and by hand on the laptop: a small run, then both full runs at the same time. 600 orders, no violation, no 429, no 5xx, all targets met.
- 10.3 done. The scenario with the final version met every target on the live server, and the audit there was green, read by the owner on the dashboard. The run without deliveries missed one target: 93.6 % of the locations within 50 ms instead of 95 %; it was not repeated with the final version.
- Changed while building: a request without an answer is never sent again, because the run fails anyway. "READY to the first offer" also has its target only for orders that never waited for a free rider, for the same reason as M2.
- Self-check: nothing found that needed a fix.
- Limit: the runs show that the server handles the judges' scenario. They do not search for the highest load that it can take.

**B2 and closing (2026-12-27)**

- 10.5 done together with the dashboard (Section 12): `GET /api/admin/stats`. Test: `admin-ops.int-spec.ts`.
- 10.4 (`simulate.ts`) not built. `npm run eval-scenario -- <URL> --orders 200` is our answer to G2: 200 orders and 100 moving riders. Not measured because of this: how exact the ETA is.
- Not built from the notes of Section 5: a list of payments with another amount and of second payments for ops. Both are stored.
- Question of Section 7 whether 10 database connections are enough: for the judges' scenario yes, there was no 503.
- Still open for the owner: Hobby plan (Q2).
