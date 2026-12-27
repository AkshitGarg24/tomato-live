# Progress Log

> Updated at the end of every work session (by Claude Code or by hand). This file keeps the claude.ai chat and Claude Code in sync: paste or upload it into either one to share the current state. **This file owns the roadmap**; the master plan does not.

## Current status

- **Current section:** 13 — Polish 🟨 in progress: README, `ARCHITECTURE.md`, demo users and ADRs are written. Next: publish, create the demo users on the live server, submit. Sections 1 to 10 are done (`docs/sections/`). Of Section 11, rate limiting is live; of Section 12, the ops dashboard is live. **Skipped because of the deadline:** `simulate.ts` (Section 10), three live checks by hand (end of the Section 9 file). **Open for the owner:** Hobby plan, uptime monitor
- **Master plan version:** v2.1 (2026-12-21, after Elephant-Goldfish review and consistency check), with the changes of 2026-12-22, 2026-12-24, 2026-12-25, 2026-12-26 and 2026-12-27 in the change log
- **Live URL:** <https://api-production-30caa016.up.railway.app>
- **Last updated:** 2026-12-27

## Roadmap

| # | Section | Master plan § | Status |
|---|---|---|---|
| 1 | Foundations: structure, NestJS, Postgres + Redis, error format, logging, `/docs`, health, Docker, CI, **first deploy** | 5, 6, 7, 10.1–10.2, 23–25 | ✅ |
| 2 | Database schema: tables, constraints, indexes, migrations | 8 | ✅ |
| 3 | Auth & roles, restaurants & menu, `POST /api/eval/actors` | 4, 11.1–11.2, 11.11, 17.1–17.2 | ✅ |
| 4 | Orders & state machine: create (optional idempotency), transitions, cancellation, timeline | 9, 10.5–10.6, 11.3–11.5 | ✅ |
| 5 | Payments: signed webhook, stale / forged / duplicate (409), mock provider, signing script | 15, 11.10, 11.14 | ✅ |
| 6 | Rider locations: Redis GEO, last-seen, search for nearby riders, BullMQ setup, offline sweeper | 13, 11.7 | ✅ |
| 7 | Dispatch: queue, worker, offers, expiry, accept / decline, matcher, sweepers, `GET /offers`, race tests | 12, 11.8–11.9, 21 | ✅ |
| 8 | Live tracking & ETA (SSE) | 14, 11.6 | ✅ |
| 9 | AI support: Gemini tools, status check, fallback, delay classifier, `GET /api/admin/delays` | 16, 11.12 | ✅ |
| 10 | Simulator, load test, invariant audit, admin stats | 19.1–19.3, 22, 11.13 | ✅ |
| 11 | Bonus: rate limiting → batching → surge | 17.4, 18 | 🟨 |
| 12 | Frontend: ops dashboard → customer → restaurant → rider | 20 | 🟨 |
| 13 | Polish: README, ADRs, walkthrough doc, final check of the documents, final load test | 19.5, 28, 29 | 🟨 |

Status legend: ⬜ not started · 🟨 in progress · ✅ done (tests green + deployed)

**Definition of done for every section:** tests pass, deployed to the live URL, this file updated, plain-language explanation and likely judge questions given to the owner.

**How sections are built:** `docs/WORKFLOW.md`. Each section's plan / design lives in `docs/sections/NN-name.md`.
- **Track A (low — 1, 2, 3, 12, 13):** plan mode → owner approves.
- **Track B (medium/high — 4–11; high = 4, 5, 7):** main session drafts part by part → owner approves.
- **Every batch:** plan (plan mode) → build (default mode) → self-check → close.

