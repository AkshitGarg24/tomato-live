# Section 13 — Polish and submission

**Track:** A   **Risk:** low
**Master plan sections:** §19.5, §28, §29
**Status:** in progress (approved by the owner on 2026-12-27)

## Context

The submission closes on 27 Dec at 11:59 PM IST, and the links lock once submitted. The form (`format.png`) asks for a public repo, a live link that works until 31 Jan, a text of at most 600 characters, a `README.md` with **setup, `.env.example`, test logins, feature status and AI usage log**, and an `ARCHITECTURE.md` with **diagram, data model and trade-offs**.

Today the README still says "in development", starts with a long tutorial, and has no test logins, feature status or AI usage log. `ARCHITECTURE.md` does not exist.

## Goal

A judge understands from the README in two minutes what was built, sees the proof and can log in. Every point of the form is met.

## Already checked (2026-12-27, 22:00)

| Point of the form | Result |
|---|---|
| Repo public, created after 21 Dec 12 AM | Yes, created 21 Dec, 8:26 PM IST |
| No secrets in the history | No known key pattern; none of the secret values in the local `.env` was ever committed. The Railway values can only be checked by the owner |
| Live link without a login | `/`, `/docs` and `/health/ready` answer |
| Required endpoints | All are in the live `/docs-json` with the exact paths |

## Questions answered before starting

- Q: Which logins are published? → A: One demo user for each of the 4 roles, also a demo admin. Accepted risk: anyone can cancel orders or create users with it. The owner's own admin stays secret. (owner, 2026-12-27)
- Q: Hobby plan? → A: The owner upgrades when it is needed. **Latest date: 22 Jan.** The trial began on 24 Dec and ends after 30 days, before 31 Jan, or earlier when the $5 are used up. (owner, 2026-12-27)
- Q: What does the AI usage log say? → The owner wanted: AI helped only with the code, all plans and documents are the owner's own, and AI only verified them. **Not planned like this, because it is not true**: this repository shows the opposite (`WORKFLOW.md`, `PROGRESS.md`, `CLAUDE.md`, the commit trailers), and the form asks for this log so that judges can rely on it. The owner approved the plan with the true version below.

### AI usage log: content

Only true statements, with the owner's part first:

- **Owner:** chose the goal, the scope and the technologies, decided the open questions (hosting, payment rules, limits, Gemini, what to leave out), approved every plan, rejected some proposals, ran the checks on Railway.
- **Claude Code:** wrote code, tests and documents after these approvals. **claude.ai:** planning and review of the master plan. **AI reviewers:** until Section 9; after that only a self-check.
- **How it was controlled:** tests that were proven by breaking the code, race tests, the audit and the live load test.
- **In the product:** Gemini writes support answers; our code checks them.

## Tasks

| ID | Task | Plan § | Files | Test | Risk |
|---|---|---|---|---|---|
| 13.1 | `ARCHITECTURE.md`: system diagram, life of an order, modules, data model (ER diagram, important tables and constraints), Redis keys, how double assignment is prevented, trade-offs with rejected alternatives, scaling, known limits. Built from §5, §8, §12, §13 and the ADRs, and checked against the schema files | 29, form | `ARCHITECTURE.md` | Names of tables, constraints and files compared with the code; both diagrams rendered on GitHub | low |
| 13.2 | README rewritten (structure below). The long tutorial moves to `docs/api-guide.md`, the setup per system to `docs/setup.md`; no content is lost, links are corrected | 29, form | `README.md`, `docs/api-guide.md`, `docs/setup.md`, `docs/images/dashboard.png`, `docs/walkthrough.md` | All relative links and anchors checked by a throwaway script; setup commands run once | low |
| 13.3 | Demo users: a script that creates admin, customer, restaurant with 5 menu items, and rider through `POST /api/admin/users`. It can run twice (`409 EMAIL_TAKEN` is fine). The owner starts it with their admin login in their own terminal | form | `scripts/create-demo-users.mjs`, `package.json`, `README.md` | Run twice against the local app, then log in with all 4 users; the same live | low |
| 13.4 | Short ADRs: Redis GEO, SSE, BullMQ, events after the commit with sweepers, delay reasons by rules | 19.5 | `docs/adr/0004` to `0008` | Compared with the code | low |
| 13.5 | Final check (P11): brief, README, `.env.example`, `/docs` and code compared, contract items first; checklist §29; `PROGRESS.md`. Every mismatch is listed for the owner | 29 | documents only, unless the owner approves more | Full suite, smoke check on the live server | low |