**Independent reviews** (until Section 9, batch B2):
- ✅ Master plan reviewed with the Elephant-Goldfish plugin (`/egm:egm-review`) — 2026-12-21, outcomes below.
- From 2026-12-22 the plugin is not used (blocked by the development machine's enterprise policy). Reviews use the project's subagents in `.claude/agents/`: `code-reviewer` every batch, `design-reviewer` for Track B designs, `drift-checker` when closing each section and before submission. Reports go in `docs/reviews/`.
- From 2026-12-27, after Section 9 batch B2, no reviewer agents are used, because of the deadline. The main session checks its own work (`docs/WORKFLOW.md` §5).

## Decisions

All decisions with full wording are in the master plan §26. **No open decisions.**

Decided on 2026-12-21: D30 (hosting = Railway; since 2026-12-24 free trial first, Hobby before judging), D9 (duplicate webhook event → 409 DUPLICATE_EVENT), D10 (payment is the only way to ACCEPTED; no switch), D13 (Idempotency-Key optional), D19 (only pings decide online for new offers; accept always allowed). Decided on 2026-12-22: D34 (the SSE stream takes the token only from the `Authorization` header). Decided on 2026-12-24: D35 (one restaurant per owner), D36 (migrations run before each deploy of `api` and `worker`, with a lock). Decided on 2026-12-25: D37 (first admin from environment variables), D38 (lowercase emails). Extended on 2026-12-26: D17 (when a client `total` is used), D31 (60 s for missed jobs of older orders). All other decisions: as in master plan §26.

## Change log

- **2026-12-27 — Section 10 closed**: §7, §22.1, §25.4 (`simulate.ts` is not built). No decision of §26 changed.
- **2026-12-27 — Section 12**: §11.13, §20 (only the ops dashboard is built; no `GET /api/admin/orders`), §17.4 (high limits are counted in memory). No decision of §26 changed.
- **2026-12-27 — Section 11, batch B1**: §17.4 (no limit without Redis, address from `X-Real-IP`, `/health` not limited), §23. No decision of §26 changed.
- **2026-12-27 — Section 10, batch B1**, approved by the owner (M1 to M9): §1.4 (where each number is measured; dispatch targets only for orders that never waited), §6, §7, §11.13 (lists of orders and riders move to Section 12), §19.1 (two stricter checks), §19.2, §22, §25.3 (no audit in the smoke check). No decision of §26 changed.
- **2026-12-27 — Section 9, batch B3**, approved by the owner: §16.5 (a verb ends the effect of "not" or "will", names that could be a sentence stay in the text, hours are rejected). No decision of §26 changed.
- **2026-12-27 — Workflow v4 (no reviewer agents)**, decided by the owner because the submission is a few hours away: `docs/WORKFLOW.md`, `CLAUDE.md`, §7 and §29 of the master plan. A self-check by the main session replaces the three agents. Tests, the owner's approval and the live check stay. No design decision changed.
- **2026-12-27 — Gemini instead of OpenAI**, decided by the owner: §2.3, §5.1, §6, §7, §16.2, §16.3, §16.5, §16.6, §17.4, §21, §23, §24, §25.3, §27, §29, and `CLAUDE.md` (allowed services, tech stack). Package `@google/genai`, model `gemini-3.5-flash-lite`, free tier only. The model no longer gets the first name of the rider, because the terms of the free tier forbid personal information. The settings in the code are renamed in B4. The brief names no provider. No decision of §26 changed.
- **2026-12-27 — Section 9, batch B2**, approved by the owner: §11.13 (`since` needs a time zone, `minutes_past_promise` is rounded up). The README names the `delay` event now, not only in B5. No decision of §26 changed.
- **2026-12-27 — Section 9, batch B1**, approved by the owner: §16.4 (the ride can give the reason only once a rider is assigned), §25.3 (running jobs get 3 s per worker module, because there are three now), §8.3 (`rider:{id}:stop` also has the last ping seen, so that a silence never counts as standing still). No decision of §26 changed.
- **2026-12-27 — Section 9 design**, approved by the owner part by part. Part 1: §11.13 (`GET /api/admin/delays` is built in Section 9), §8.3, §16.4 (the delay check remembers where a rider stopped; pings do not change). Part 3: §24 (default model `gpt-6-luna`), §16.4 (the stage that lost the most time gives the reason if no rule matches; `OFFERS_NOT_ACCEPTED` before `NO_RIDER_AVAILABLE`; `null` instead of `ON_TIME` in the database; only the job stores the reason), §8.2, §11.12, §16.2 (newest order, also if it has ended; `NO_ORDER`; other field names). Part 5: §16.6 (target of the evaluation). Comparison with the plan (M1–M18): §5.5, §7, §12.7 (the delay check belongs to `support`), §8.2, §14.2 (event `DELAYED`, also for another reason), §11.12 (errors, limits, `null`), §12.8 (only late orders get a reason), §16.3 (minutes, what OpenAI gets, settings), §16.5 (passed statuses are allowed), §23, §25.3 (log lines, metric, smoke check); `CLAUDE.md`: a question may wait for OpenAI inside the request. Design review (`docs/reviews/section-09/`, 27 findings, all resolved with the owner): §5.5, §16.4 (the delivery sets the final reason; at most one event in 2 minutes; Redis failure during a run), §16.3 (time limit, cancel reasons), §16.5 (past form, minutes and "on time" are checked too), §11.12, §23. No decision of §26 changed.
- **2026-12-27 — Master plan matched to Section 8** after the drift check (`docs/reviews/section-08/drift.md`), approved by the owner: §5.5 (`orders` reads the latest positions), §8.3 (what is published), §10.3, §10.4, §11.6 (all cases of a 503 for a new stream), §14.3 (speed, rider without a position, smoothing), §25.3 (time limit and order at shutdown), §27 (missed events are found within 30 s); also ADR 0001. No design decision changed.
- **2026-12-27 — Section 8, batch B5**, approved by the owner: only the section file changed (race T2 runs 10 rounds in the suite). The master plan and the decisions of §26 did not change.
- **2026-12-27 — Section 8, batch B4**, approved by the owner: only the section file changed (a ping does not wait for a reading; more failures of Postgres give a new stream a 503). The master plan and the decisions of §26 did not change.
- **2026-12-27 — Section 8, batch B3**, approved by the owner: §23 (log line `tracking.stream_failed`), §14.1 (a new stream that waits more than 5 s for its turn to read gets a 503). No decision of §26 changed.
- **2026-12-27 — Section 8, batch B2**, approved by the owner: §23 (log lines `redis.listener_lost`, `redis.listener_back`, `redis.listener_failed`). No decision of §26 changed.
- **2026-12-27 — Section 8, batch B1**, approved by the owner: §23 (log line `order.position_failed`). Race test D5 of Section 7 no longer compares the times of two offers of a rider, because it failed now and then, also with the code before this batch: an offer reads the clock before it waits for the accept of the one before, so its `created_at` can be some milliseconds earlier than that `responded_at`. The unique index `offers_one_pending_per_rider` still prevents two open offers, and D5 still checks that a rider never sees more than one. No decision of §26 changed.
- **2026-12-27 — Section 8 design**, approved by the owner part by part. Part 1: §14.2 (an open stream checks its order every 30 s; the `delay` event comes with Section 9). Part 2: §14.1 (`location` and `eta` repeat the id of the latest timeline event, because Nest would number them itself). Part 3: §14.1, §14.2 (`snapshot` on every connect, also after missed events; it is the Order JSON plus `order_id` and `rider_location`). Part 4: §10.3, §10.4, §11.6 (503 for a new stream while Redis is down), §14.1 (the stream of a rider closes when their offer ends without an accept). Comparison with the plan (M1–M14): §5.1, §5.4, §14.1 (messages other than positions are a signal to read from Postgres; missed messages are found within 30 s), §8 and `CLAUDE.md` (server clock for the order of pings and the ETA after a ping), §11.6 (`Cache-Control`, errors), §12.4 (position and ETA are added to an answer after the commit), §14.2 (`order_id` and `at` in every event, meaning of `status: READY`), §14.3 (smoothing, speed, rider without a position), §23, §25.3 (log lines, metric, shutdown, smoke check). Design review (`docs/reviews/section-08/`, 19 findings, all resolved with the owner): §11.6 (503 during the shutdown), §14.1 (no rider position for an order that has ended; at most 3 reads of streams at a time), §14.2 (`location` right after `assignment`). No decision of §26 changed.
- **2026-12-27 — Master plan matched to Section 7** after the drift check (`docs/reviews/section-07/drift.md`), approved by the owner: §5.5 (`riders` calls no module), §12.4, §28 (deadlocks are rare and repeated; refunds lock orders themselves), §12.5, §28 (at most one of accept and expiry succeeds), §12.7 (locked orders wait for the next refund run). No design decision changed.
- **2026-12-27 — Section 7, batch B6**, approved by the owner: §12.7 (housekeeping refunds first, then deletes old keys), §23 (log lines `order.timed_out`, `housekeeping.done`, `sweeper.item_failed`). No decision of §26 changed.
- **2026-12-27 — Section 7, batch B5**, approved by the owner: §23 (`location.carried_failed` also when an order could not be removed). No decision of §26 changed.
- **2026-12-26 — Section 7, batch B3**, approved by the owner: §23 (log line `location.carried_failed`). No decision of §26 changed.
- **2026-12-26 — Section 7, batch B2**, approved by the owner: §12.3 (4 searches in total when all candidates are taken). No decision of §26 changed.
- **2026-12-26 — Section 7, batch B1**, approved by the owner: §12.3 (the search also goes on while all available riders are busy), §23 (log line `job.retried`). No decision of §26 changed.
- **2026-12-26 — Section 7 design**, approved by the owner part by part. Part 1: §9.1, §9.3, §9.4, §12.7, §12.8 (the system cancels and refunds an order that is READY without a rider for 30 minutes), §23 (the API reports the metrics of the worker). Part 2: §5.5, §7 (`queue/jobs.service`; `orders` calls `location`). Part 3: §10.4, §11.9 (a late accept always gets `OFFER_EXPIRED`), §12.2 (10 s pause before the same rider gets the same order again; the rest of D6 stays), §12.5 (matcher after an accept, order of the waiting orders). Part 4: §12.5 (the eval hook starts no matcher job, which replaces the note of Section 3; order of the waiting orders, changed again by the design review). Part 5: §21 (race test 2 without the PENDING indexes). Comparison with the plan (M1–M12): §5.4, §8.2, §11.9 (answer and errors of decline), §12.3 (deduplication instead of a job id, more than 50 riders, search again), §12.4, §12.5 (time read once after the lock, `SEARCHING` after a decline or expiry), §19.3, §21 (race test 1), §23, §25.3, §28. Left to Section 10: how the target "READY to assignment" (§1.4) counts orders that wait for a free rider. Design review (`docs/reviews/section-07/`, 19 findings, all resolved with the owner): §5.4, §12.5, §12.7 (fresh orders first, older ones retried every 60 s; the matcher runs the normal dispatch, so that the nearest rider wins), §12.3 (capacity checked again after the `INSERT`). **D31 extended** (§26, §27): missed jobs of orders that are READY for 2 minutes or longer are repaired within 60 s. No other decision of §26 changed.
- **2026-12-26 — Master plan matched to Section 6** after the drift check (`docs/reviews/section-06/drift.md`), approved by the owner: §7 (content of `queue/`), §25.3 (running jobs get at most 5 s at shutdown). No design decision changed.
- **2026-12-26 — Section 6, batch B3**, approved by the owner: §23 (log lines `job.failed` and `job.register_failed`). No decision of §26 changed.
- **2026-12-26 — Section 6 design**, approved by the owner part by part. Part 2: §5.5, §7 (the offline sweeper belongs to `location`, not to `dispatch`; folder `queue/`). Part 3: §11.7 (latitude within ±85, unknown `heading` and `speed`), §13.1 (`type` and `speed` in the published message). Part 4: §10.3, §11.7 (503 for a ping while Redis is down). Comparison with the plan (M1–M13): §5.4 (a ping publishes no ETA), §8.3 (writers of the channels), §10.1 (exceptions for the latitude), §10.4 (503 for a ping), §12.7, §27 (sweepers are registered again after a reconnect), §13.1 (one Redis transaction, 60 s or more), §13.2 (one script), §23, §25.3 (log lines, smoke check), roadmap row 6; `CLAUDE.md`: last-seen times use the server clock, as §8 says. Left to later sections: how Section 7 asks for more than 50 riders (§12.3), and the data for `RIDER_STATIONARY` in Section 9 (§16.4). Design review (`docs/reviews/section-06/`, 22 findings, all resolved with the owner): §23 (metric for overdue riders). No decision of §26 changed.
- **2026-12-26 — Master plan matched to Section 5** after the drift check (`docs/reviews/section-05/drift.md`), approved by the owner: §4.3 (row for the mock provider), §7 (shared helpers in `common/`), §15.5 (event id and access of the script). No design decision changed.
- **2026-12-26 — Section 5, batch B3**, approved by the owner: §23 (log line `mock_provider.failed`). No decision of §26 changed.
- **2026-12-26 — Section 5, batch B1**, approved by the owner: §10.4 (`VALIDATION_FAILED` has no `fields` for broken characters or too many levels in an unknown field of a webhook). No decision of §26 changed.
- **2026-12-26 — Section 5 design**, approved by the owner part by part. Part 2: §15.2 step 1 (a raw body parser only for the webhook path, instead of Nest's `rawBody` option, which parses the JSON before the signature is checked). Part 3: §15.4 (a payment after the cancellation is in the timeline), §15.5 (fixed event id of the mock provider). Part 4: §11.10 (invalid body, `order_id` that is not a UUID), §15.4 (limits of `amount`; the owner confirmed that D26 covers different amounts, not invalid ones). Comparison with the plan (M1–M10): §5.4 (signature checked before the transaction), §5.5 (row of `payments`), §7 (`scripts/tsconfig.json`), §11.10 (`received` in every 200; 413, 415, 503), §11.14 (answer of the mock provider), §12.4 (event before order), §15.3 (order lock), §15.4 (already refunded orders), §25.3 (payment in the smoke check); `CLAUDE.md`: the webhook time window uses the server clock, as §8 says. Design review (`docs/reviews/section-05/`, 20 findings, all resolved with the owner): §15.4 (limits of `amount` apply to the rounded paise), §23 (log line `webhook.ignored`). No decision of §26 changed.
- **2026-12-26 — Master plan matched to Section 4** after the drift check (`docs/reviews/section-04/drift.md`): §7 (`eta.ts`), §10.5 (delivery fee, total and ETA of the sample order), §11.3 (location as text, 503), §11.4 (401, 503). No design decision changed.
- **2026-12-26 — Section 4, batch B6**, approved by the owner: §25.3 (the smoke check also creates, repeats, reads and cancels an order). No decision of §26 changed.
- **2026-12-26 — Paths in review reports**, requested by the owner: absolute paths of the laptop, which contained its username, are now paths inside the repository. Nothing else in the reports changed. `docs/WORKFLOW.md` §5 has the exception to "verbatim".
- **2026-12-26 — Section 4, batch B4**, approved by the owner: §11.4 (`status` wins over `to`). No decision of §26 changed.
- **2026-12-26 — Section 4, batch B3**, approved by the owner: §9.5 (spaces, upper and lower case, several headers; 500 when a key disappears twice or has no response), §17.3 (headers that CORS exposes). No decision of §26 changed.
- **2026-12-26 — Section 4, batch B2**, approved by the owner: §10.4 (fields of `details.items`), §11.2, §11.3 (the `status` filter takes one status in upper or lower case). No decision of §26 changed.
- **2026-12-26 — Section 4, batch B1**, approved by the owner: §8.2 (`order_items`: UNIQUE `(order_id, position)` instead of the index `(order_id)`, position above 0), §11.1 (broken Unicode in names gets 400), §11.3 (location of a wrong type, several addresses). No decision of §26 changed.
- **2026-12-25 — Module rule and ADR list**, approved while designing part 1 of Section 4: §5.5 (`orders` also calls `riders` and the offers service of `dispatch`, because a status change updates them in the same transaction), §19.5 (ADR: order status and idempotency enforced by Postgres). Part 2: §8.2 (three indexes for the order lists). Part 3: §8.2 (`order_items.position`), §9.3 (time read after the lock, `dispatch_status` after a cancellation, requesting PLACED), §10.4 (unavailable menu item), §10.5 (address, notes, cancel reason, `cancelled_by`, status in the timeline). Part 4: §9.5 (length of the key), §10.3, §10.4 (503 when a lock is not free), §11.3, §11.4 (limits). Comparison with the plan (M1–M7): §5.5 (ETA function), §9.3 (lock first, then check), §9.5 (the `INSERT` waits, not the `SELECT`), §12.4 (two parts of the lock helper), §14.3 (no preparation time once READY), §21 (race test 8), §27 (outdated risk removed). No decision of §26 changed.
- **2026-12-26 — Design review of Section 4** (`docs/reviews/section-04/`), findings resolved with the owner: **D17 extended** (§11.3, §26: a client `total` is also used when items have neither menu ids nor all prices), §5.5 (reading tables of other modules is allowed), §9.5 (key deleted by the cleanup), §10.3, §10.4 (503 also without a free database connection), §11.3 (address without coordinates), §14.3 (unpaid orders can be late).
- **2026-12-25 — Master plan matched to Section 3** after the drift check (`docs/reviews/section-03/drift.md`): §7 (folders in `common/`), §10.1 (public endpoints), §10.3 (login returns 200), §11.1, §11.2 (limits of names, prices, radius and cursor; order of the menu), §11.1, §11.11, §17.1 (24 h is the default lifetime of a token). No design decision changed.
- **2026-12-25 — Smoke check (§25.3)**, approved while planning batch B4 of Section 3: `npm run smoke` also calls the eval hook and checks the tokens. No design decision changed.
- **2026-12-25 — Rider keys in Redis (§8.3)**, approved while planning batch B3 of Section 3: the eval hook also writes `geo:riders`, `riders:last_seen` and `rider:{id}:loc`; `ts` is in epoch milliseconds; `speed` and `heading` are missing while unknown. No design decision changed.
- **2026-12-25 — Section 3 plan written** (`docs/sections/03-auth-eval.md`: 7 tasks, 4 batches). Master plan changes approved by the owner:
  - §11.1, §24, §25.3, §25.4, §26: the migration command creates the first admin from `ADMIN_EMAIL` and `ADMIN_PASSWORD` (D37).
  - §8.2, §11.1, §26: emails are lowercase (D38).
  - §10.3, §10.4: new code `EMAIL_TAKEN` (409); a failed login is `UNAUTHENTICATED`.
  - §11.2: response shapes. **Moved to Section 4:** `GET /api/restaurants/:id/orders`.
  - §11.11: success is 201, a count above 500 is 400, a missing count is 0, `near.lat` within ±85.
  - §19.6: **moved to Section 12:** the demo data script.
  - §5.5: `admin` may create users; `auth` reads `restaurants`; `eval` is always loaded and guarded.
- **2026-12-25 — Master plan matched to Section 2** after the drift check (`docs/reviews/section-02/drift.md`): §5.5 (owner of `support_interactions`), §6 (CI step), §7 (files), §8.1 (complete diagram), §8.2 (columns that start empty), §15.3 (time conversion), §15.4 (payment for an unknown order, as in §11.10), §19.5 (when ADRs are written), §25.3 (what the smoke check does). `CLAUDE.md`: offers use `clock_timestamp()`. No design decision changed.
- **2026-12-25 — Foreign keys in §8.2**, decided while planning batch B2: `order_items.menu_item_id`, `idempotency_keys.order_id`, `support_interactions.user_id` and `order_id`. Defaults and empty columns are listed in the section file. After the B2 review: order amounts cannot be negative, and a fallback reason exists exactly when `mode` is `fallback`.
- **2026-12-24 — Section 2 plan written** (`docs/sections/02-database-schema.md`: 8 tasks, 3 batches). Master plan changes approved by the owner:
  - §8.1, §8.2, §26: one restaurant per owner (D35).
  - §8.2: `orders.dropoff_address` and `orders.notes`, which §11.3 accepts but no table stored.
  - §8.2: stricter constraints (order total, rider on picked-up orders, one payment per event, one successful payment per order, allowed values of text columns, foreign key on `order_events`) and indexes for foreign keys and cleanup jobs.
  - §8.2: `idempotency_keys.response_body` is `json`, so that a replay keeps the key order.
  - §25.3, §25.4, §26: migrations run before each deploy of both services, with a lock (D36); locally with `npm run db:migrate`.
- **2026-12-24 — Master plan matched to Section 1** after the drift check (`docs/reviews/section-01/drift.md`): §5.2 (what the worker loads), §6 (CI steps), §7 (files), §10.1 (request id rule), §17.1 and §24 (`JWT_SECRET` length), §25.1 (official database images, not managed), §25.3 (two builds from one commit), §25.4 (`--wait`). No design decision changed.
- **2026-12-24 — Hosting plan (D30):** §25.2 and §26: start on Railway's free trial, upgrade to Hobby before the final load test and judging. The trial stops all services after 30 days or when its $5 credit is spent. Free alternatives were compared: they sleep, have too low limits, or need a self-managed server.
- **2026-12-22 — Metrics library:** §6 now names `@prometheus-io/client`. npm marks `prom-client` as deprecated and replaced by it (B4 review finding 3).
- **2026-12-22 — No tokens in URLs (D34)** and two small error-format additions, decided while planning batch B2:
  - §6, §10.1, §11.6, §14.1, §17.3, §26: `?access_token=` removed. The SSE stream takes the token only from the `Authorization` header, because URLs are stored in browser history and platform logs. The brief does not mention a token in the URL. Section 12: the frontend reads the stream with `fetch` and handles reconnecting. Section 8: `/docs` and the README state how `/track` authenticates.
  - §10.3–10.4: added `UNSUPPORTED_MEDIA_TYPE` (415).
  - §10.2: `details.fields` lists at most 50 problems.
- **2026-12-22 — Workflow v3 (no plugins):** the Elephant-Goldfish marketplace is blocked by the development machine's enterprise policy, so no plugin is installed (no workarounds). The same draft-with-context / review-with-fresh-eyes process now uses Claude Code built-ins: plan mode for section and batch plans, and three project subagents in `.claude/agents/` (`design-reviewer`, `code-reviewer`, `drift-checker`). Review reports are committed under `docs/reviews/`. `egm_lite_checklist.md` removed from ignore rules (task 1.1) and from the master plan.
- **2026-12-22 — Section 1 plan written** (`docs/sections/01-foundations.md`: 13 tasks, 6 batches). Master plan changes approved by the owner:
  - §10.3–10.4: added `PAYLOAD_TOO_LARGE` (413) and `SERVICE_UNAVAILABLE` (503).
  - §23: Railway checks `/health/live`, not `/health/ready`, because its check keeps running after deploy and restarts a failing service; a short Redis or Postgres outage must not restart the API.
  - §10.4: malformed JSON returns `VALIDATION_FAILED` (400); no new code.
  - Section plan revised at the owner's request before approval: malformed-JSON code, Dependabot major-version ignores, Colima notes in the README only, eval flag and webhook secret verified on both services, uptime monitor on `/health/ready`.
- **2026-12-22 — Independence rule:** `CLAUDE.md` now forbids any Expedia Group tool, MCP server, registry, library, credential or data; company-level configuration does not apply; agent must stop and ask when anything company-provided appears. Section 1 adds a project `.npmrc` (public registry) and a per-repo personal Git identity.
- **2026-12-22 — Workflow v2:** two tracks. Track A (Sections 1, 2, 3, 12, 13) uses plan mode + egm-lite. Track B (Sections 4–11) uses egm-draft → egm-review → egm-resolve for the section design, then egm-lite per batch. Copy-paste prompts added (WORKFLOW.md §6).
- **2026-12-21 — Workflow added:** `docs/WORKFLOW.md` defines the per-section process (section plans in `docs/sections/`, egm-lite per batch, full egm-review for Sections 4, 5, 7). `CLAUDE.md` points to it.
- **2026-12-21 — Master plan v2.1** after a focused fresh-context consistency check of §8, §9, §11.9–11.10, §12, §13, §15 (no contradictions with BRIEF.md; six fixes):
  1. §9.3: PLACED→ACCEPTED row now states that restaurant/admin get the same-state 200 once paid, 409 PAYMENT_REQUIRED while unpaid.
  2. §8.2/§10.6/§15.4: webhook rupee `amount` stored as `round(amount × 100)` in `amount_paise` and compared with `total_paise`.
  3. §13.3/§28: planning numbers corrected to ≈ 5,000 online riders, ≈ 1,000 pings/s (10×: ≈ 50,000 / ≈ 10,000).
  4. §13.3: one publish per carried order (default capacity 2, max 5).
  5. §8.2/§12.3: offer `created_at` and `expires_at` both from `clock_timestamp()` in the insert.
  6. §12.3: `DISPATCH_NO_RIDER` event written when an order first becomes NO_RIDER_AVAILABLE; expired-offer sweeper grace cut to 1 s; recovery times stated as 10 s (stuck orders) / about 11 s (missed expiries).
  - D30 decided: Railway.
- **2026-12-21 — Master plan v2** after the Elephant-Goldfish review (`zoom_out_report.md`, `comprehension_report.md`, `critic_report.md`, `intermediate_zoom_out_report.md`). Triaged in claude.ai; the owner approved all of the following.
  - **Bugs fixed in the design**
    - Offer creation uses `INSERT … ON CONFLICT DO NOTHING RETURNING` (a failed plain INSERT aborts a Postgres transaction).
    - One global lock order: order → offer → rider, via one helper; retry on `40P01` / serialization errors (D32).
    - One Redis GEO set (`geo:riders`); capacity and pending offers filtered in Postgres; `GEOSEARCH … COUNT 50` per ring.
    - Event-driven rider-available matcher replaces back-off polling; sweepers as BullMQ repeatable jobs (D33).
    - BullMQ job ids use `-` not `:`; completed jobs removed.
    - Accept and expiry use `clock_timestamp()`.
    - Race test 2 creates offers directly in SQL; race test 10 added (more pending offers than one search page).
    - Order JSON sample fixed (ETA before promised time).
    - Rate limiting on, with harness routes at ≥ 10× the judges' load; zero-429 check in the load test (D28).
    - Every ping accepted in arrival order; speed and stale-timestamp filters removed (D23).
    - Wrong rider → 404 (no `NOT_ASSIGNED_RIDER`); single same-state rule; module ownership rule stated.
    - Redis `noeviction` required.
  - **Removed (not required by the brief, simpler design)**
    - Rider location history table and batch writer.
    - Outbox relay and Redis replay list: events published after commit, sweepers recover within 10 s, SSE replay of timeline events from Postgres (D31).
    - `POST /api/eval/reset`, the dashboard "run simulator" button; `eval/audit` (admin audit only).
    - Admin redispatch endpoint; `rider_id` is set once and never cleared.
    - Five order alias endpoints; rider SSE stream; admin SSE stream.
    - Manual-accept mode and `AUTO_ACCEPT_ON_PAYMENT`, `PAYMENT_STRICT_AMOUNT`, `RATE_LIMIT_MULTIPLIER`; dual-unit webhook amounts (D26).
    - `orders.version`; `riders.is_online` / `last_seen_at` (online state derived from Redis); per-user SSE stream cap.
    - Bonus columns from the core schema (added by migration in Section 11).
  - **Simplified**
    - AI support: two tools, facts computed in code, narrow status check, `mode` + `fallback_reason` in the response.
    - ETA: three stages, constants in code; ETA accuracy measured by the simulator.
  - **Added**
    - §1.4 goals, non-goals and measurable targets.
    - Short alternatives table in §6 (details go to ADRs as each section is built).
    - Security / scale / cost rows in the risks table, including accepted risks (public webhook secret, unauthenticated eval hook).
    - Decision status column (§26); roadmap moved here.
  - **Not adopted from the review**
    - A full "Alternatives Considered" section (alternatives go into ADRs instead).
    - Cutting to one of batching / surge or to two frontend screens (all are kept, in priority order).
    - Configuration switches for undecided behaviour.
    - Most tone and formatting nits.
- 2026-12-21: Switched pnpm → npm workspaces; Node 22 → Node 26.

## Session notes

(Newest first.)

- 2026-12-27: **Section 10 closed.** With the final version, the judges' scenario met every target on the live server, and the audit there was green.
  - **Stopped at:** the closing notes are committed, not pushed. They change only documents.
  - **Next:** Section 13, final check of the documents (P11).
  - **Open questions:** Hobby plan.
- 2026-12-27: Section 12, one screen: the ops dashboard at `/`, with `GET /api/admin/stats` and `GET /api/admin/riders`. Rate limits work live; high limits are now counted in memory, because the live scenario showed slower locations. Details: `docs/sections/12-frontend.md`, `docs/sections/11-bonus.md`.
  - **Next:** live check of the dashboard, live scenario again, then Section 13 (final check of the documents).
- 2026-12-27: Section 11 batch B1 (rate limiting) built without a separate design, because the owner has no time left. Live runs of Section 10 done: the judges' scenario met every target. Details: `docs/sections/11-bonus.md`, `docs/load-test-report.md`.
  - **Next:** live check of the limits, the audit call of the owner, then the next part.
  - **Open questions:** Hobby plan (Q2 of Section 10).
- 2026-12-27: Section 10 batch B1: tasks 10.1 and 10.2 done, 10.3 partly. 1,130 API unit tests, 871 integration, race and contract tests and 50 script tests pass. Both full scenarios passed on the laptop.
  - **Stopped at:** pushed. **Next:** the owner upgrades Railway to Hobby and starts both live runs with the admin login; then the numbers go into `docs/load-test-report.md`, and B1 is closed. Then rate limiting (Section 11).
  - **Open questions:** Hobby plan (Q2), admin login on the live server (Q3).

- 2026-12-27: **Section 9 closed.** Live on commit `149fbcd`: smoke check 9 of 9 without and with the Gemini key, Gemini answers on Railway, the `delay` event arrives, and a deploy with an open stream works (still open from Section 8).
  - **Stopped at:** the closing notes are committed, not pushed. They change only documents.
  - **Next:** `/clear`, then P2 for Section 10 (simulator, judges' scenario, audit).
  - **Remember later:** three live checks were skipped (end of the Section 9 file). Before judging: Hobby plan, uptime monitor. No evaluation of Gemini on the day of judging. One smoke check uses 4 to 6 of the 500 free requests per day.
  - **Open questions:** none.

- 2026-12-27: Section 9 batch B5 done (task 9.10: contract test, smoke check, documents). Evaluation of the final prompt: 28 of 32 (87.5 %), below the target of 90 %, accepted by the owner; no wrong status. Details: the B5 notes in `docs/sections/09-ai-support.md`.
  - **Stopped at:** B5 committed and pushed. 1,130 API unit tests, 856 integration, race and contract tests and 40 script tests pass.
  - **Next:** live checks: smoke check without the key, then the key on `api` together with the open check of Section 8 (a deploy with an open stream), the `delay` event, and `GET /api/admin/delays`. Then P10.
  - **Open questions:** none.

- 2026-12-27: Section 9 batch B4 done (tasks 9.8–9.9: Gemini writes the answers, evaluation). Evaluation: 30 of 32 (93.8 %), each scenario asked once instead of three times because of the deadline. The prompt changed slightly afterwards. Details: the B4 notes in `docs/sections/09-ai-support.md`.
  - **Stopped at:** B4 closed and committed, not pushed. 1,130 API unit tests, 855 integration, race and contract tests, 38 script tests and the image check pass. Not tried by hand.
  - **Next:** push, `/clear`, then P6 for B5 (task 9.10: contract test, smoke check, README, deployment guide, live checks). Until the key is on Railway, the live server answers with `NO_API_KEY`.
  - **Remember later:** the README must say that the recorded evaluation has 32 questions. A full run (96 questions, about 26 minutes, about 210 requests) is optional, but not on the day of judging or the day before. The README must also say what Google does with the questions.
  - **Open questions:** none.

- 2026-12-27: Section 9 batch B3 done (tasks 9.6–9.7: `POST /api/support/ask` with our own answers, check of an answer). Self-check: two small things, both fixed. See the B3 notes in `docs/sections/09-ai-support.md`.
  - **Stopped at:** B3 closed, not committed; the owner commits it. 1,068 API unit tests, 851 integration, race and contract tests and 38 script tests pass.
  - **Next:** commit B3 (it can be pushed; the migration runs before the deploy). Then `/clear` and P6 for B4 (tasks 9.8–9.9: Gemini and its evaluation).
  - **Needed before B4:** the owner's Gemini key of the free tier, only in `.env` and on Railway.
  - **Remember later:** the tests that were left to B4 are in the B3 notes.
  - **Open questions:** none.
- 2026-12-27: The provider for the AI support is now Gemini instead of OpenAI. Only documents changed. Details: Q11–Q14 and the notes in `docs/sections/09-ai-support.md`.
  - **Stopped at:** documents changed, not committed; the owner commits them.
  - **Next:** commit them, `/clear`, then P6 for B3 (tasks 9.6–9.7). B3 needs no key.
  - **Needed before B4:** the owner's Gemini key of the free tier, only in `.env` and on Railway.
  - **To prove first in B4:** Railway reaches Google; the forced first tool call; the time and tokens of a question; the limits in AI Studio against the evaluation.
  - **Open questions:** none.
- 2026-12-27: Section 9 batch B2 done (tasks 9.4–9.5: `delay` event in the stream, `GET /api/admin/delays`). Review: one minor finding, rejected by the owner. Report: `docs/reviews/section-09/B2-code-review.md`.
  - **Stopped at:** B2 closed, not committed; the owner commits it. 819 API unit tests, 815 integration tests and 38 script tests pass. Not tried by hand.
  - **Next:** commit B2 (it can be pushed). Then `/clear` and P6 for B3 (tasks 9.6–9.7: the parts of an answer, `POST /api/support/ask` with our own answers).
  - **Remember later:** `DelayService.classify()` is built with 9.7 (B3). See the B2 notes in the section file.
  - **Open questions:** none.
- 2026-12-27: Section 9 batch B1 done (tasks 9.1–9.3: delay classifier, standing time of the riders, check every 30 s, final reason at the delivery). Review: two minor findings, both fixed with tests. Report: `docs/reviews/section-09/B1-code-review.md`.
  - **Stopped at:** B1 closed, not committed; the owner commits it. 818 API unit tests and 38 script tests pass. In the last full integration run, 795 of 796 tests passed. The other one (`dispatch-metrics.int-spec.ts`, a rounding error in the test) is fixed, and its file passes; as the owner decided, the full run was not repeated.
  - **Next:** commit B1 (it can be pushed; the stream sends no `delay` before B2). Then `/clear` and P6 for B2 (tasks 9.4–9.5: `delay` event in the stream, `GET /api/admin/delays`).
  - **Remember later:** `DelayService.classify()` is built with 9.7 (B3). See the B1 notes in the section file.
  - **Open questions:** none.
- 2026-12-27: Section 9 design written part by part with the owner (10 tasks, 5 batches) and reviewed twice by `design-reviewer` (27 findings, all resolved) and approved by the owner; no code yet. Reports: `docs/reviews/section-09/`.
  - **Stopped at:** the section file, the reports and the changes of the master plan and `CLAUDE.md` are not committed; the owner commits them.
  - **Next:** commit them, `/clear`, then P6 for B1 (tasks 9.1–9.3: the delay reasons).
  - **Needed before B4:** a personal OpenAI key with credit and without automatic top-up, and a check whether Railway can reach OpenAI.
  - **To prove in B4:** whether `gpt-6-luna` accepts a temperature and a forced first tool call.
  - **Open questions:** none.
- 2026-12-27: Section 8 batch B4 done (tasks 8.7–8.8: positions, check every 30 s, outages). Review: two minor findings, both fixed with tests. Report: `docs/reviews/section-08/B4-code-review.md`.
  - **Stopped at:** B4 closed, not committed; the owner commits it. 790 API unit tests, 763 integration, race and contract tests and 37 script tests pass. The built app was also tried by hand with `curl -N`.
  - **Next:** commit B4 (it can be pushed; streams on the live server then show the moving rider). Then `/clear` and P6 for B5 (tasks 8.9–8.10: many streams, two API processes, contract test, smoke check, README, live checks).
  - **Remember later:** see the B4 notes in the section file.
  - **Open questions:** none.
- 2026-12-27: Section 8 batch B2 done (tasks 8.3–8.4: messages about every status change, the listening Redis connection). Review: three minor findings, all fixed. Report: `docs/reviews/section-08/B2-code-review.md`.
  - **Stopped at:** B2 closed, not committed; the owner commits it.
  - **Next:** commit B2 (it can be pushed; nothing listens before B3). Then `/clear` and P6 for B3 (tasks 8.5–8.6: the stream with its timeline).
  - **Remember later:** B3 uses `ChannelListener.listen()`; messages can arrive a moment before it resolves.
  - **Open questions:** none.
- 2026-12-27: Section 8 design written part by part with the owner (10 tasks, 5 batches), reviewed twice by `design-reviewer` (19 findings, all resolved) and approved by the owner; no code yet. Reports: `docs/reviews/section-08/`.
  - **Stopped at:** the section file, the reports and the changes of the master plan and `CLAUDE.md` are not committed; the owner commits them.
  - **Next:** commit them, `/clear`, then P6 for B1 (tasks 8.1–8.2: the ETA for all stages, also in every Order JSON).
  - **Remember later:** Section 9 adds the `delay` event to the stream. Section 10 measures how exact the ETA is, and the load of many open streams.
  - **Open questions:** none.
- 2026-12-27: **Section 7 closed.** Everything is live on commit `813330f`: smoke check 9 of 9, an offer moved to the next rider, the new metrics show the right numbers, and the owner found no `job.failed` in the log of `worker`.
  - **Stopped at:** the closing notes are committed, not pushed. They change only documents.
  - **Next:** push, `/clear`, then P2 for Section 8 (Live tracking & ETA, Track B).
  - **Remember later:** for Section 8: `AfterStatusChange` is the place for the `status` messages; an SSE replay of a dispatch event may copy only `dispatch_status` and `attempt`, never the rider or the offer (part 3 of the Section 7 file, "Events in `order_events`"). For Section 10: how to measure READY to assignment for orders that wait for a free rider (M10), and whether 10 database connections are enough.
  - **Open questions:** none.
- 2026-12-27: Section 7 batch B7 done (tasks 7.11–7.12: metrics, contract test, smoke check until DELIVERED, ADR 0003, walkthrough answers). Review: two minor findings in the documentation, both fixed. Report: `docs/reviews/section-07/B7-code-review.md`.
  - **Drift check of Section 7:** no mismatch with the brief, all 9 items fixed (`docs/reviews/section-07/drift.md`).
  - **Open questions:** none.
  - **Stopped at:** B7 and the drift fixes committed. 735 API unit tests, 676 integration, race and contract tests and 37 script tests pass. On the live server (B6), the smoke check passes 9 of 9, and an offer moved to the next rider.
- 2026-12-27: Section 7 batch B6 done (tasks 7.9–7.10: time limits and sweepers). Review: no findings. Report: `docs/reviews/section-07/B6-code-review.md`. (Note added later, with B7.)
- 2026-12-27: Section 7 batch B5 done (tasks 7.7–7.8: matcher, and everything that starts dispatch by itself). Review: two minor findings, one fixed in the documentation, one accepted as a limit. Report: `docs/reviews/section-07/B5-code-review.md`.
  - **Stopped at:** B5 closed and committed, not pushed. 735 API unit tests, 646 integration, race and contract tests and 36 script tests pass. The built app was also tried by hand on the local stores.
  - **Next:** `/clear` and P6 for B6 (tasks 7.9–7.10: time limits and sweepers). Pushing B5 starts dispatch on the live server; until B6, missed jobs are not repaired there.
  - **Remember later:** see the B5 notes in the section file (B6).
  - **Open questions:** none.
- 2026-12-27: Section 7 batch B4 done (task 7.6: decline an offer, expiry after 30 seconds). Review: no findings. Report: `docs/reviews/section-07/B4-code-review.md`.
  - **Stopped at:** B4 closed and committed, not pushed. 735 API unit tests, 608 integration, race and contract tests and 36 script tests pass. The built app was also tried by hand on the local stores.
  - **Next:** B4 can be pushed; nothing starts dispatch before B5, so no offer exists on the live server. Then `/clear` and P6 for B5 (tasks 7.7–7.8: matcher, and everything that starts dispatch by itself).
  - **Remember later:** see the B3 and B4 notes in the section file (B5, B6).
  - **To check by hand:** in `/docs`, the new endpoint.
  - **Open questions:** none.
- 2026-12-27: Section 7 batch B3 done (task 7.5: accept an offer). Review: one minor finding about a test, fixed. Report: `docs/reviews/section-07/B3-code-review.md`.
  - **Stopped at:** B3 closed, not committed; the owner commits it. 735 API unit tests, 582 integration, race and contract tests and 36 script tests pass. The built app was also tried by hand on the local stores.
  - **Next:** commit B3 (it can be pushed; nothing starts dispatch before B5, so no offer exists on the live server). Then `/clear` and P6 for B4 (task 7.6: decline and expiry, high risk).
  - **Remember later:** see the B3 notes in the section file (B4, B5).
  - **To check by hand:** in `/docs`, the new endpoint.
  - **Open questions:** none.
- 2026-12-26: Section 7 batch B2 done (tasks 7.3–7.4: create an offer, read the offers). Review: two minor findings about tests, both fixed. Report: `docs/reviews/section-07/B2-code-review.md`.
  - **Stopped at:** B2 closed, not committed; the owner commits it. 735 API unit tests, 558 integration, race and contract tests and 36 script tests pass. The built app was also tried by hand on the local stores.
  - **Next:** commit B2 (it can be pushed; the new endpoint returns an empty list, because nothing starts dispatch before B5). Then `/clear` and P6 for B3 (task 7.5: accept, high risk).
  - **Remember later:** see the B2 notes in the section file (B3, B4).
  - **To check by hand:** in `/docs`, the new endpoint.
  - **Open questions:** none.
- 2026-12-26: Section 7 batch B1 done (tasks 7.1–7.2: queues, choice of the rider). Review: one minor finding, fixed with a test. Report: `docs/reviews/section-07/B1-code-review.md`.
  - **Stopped at:** B1 closed, not committed; the owner commits it. 732 API unit tests, 526 integration, race and contract tests and 36 script tests pass. The built app was also tried by hand on the local stores.
  - **Next:** commit B1 (it can be pushed; nothing changes for clients, because nothing uses the new services yet). Then `/clear` and P6 for B2 (tasks 7.3–7.4: create an offer, read the offers).
  - **Remember later:** see the B1 notes in the section file (B2, B3).
  - **Open questions:** none.
- 2026-12-26: Section 7 design written part by part with the owner (12 tasks, 7 batches) reviewed twice by `design-reviewer` (19 findings, all resolved) and approved by the owner; no code yet. Reports: `docs/reviews/section-07/`.
  - **Stopped at:** the section file, the reports and the changes of the master plan are not committed; the owner commits them.
  - **Next:** commit them, `/clear`, then P6 for B1 (tasks 7.1–7.2: queues, choice of the rider).
  - **To prove in B1:** adding jobs through the shared Redis connection fails at once while Redis is down. So far this comes only from reading the source of BullMQ 6.9.
  - **Open questions:** none.
- 2026-12-26: **Section 6 closed.** Drift check: no mismatch with the brief, all 3 items fixed (`docs/reviews/section-06/drift.md`). The owner checked on Railway that a silent rider goes offline.
  - **Stopped at:** B4 and the drift fixes are not committed; the owner commits them. B1 to B3 are live, and the smoke check passes 8 of 8. 725 API unit tests, 493 integration, race and contract tests and 36 script tests pass. No change in Railway is needed.
  - **Next:** commit and push, wait for the deploy, run the smoke check again. Then `/clear` and P2 for Section 7 (Dispatch, Track B, high risk).
  - **Remember later:** the notes "For later sections" in the Section 6 file (Sections 7, 8 and 9).
  - **Open questions:** none.
- 2026-12-26: Section 6 batch B4 done (task 6.6: smoke check with a location, README, deployment guide, walkthrough answers). Review: no findings. Report: `docs/reviews/section-06/B4-code-review.md`.
- 2026-12-26: Section 6 batch B3 done (tasks 6.4–6.5: BullMQ setup, offline sweeper). Review: two minor findings, one fixed, one accepted as a limit. Report: `docs/reviews/section-06/B3-code-review.md`.
  - **Stopped at:** B3 closed, not committed; the owner commits it. 725 API unit tests, 493 integration, race and contract tests, 35 script tests and 8 image checks pass. The built app was also tried by hand on the local stores.
  - **Next:** commit B3 (it can be pushed; the worker on Railway then takes silent riders offline, also those of earlier smoke checks). Then `/clear` and P6 for B4 (task 6.6: smoke check, README, live checks, walkthrough answer).
  - **Remember later:** see the B3 notes and "For later sections" in the section file (Section 7).
  - **Not checked:** `npm audit` reports 23 moderate vulnerabilities for all packages together.
  - **Open questions:** none.
- 2026-12-26: Section 6 batch B2 done (task 6.3: search for the nearest online riders). Review: no findings. Report: `docs/reviews/section-06/B2-code-review.md`.
  - **Stopped at:** B2 closed, not committed; the owner commits it. 725 API unit tests, 479 integration, race and contract tests and 35 script tests pass.
  - **Next:** commit B2 (it can be pushed; nothing changes for clients, because nothing calls the search before Section 7). Then `/clear` and P6 for B3 (tasks 6.4–6.5: BullMQ setup, offline sweeper).
  - **Remember later:** see the B1 and B2 notes in the section file (B3, Section 7).
  - **Open questions:** none.
- 2026-12-26: Section 6 batch B1 done (tasks 6.1–6.2: the complete ping with its metrics). Review: one minor finding, fixed with a test. Report: `docs/reviews/section-06/B1-code-review.md`.
  - **Stopped at:** B1 closed, not committed; the owner commits it. 725 API unit tests, 466 integration, race and contract tests and 35 script tests pass. The built app was also tried by hand on the local stores.
  - **Next:** commit B1 (it can be pushed; this deploys the ping). Then `/clear` and P6 for B2 (task 6.3: search for the nearest online riders).
  - **Remember later:** see the B1 notes in the section file (B2, B3). `riders_overdue` in `/metrics` is above 0 until B3 is live.
  - **To check by hand:** in `/docs`, the new endpoint.
  - **Open questions:** none.
- 2026-12-26: Section 6 plan written, reviewed twice by `design-reviewer` (22 findings, all resolved) and approved by the owner; no code yet. Reports: `docs/reviews/section-06/`.
  - **Stopped at:** the plan, the reports and the changes of the master plan and `CLAUDE.md` are not committed.
  - **Next:** commit them, `/clear`, then P6 for B1 (tasks 6.1–6.2: the complete ping with its metrics).
  - **Remember later:** the notes "For later sections" in the section file (Sections 7, 8 and 9).
  - **Open questions:** none.
- 2026-12-26: **Section 5 closed.** Drift check: no mismatch with the brief, all 6 items fixed (`docs/reviews/section-05/drift.md`).
  - **Stopped at:** B4 and the drift fixes are not committed; the owner commits them. B1 to B3 are live, and the smoke check passes 7 of 7. 677 API unit tests, 441 integration, race and contract tests and 35 script tests pass. No change in Railway is needed.
  - **Next:** commit and push, wait for the deploy, run the smoke check again. Then `/clear` and P2 for Section 6 (Rider locations, Track B).
  - **Remember later:** the notes in the Section 5 file: Section 7 (`REFUND_PENDING` → `REFUNDED` job, schedule of `cancelUnpaid()`), Section 8 (publish the change of `acceptPaid()` after the commit), Section 10 (scripts in TypeScript; payments with another amount shown to ops).
- 2026-12-26: Section 5 batch B4 done (task 5.8: smoke check with a payment, README, deployment guide, ADR 0002, walkthrough notes). Review: one minor finding, fixed. Report: `docs/reviews/section-05/B4-code-review.md`.
- 2026-12-26: Section 5 batch B3 done (tasks 5.6–5.7: mock provider, signing script). Review: one minor finding, fixed with a test. Report: `docs/reviews/section-05/B3-code-review.md`.
  - **Stopped at:** B3 closed, not committed; the owner commits it. 677 API unit tests, 441 integration, race and contract tests and 33 script tests pass. The built app and the script were also tried by hand on the local database.
  - **Next:** commit B3 (it can be pushed; this deploys the mock provider). Then `/clear` and P6 for B4 (task 5.8: smoke check, README, live checks, ADR, walkthrough notes).
  - **Remember later:** see the B2 and B3 notes in the section file (B4, Sections 8 and 10).
  - **To check by hand:** in `/docs`, the new endpoint.
  - **Open questions:** none.
- 2026-12-26: Section 5 batch B2 done (tasks 5.3–5.5: the complete payment webhook, races P1 to P5, first contract test). Review: one minor finding about the notes, resolved; no code change. Report: `docs/reviews/section-05/B2-code-review.md`.
  - **Stopped at:** B2 closed, not committed; the owner commits it. 677 API unit tests, 427 integration, race and contract tests, 25 script tests and 8 image checks pass. The built app was also tried by hand on the local database.
  - **Next:** commit B2 (it can be pushed; this deploys the webhook, and live orders can then be paid). Then `/clear` and P6 for B3 (tasks 5.6–5.7: mock provider, signing script).
  - **Remember later:** see the B2 notes in the section file (B3, B4, Section 8).
  - **To check by hand:** in `/docs`, the new endpoint.
  - **Open questions:** none.
- 2026-12-26: Section 5 batch B1 done (tasks 5.1–5.2: signature check, reading the event). Review: three minor findings, two fixed, one noted for B3. Report: `docs/reviews/section-05/B1-code-review.md`.
  - **Stopped at:** B1 closed, not committed; the owner commits it. 677 API unit tests, 363 integration and race tests and 25 script tests pass.
  - **Next:** commit B1 (it can be pushed; nothing changes for clients). Then `/clear` and P6 for B2 (tasks 5.3–5.5: the complete webhook, high risk).
  - **Remember later:** see the B1 notes in the section file (B2, B3).
  - **Open questions:** none.
- 2026-12-26: Section 5 plan written, reviewed twice by `design-reviewer` (20 findings, all resolved) and approved by the owner; no code yet. Reports: `docs/reviews/section-05/`.
  - **Next:** commit the plan, `/clear`, then P6 for B1 (tasks 5.1–5.2: signature check, reading the event).
  - **Remember later:** Section 7: the job that marks `REFUND_PENDING` as `REFUNDED`, and the contract test continues with offers. Section 8: publish the live event after the commit of the webhook. Section 10: show ops the payments with another amount and the second payments.
  - **Open questions:** none.
- 2026-12-26: **Section 4 closed.** Batch B6 done (task 4.10: smoke check for orders, README, deployment guide, ADR 0001, walkthrough notes). Code review: two minor findings, both fixed (`docs/reviews/section-04/B6-code-review.md`). Drift check: no mismatch with the brief, all 9 items fixed (`docs/reviews/section-04/drift.md`).
  - **Stopped at:** B6 and the drift fixes are not committed; the owner commits them. B1 to B5 are live, and the smoke check passes 7 of 7. 534 API unit tests, 363 integration and race tests and 25 script tests pass. No change in Railway is needed.
  - **Next:** commit and push, wait for the deploy, run the smoke check again. Then `/clear` and P2 for Section 5 (Payments, Track B, high risk).
  - **Remember later:** Section 5: the B5 and B6 notes in the section file, and the payment webhook in the public list of `public-routes.spec.ts`. Section 7: the B3 to B5 notes, and load `OrdersModule` in the worker.
  - **Open questions:** none.
- 2026-12-26: Section 4 batch B5 done (task 4.9: `acceptPaid`, `cancelUnpaid`, race R7). Review: no findings. Report: `docs/reviews/section-04/B5-code-review.md`.
  - **Stopped at:** B5 closed and committed, not pushed. 534 API unit tests, 363 integration and race tests and 24 script tests pass.
  - **Next:** B5 can be pushed; nothing changes for clients. Then `/clear` and P6 for B6 (task 4.10: smoke check, README, live checks, ADR, walkthrough notes).
  - **Remember later:** see the B5 notes in the section file (Sections 5 and 7).
  - **Open questions:** none.
- 2026-12-26: Section 4 batch B4 done (tasks 4.7–4.8: transition table, `POST /api/orders/:id/status`, races R3 to R6). Review: no findings. Report: `docs/reviews/section-04/B4-code-review.md`.
  - **Stopped at:** B4 closed, not committed; the owner commits it. B1 to B3 are pushed. 533 API unit tests, 352 integration and race tests and 24 script tests pass. The built app was also tried by hand on the local database.
  - **Next:** commit B4 (it can be pushed; this deploys it). Then `/clear` and P6 for B5 (task 4.9: `acceptPaid`, `cancelUnpaid`, race R7).
  - **Remember later:** see the B4 notes in the section file (B5, Section 7). Until Section 5, a live order can only be cancelled.
  - **To check by hand:** in `/docs`, the new endpoint.
  - **Open questions:** none.
- 2026-12-26: Section 4 batch B3 done (task 4.6: `Idempotency-Key`, races R1 and R2). Review: one minor finding, fixed with a test. Report: `docs/reviews/section-04/B3-code-review.md`.
  - **Stopped at:** B3 closed; the owner commits it. 384 API unit tests, 310 integration and race tests and 24 script tests pass. The built app was also tried by hand on the local database.
  - **Next:** commit and **push B3 soon**: B2 is already on `main` (pushed 2026-12-26, 10:17), and a live server with B2 ignores the `Idempotency-Key`. Then `/clear` and P6 for B4 (tasks 4.7–4.8: transition table, status changes).
  - **Remember later:** see the B3 notes in the section file (B4, Section 7).
  - **To check by hand:** in `/docs`, the header field of `POST /api/orders`.
  - **Open questions:** none.
- 2026-12-26: Section 4 batch B2 done (tasks 4.4–4.5: create an order, read one order, both lists). Review: one minor finding, fixed with a test. Report: `docs/reviews/section-04/B2-code-review.md`.
  - **Stopped at:** B2 closed; the owner commits it. B1 is committed, not pushed. 362 API unit tests, 293 integration tests and 24 script tests pass. The built app was also tried by hand on the local database.
  - **Next:** `/clear` and P6 for B3 (task 4.6: `Idempotency-Key`, races R1 and R2).
  - **Remember later:** **do not push B2 before B3 is finished**, because the server ignores the `Idempotency-Key`. See the B2 notes in the section file for B3 and B4.
  - **To check by hand:** in `/docs`, the four new endpoints.
  - **Open questions:** none.
- 2026-12-26: Section 4 batch B1 done (tasks 4.1–4.3: migration, transaction helper, 503 for a busy database, prices, distance, first ETA, request body). Review: two minor findings, both fixed with tests. Report: `docs/reviews/section-04/B1-code-review.md`.
  - **Stopped at:** B1 closed and committed, not pushed. 343 API unit tests, 256 integration tests and 24 script tests pass. The local database has the migration `0005_order_lists`.
  - **Next:** B1 can be pushed; this deploys it and migrates the live database, where `order_items` must be empty (no endpoint creates orders yet). Then `/clear` and P6 for B2 (tasks 4.4–4.5: create and read orders).
  - **Remember later:** do not push B2 before B3 is finished. See the B1 notes in the section file.
  - **Open questions:** none.
- 2026-12-26: Section 4 plan written, reviewed twice by `design-reviewer` (20 findings, all resolved) and approved by the owner; no code yet. Reports: `docs/reviews/section-04/`.
  - **Next:** `/clear`, then P6 for B1 (tasks 4.1–4.3: migration and transaction helper, prices and ETA, request body).
  - **Remember later:** do not push B2 before B3 is finished, because the live server would ignore the `Idempotency-Key`. Section 5: the webhook does its work after its own commit. Section 7: schedule `cancelUnpaid`, add the after-commit method, load `OrdersModule` in the worker.
  - **Open questions:** none.
- 2026-12-25: **Section 3 closed.** Drift check: no mismatch with the brief, all 10 items fixed (`docs/reviews/section-03/drift.md`). The owner checked the first admin, the admin login and the log on Railway.
  - **Stopped at:** commit `7aa6c53` is live with green CI, and the smoke check passes 6 of 6. 177 API unit tests, 239 integration tests and 24 script tests pass.
  - **Next:** `/clear` and P2 for Section 4 (Orders & state machine, Track B, high risk).
  - **Remember later:** Section 4: `GET /api/restaurants/:id/orders` and the B2 notes in the Section 3 file. Section 5: add the payment webhook to the public list in `public-routes.spec.ts`. Sections 6 and 7: the B3 notes. Section 12: demo data script.
  - **Open questions:** none.
- 2026-12-25: Section 3 batch B4 done (task 3.7: token check of all routes, smoke check for the eval hook, deployment guide, README). Review: two minor findings, one fixed with a test, one accepted as a limitation. Report: `docs/reviews/section-03/B4-code-review.md`.
  - **Stopped at:** B4 closed and committed, not pushed. B1–B3 are live (`5c9d7b9`, green CI). The live smoke check passes 6 of 6, and 220 actors in one call took 0.60 s. 174 API unit tests, 239 integration tests and 24 script tests pass.
  - **Next:** the owner sets the admin variables on `api` and checks the login and the log (`docs/deployment.md`, steps 6b and 8). Push B4. Then P10 to close Section 3 (drift check).
  - **Remember later:** see the B4 notes in the section file.
  - **Open questions:** none.
- 2026-12-25: Section 3 batch B3 done (task 3.6: `POST /api/eval/actors` and the `location` module). Review: one minor finding, risk accepted and comment corrected. Report: `docs/reviews/section-03/B3-code-review.md`.
  - **Stopped at:** B3 closed and committed, not pushed. 172 API unit tests, 239 integration tests and 18 script tests pass. The built app was also tried by hand on a temporary database.
  - **Next:** `/clear` and P6 for B4 (task 3.7: token check of all routes, smoke check, Railway variables, README). B4 needs the owner's Railway account. A push to `main` deploys B1–B3; the eval hook is then open on the live URL if `EVAL_HOOKS_ENABLED` is `true` there.
  - **To check by hand:** in `/docs`, "Authorize" and the new endpoints of B1–B3.
  - **Remember later:** see the B3 notes in the section file (Sections 6 and 7).
  - **Open questions:** none.
- 2026-12-25: Section 3 batch B2 done (tasks 3.3–3.5: restaurants and menu, admin creates users, first admin). Review: one major finding, fixed with a test. Report: `docs/reviews/section-03/B2-code-review.md`.
  - **Stopped at:** B2 closed and committed, not pushed. 166 API unit tests, 204 integration tests, 18 script tests and 8 image checks pass. The built app was also tried by hand on a temporary database.
  - **Next:** `/clear` and P6 for B3 (task 3.6: `POST /api/eval/actors` and the `location` module). A push to `main` deploys B1 and B2; without the admin variables, the migration command skips the first admin.
  - **To check by hand:** in `/docs`, "Authorize" and the new endpoints.
  - **Remember later:** see the B2 notes in the section file.
  - **Open questions:** none.
- 2026-12-25: Section 3 batch B1 done (tasks 3.1–3.2: tokens, role checks, register, login, me). Review: two minor findings, both fixed. Report: `docs/reviews/section-03/B1-code-review.md`.
  - **Stopped at:** B1 closed and committed, not pushed. 138 API unit tests, 128 integration tests and 18 script tests pass. The built app was also tried by hand against the local database.
  - **Next:** `/clear` and P6 for B2 (tasks 3.3–3.5: restaurants and menu, admin creates users, first admin). A push to `main` deploys B1 and applies the migration `0004_lowercase_emails`.
  - **To check by hand:** in `/docs`, register, log in, use "Authorize" with the token, call `me`.
  - **Remember later:** see the B1 notes in the section file.
  - **Open questions:** none.
- 2026-12-25: Section 3 plan written and approved by the owner; no code yet.
  - **Next:** commit the plan, `/clear`, then P6 for B1 (tasks 3.1–3.2: tokens, guards, register, login).
  - **Remember later:** Section 4: order list of a restaurant. Section 12: demo data script.
  - **Open questions:** none.
- 2026-12-25: **Section 2 closed.** Batch B3 done (tasks 2.7–2.8: migration checks in CI and in the image, pre-deploy command on Railway). Code review: four minor findings, all fixed (`docs/reviews/section-02/B3-code-review.md`). Drift check: no mismatch with the brief, all items fixed.
  - **Stopped at:** commit `34aa1ea` is live with green CI. The pre-deploy logs show that the migrations were applied, and the smoke check passes 5 of 5. 97 API unit tests, 98 integration tests, 18 script tests and 8 image checks pass.
  - **Skipped by the owner:** listing the live tables with `psql`, a redeploy without new migrations, and the test of a failing pre-deploy command. It is unknown whether the old version keeps running after such a failure.
  - **Next:** `/clear` and P1 for Section 3.
  - **Remember later:** Section 3: first admin account, demo data script, upper or lower case in emails. Sections 4 and 5: the B2 notes in the section file.
  - **Open questions:** none.
- 2026-12-25: Section 2 batch B2 done (tasks 2.4–2.6: orders, offers, payments and support tables; all 12 tables of §8.2 now exist). Review: three minor findings, all fixed. Report: `docs/reviews/section-02/B2-code-review.md`.
  - **Stopped at:** B2 closed; the owner commits it. 97 API unit tests, 98 integration tests and 12 script tests pass. The live database is still empty; it gets the tables in B3.
  - **Next:** commit B2, `/clear` and P6 for B3 (tasks 2.7–2.8: migration checks in CI and in the image, Railway pre-deploy command). B3 needs the owner's Railway account.
  - **Remember later:** see the B2 notes in the section file (Sections 4 and 5).
  - **Open questions:** none. The unstable tests from B1 are most likely fixed (`4db24ef`); if one fails again, look for another cause.
- 2026-12-25: Section 2 batch B1 done (tasks 2.1–2.3: first four tables, migration program, one database per test file). Review: one minor finding, fixed with a test. Report: `docs/reviews/section-02/B1-code-review.md`.
  - **Stopped at:** B1 closed. 97 API unit tests, 48 integration tests, 12 script tests and 7 image checks pass, but the integration tests are not fully stable (see the open question). The local database has the four tables. The live database is still empty; it gets them in B3.
  - **Next:** `/clear` and P6 for B2 (tasks 2.4–2.6: orders, offers, payments and support tables).
  - **Remember later:** see the B1 notes in the section file.
  - **Open questions:** two Section 1 integration tests each failed once in the last 8 runs (details in the B1 notes). Find the cause before B2 or while planning it, because a random failure also blocks CI and the deploy.
- 2026-12-24: **Section 1 closed.** Drift check: no mismatch with the brief, 10 items fixed (`docs/reviews/section-01/drift.md`). Commit `9980a43` is live with green CI; the smoke check passes 5 of 5, and the owner saw the clean shutdown of the old version in the logs. 97 API unit tests, 26 integration tests, 12 script tests and 7 image checks pass.
  - **Next:** `/clear` and P1 for Section 2 (Database schema). It also adds the migration step that runs before each deploy.
  - **Remember later:** see the B6 note below and the B3–B6 notes in the section file.
  - **Open questions:** none.
- 2026-12-24: Section 1 batch B6 done (task 1.13: first Railway deploy, smoke script, deployment guide, README). Review: one major and four minor findings; the major one was rejected after checking Railway's documentation, the others were fixed. Report: `docs/reviews/section-01/B6-code-review.md`.
  - **Stopped at:** `api`, `worker`, Postgres and Redis run on Railway (commit `3765393`, green CI). The smoke check passes 5 of 5 against the live URL. 95 API unit tests, 26 integration tests and 12 script tests pass.
  - **Railway trial:** it is a Limited Trial and ends after 30 days (about 2027-01-23) or when the $5 credit is spent; then all services stop. Check the usage weekly. Upgrade rule: `docs/deployment.md`.
  - **Remember later:** Section 2: migration step before each deploy. Section 8: Railway closes a request after 15 minutes, or after 5 minutes without data. Section 9: the Limited Trial may block OpenAI. Before judging: Hobby plan, restart policy "Always", uptime monitor on `/health/ready`.
  - **Open questions:** none.
- 2026-12-23: Section 1 batch B5 done (tasks 1.11–1.12: Docker image, CI, Dependabot). Review: two minor findings, both fixed. Report: `docs/reviews/section-01/B5-code-review.md`.
  - **Stopped at:** B5 closed and merged to `main` (pull request #1, `3978600`). CI is green on `main`, and Dependabot works. 95 API unit tests, 26 integration tests, 5 script tests and 7 image checks pass. Nothing is deployed yet (first deploy is B6).
  - **Next:** `/clear` and P6 for B6 (task 1.13: first Railway deploy, README).
  - **Before B6:** the owner needs a Railway account. `gh` on this Mac is logged in with a company account, so it is not used for this project.
  - **To check by hand:** `/docs` in Chrome (open since B2).
  - **Open questions:** `CLAUDE.md` still names `prom-client` in its stack list; the owner decides whether to update that line.
- 2026-12-22: Section 1 batch B4 done (tasks 1.9–1.10: process roles, clean shutdown, metrics). Review: three minor findings, all fixed. Report: `docs/reviews/section-01/B4-code-review.md`.
  - **Stopped at:** B4 closed; committed later as `60ce79e`. 95 API unit tests, 26 integration tests and 5 script tests pass. Nothing is deployed yet (first deploy is B6).
  - **Next:** the owner decides when to commit B4. Then `/clear` and P6 for B5 (tasks 1.11–1.12: Docker image, CI).
  - **Remember later:** see the B4 notes in the section file (B6, Sections 3, 7 and 8).
  - **Open questions:** `CLAUDE.md` still names `prom-client` in its stack list; the owner decides whether to update that line.
- 2026-12-22: Section 1 batch B3 done (tasks 1.7–1.8: Postgres and Redis connections, health checks). Review: one major and two minor findings; two fixed with tests, one noted for Section 7. Report: `docs/reviews/section-01/B3-code-review.md`.
  - **Stopped at:** B3 closed; committed later as `fa48bdc`. 85 API unit tests, 16 integration tests and 5 script tests pass. Nothing is deployed yet (first deploy is B6).
  - **Next:** the owner decides when to commit B3 (code, tests, review report and these documents). Then `/clear` and P6 for B4 (tasks 1.9–1.10: process modes, clean shutdown, metrics).
  - **Before B4:** Colima must be running (`colima start` from inside the repo, after each Mac restart). Start Claude Code from a new terminal inside the repo, so that the reviewer subagent also gets the project's Docker settings.
  - **To check by hand:** `npm run dev` with the local databases (so far only the built app was run by hand), and `/docs` in Chrome.
  - **Remember later:** Section 7: choose the Postgres pool size (now 10) together with `WORKER_CONCURRENCY` (20), and give BullMQ its own Redis connections. Section 8: a separate Redis connection for subscriptions. B6: README notes on `DOCKER_CONFIG` and `docker compose up -d --wait`.
  - **Open questions:** none.
- 2026-12-22: Section 1 batch B2 done (tasks 1.4–1.6: request id and logs, error format, docs and security headers). Review: three minor findings, two fixed, one rejected. Committed as `c31ad1e`.
  - **Stopped at:** B2 closed; 75 API tests and 5 script tests pass. Nothing is deployed yet (first deploy is B6).
  - **Next:** install Colima (B3 is the first batch that needs Docker), `/clear`, then P6 for B3 (tasks 1.7–1.8: Postgres and Redis connections, health checks).
  - **To check by hand:** open `/docs` in Chrome once; so far only the tests have loaded it.
  - **Remember later:** `NODE_ENV=production` in B5 (Docker image) and B6 (Railway); how `/track` authenticates goes in `/docs` and the README in Section 8; the frontend reads the stream with `fetch` and reconnects itself in Section 12.
  - **Open questions:** none.
- 2026-12-22: Section 1 batch B1 done (tasks 1.1–1.3: repo setup, NestJS skeleton, configuration). Review: two minor findings, both accepted; `NODE_ENV=production` must be set in B5 (Docker image) and B6 (Railway). No open questions. Next: `/clear`, then P6 for B2 (tasks 1.4–1.6). Before B3: install Colima.
- 2026-12-22: Workflow v3 (reviewer subagents instead of the plugin). Next: prompt P5 for Section 1 (set "in progress", commit), then `/clear` and P6 for B1. Before B3: install Colima.
- 2026-12-22: Section 1 plan written and reviewed with the owner.
- 2026-12-22: Workflow v2 (Track A / Track B). Next: Section 1 (Track A), prompt P1.
- 2026-12-21: WORKFLOW.md added.
- 2026-12-21: Consistency check fixes applied (v2.1); D30 = Railway.
- 2026-12-21: Planning and review finished in claude.ai; master plan v2 approved.