### Structure of the new README

1. One sentence, live links (dashboard, `/docs`), CI badge, screenshot of the dashboard
2. **Test logins**, and how to see riders move
3. **Feature status:** M1–M7, G1, G2 and bonus, each with done / partly / not built, the proof (test or endpoint) and the limits. Batching and surge: not built
4. Results: load-test table, number of tests, AI evaluation (28 of 32, target missed)
5. How it works, short, with a small diagram → `ARCHITECTURE.md`
6. The three questions of the brief, answered in 3–4 sentences each → `docs/walkthrough.md`
7. **Setup** in 7 commands, **environment variables** (table from `.env.example`), commands
8. API overview with the required endpoints and the tracking events
9. **AI usage log**
10. Known limitations and accepted risks (public webhook secret, open eval hook, public demo admin, ETA not measured, one screen only)
11. Repository structure and further documents

## Batches

- [ ] **B1** — 13.1, 13.2, 13.3: everything that the form requires. Push, wait for the deploy, the owner creates the demo users, then test the logins live.
- [ ] **B2** — 13.4, 13.5: ADRs and final check. If it is later than 23:15, 13.4 is dropped.

**Time:** writing B1 takes me about 10 minutes with the checks, a push until the new version is live about 8 minutes (measured today). **Submit by 23:30**, also if B2 is not finished.

## Text for the form (541 of 600 characters)

> Tomato Live is a food-delivery backend: it takes paid orders, offers each ready order to the nearest free rider (30 s to accept), and streams the rider and an ETA live to the customer.
> Built with NestJS, Postgres, Redis and BullMQ. Postgres locks and constraints prevent double assignment: 100 riders and 300 orders in 2 minutes on the live server, zero double assignments. Plus signed payments, AI support, rate limits and an ops dashboard.
> Next: batching two orders on one route, surge-aware assignment, and measuring how exact the ETA is.

Links: `https://github.com/AkshitGarg24/tomato-live` and `https://api-production-30caa016.up.railway.app`

## What only the owner can do

1. After B1 is live: run the demo-user script with the own admin login.
2. Compare the Railway secrets with the repository once (search for the first characters of each on GitHub).
3. Open the live link in an incognito window and log in as the demo admin.
4. Tick "I built this myself and understand every line" only if it is right for you. Read `docs/walkthrough.md` before the interview.
5. Submit by 23:30. Turn on the uptime monitor, and upgrade to Hobby by 22 Jan at the latest.

`format.png` stays out of the repository.

## Verification

- Links and anchors of all changed documents; both Mermaid diagrams on GitHub
- `npm run lint`, `format:check`, `typecheck`, `npm test`; CI green
- Live: smoke check, the 4 demo logins, dashboard with the demo admin
- Each point of the form ticked against the published repository

## Definition of done

- [ ] All batch checks green, CI green
- [ ] Self-check done for every batch
- [ ] Deployed; live check and demo logins passed
- [ ] README has setup, `.env.example`, test logins, feature status, AI usage log; `ARCHITECTURE.md` has diagram, data model, trade-offs
- [ ] README, `.env.example` and `/docs` match the code
- [ ] PROGRESS.md updated
- [ ] Owner given explanation + judge questions
- [ ] Submitted by the owner

## Notes

(One line per completed task and per real problem found, with date.)

**B1 (2026-12-27)**

- 13.1 done: `ARCHITECTURE.md`.
- 13.2 done: new README. The tutorial is now `docs/api-guide.md`, the setup per system `docs/setup.md`. All relative links checked, none broken.
- 13.3 done: `npm run create-demo-users`, run twice on the laptop, and each login works. On the live server, the owner still has to start it.

**B2 (2026-12-27)**

- 13.4 done: ADR 0004 to 0008.
