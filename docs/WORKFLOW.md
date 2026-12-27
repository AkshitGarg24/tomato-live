# Workflow — how every section is built

> Claude Code follows this file in every session (`CLAUDE.md` points here). It defines **how** to work. **What** to build is in `docs/TOMATO_LIVE_MASTER_PLAN.md`; **where we are** is in `docs/PROGRESS.md`.
>
> **Version 4 (2026-12-27).** No reviewer agents are used any more, because the submission is only hours away. Up to Section 9, batch B2, three subagents in `.claude/agents/` reviewed every design and every batch; their reports are in `docs/reviews/`. Now the main session checks its own work (§5). This is faster, but not independent, so the tests matter even more. No Claude Code plugins are used either.

---

## 1. Two tracks

Every section is either **Track A (low risk)** or **Track B (medium / high risk)**.

| Track | Sections | Plan the section | Review the plan | Build each batch |
|---|---|---|---|---|
| **A — Low** | 1 Foundations · 2 Database schema · 3 Auth & eval hook · 12 Frontend · 13 Polish | **Plan mode** writes the section file | Owner approves | Batch loop (§4) |
| **B — Medium / High** | 4 Orders · 5 Payments · 6 Locations · 7 Dispatch · 8 Tracking & ETA · 9 AI support · 10 Simulator & audit · 11 Bonus | **Main session drafts** the section design, part by part | Comparison with the brief and the master plan → owner approves | Batch loop (§4) |

High risk within Track B: **4, 5, 7** (these also get an ADR and walkthrough notes when closed).

**Tests are the final gate everywhere.** The self-check finds gaps; passing tests show the code works.

### Flow

```text
TRACK A (low)                                  TRACK B (medium / high)
─────────────                                  ───────────────────────
A1  Plan mode → docs/sections/NN-name.md       B1  Draft design, part by part → docs/sections/NN-name.md
A2  Owner approves                             B4  Owner approves (B2 and B3 were the agent reviews)
          │                                              │
          └──────────────┬───────────────────────────────┘
                         ▼
C   For each batch (1–3 tasks), in one session:
      C1  Plan the batch (plan mode)   → assumptions, questions, files, tests → owner approves
      C2  Build (default mode)         → owner sees each diff; tests written and passing
      C3  Self-check                   → git diff read once against tasks, brief and rules (§5)
      C4  Fix                          → clear mistakes at once, decisions with the owner; tests green
      C5  Close batch                  → tick tasks, notes, PROGRESS.md, commit, explanation
D   Close section → full suite green → deploy → live check → documents match → PROGRESS.md ✅ → explanation
```

---

## 2. Section reference

| # | Track | Section file | Master plan § |
|---|---|---|---|
| 1 | A | `docs/sections/01-foundations.md` | 5, 6, 7, 10.1–10.2, 23–25 |
| 2 | A | `docs/sections/02-database-schema.md` | 8 |
| 3 | A | `docs/sections/03-auth-eval.md` | 4, 11.1–11.2, 11.11, 17.1–17.2 |
| 4 | B (high) | `docs/sections/04-orders.md` | 9, 10.5–10.6, 11.3–11.5 |
| 5 | B (high) | `docs/sections/05-payments.md` | 15, 11.10, 11.14 (mock provider) |
| 6 | B | `docs/sections/06-locations.md` | 13, 11.7 |
| 7 | B (high) | `docs/sections/07-dispatch.md` | 12, 11.8–11.9, 21 (race tests) |
| 8 | B | `docs/sections/08-tracking-eta.md` | 14, 11.6 |
| 9 | B | `docs/sections/09-ai-support.md` | 16, 11.12 |
| 10 | B | `docs/sections/10-simulator-audit.md` | 19.1–19.3, 22, 11.13 |
| 11 | B | `docs/sections/11-bonus.md` | 17.4, 18 |
| 12 | A | `docs/sections/12-frontend.md` | 20 |
| 13 | A | `docs/sections/13-polish.md` | 19.5, 28, 29 |

Review reports exist up to Section 9, batch B2, under `docs/reviews/section-NN/`. They stay in the repository as evidence of how the project was built, and are never edited.

---

## 3. Rules for planning a section (both tracks)

**Every task has:** an id (`N.1`, `N.2`, …), what it builds, the master plan § it implements, the files it touches, how it is tested, and a risk level (low / medium / high).

**Batching rules:**
- **Group** tasks that touch the same files or the same concept and only make sense together.
- **Keep separate** any high-risk task, and any task that could fail independently.
- **At most 3 tasks per batch.** Every batch ends with tests passing and a commit.
- Batches are ordered so each one builds only on finished, tested work.

**Rules for the section file:**
- It **references** the master plan; it never re-specifies it, so the two cannot drift apart. (Track B designs add *how* to build — files, interfaces, test cases, edge cases — not new product decisions.)
- Decisions in master plan §26 are fixed. If planning shows the master plan is wrong or incomplete: stop, ask the owner, update the plan, log it in `PROGRESS.md`.
- Questions for the owner are asked **before** approval, not during coding.
- The file ends with the task and batch tables from the template in §8.

**Track B drafting (B1)** works one part at a time and pauses for the owner after each: scope → files and modules → interfaces and data flow → edge cases and failure modes → test cases → tasks and batches. Before finishing, the main session compares the design with `docs/BRIEF.md` and the master plan and lists every mismatch for the owner to decide; it never fixes one silently.

---

## 4. The batch loop (both tracks)

| Step | Mode | Rule |
|---|---|---|
| **C1 Plan the batch** | Plan mode | List: assumptions (each marked "covered by plan §…" or "**question for owner**"), files to create or change, tests to write, and anything that differs from the section file. Any assumption not covered by the master plan, the section file or `BRIEF.md` → **ask the owner**. Wait for approval |
| **C2 Build** | Default mode (owner sees each diff) | Implement exactly the approved plan. Write the batch's tests (unit; integration where Postgres / Redis are touched). Run them until green. If something must deviate from the plan, stop and ask |
| **C3 Self-check** | Default mode | The main session reads `git diff` once and checks the points of §5. No subagent, no report |
| **C4 Fix** | Default mode | Fix clear mistakes at once and re-run the tests that they touch. Anything that needs a decision, changes the approved plan or touches `docs/BRIEF.md` or a §26 decision → ask the owner. Tell the owner in a few lines what was found and fixed |
| **C5 Close** | Default mode | See "Closing a batch" below |

**Closing a batch:**
1. Tick the batch's tasks in the section file, one line per task (what was built, test names).
2. One line in the section file's Notes for each real problem that the self-check found.
3. Update `docs/PROGRESS.md`.
4. Full test suite green.
5. Commit (Conventional Commits: `feat(orders): …`, `test(dispatch): …`).
6. Explain to the owner in plain language, no analogies: what was built and why; how to run and verify it; 2–3 judge questions with answers.

**Closing a section:**
1. Full suite green (unit, integration, race tests where they exist).
2. Deploy to Railway; run the live smoke check.
3. Check that README, `.env.example` and `/docs` match what the section changed; fix or log every mismatch with the owner.
4. Mark the section ✅ in `docs/PROGRESS.md`; set the next section as current.
5. Full-section explanation for the owner (what was added, key decisions, judge questions).
6. High-risk sections (4, 5, 7): write or update the ADR in `docs/adr/` and the matching part of `docs/walkthrough.md`.

---

## 5. Rules for the self-check

- **Do not start** `design-reviewer`, `code-reviewer`, `drift-checker` or any other agent for a review. Their files stay in `.claude/agents/` only as history.
- Read the whole diff once, after the tests are green, and check:
  1. **Tasks:** everything that the batch's tasks ask for is there, and nothing that nobody asked for.
  2. **Contract:** paths, field names, status codes and shapes are those of `docs/BRIEF.md`.
  3. **Core design rules** of `CLAUDE.md`: constraints and conditional updates, database clock, lock order, no slow work in requests, no Postgres in the ping path, one error format.
  4. **Failures:** two requests at once, a crash between two steps, Redis or Postgres not reachable, resources that are never closed.
  5. **Security:** who may call it and whose data they see; no secret in code or logs; nothing company-internal.
  6. **Tests:** they also cover the failures, and would fail without the change.
- Once per batch, in a few minutes. It does not replace a missing test.
- Never call it an independent review, neither in documents nor in the walkthrough.

---

## 6. Session hygiene

- **Start every section in a fresh session** (`/clear`). Everything needed is in files.
- **Track B: run B1 and B4 in one session.**
- **Each batch runs C1 → C5 in one session**, then `/clear` before the next batch.
- **End every session** by updating `docs/PROGRESS.md` (prompt P9).

---

## 7. Prompts (copy and paste)

Replace only the values in `<angle brackets>`. Section numbers, file names and plan § are in §2.

### P1 — Start a Track A section (plan mode on: Shift+Tab)

**Section 1**
```text
Start Section 1 (Track A) following docs/WORKFLOW.md. Read CLAUDE.md, docs/PROGRESS.md, docs/WORKFLOW.md §3 and §8, and master plan §5, §6, §7, §10.1–10.2, §23–25. Write docs/sections/01-foundations.md using the template in WORKFLOW.md §8, with tasks and batches following the rules in §3. Ask me anything unclear before finishing. Don't write code.
```

**Section 2**
```text
Start Section 2 (Track A) following docs/WORKFLOW.md. Read CLAUDE.md, docs/PROGRESS.md, docs/WORKFLOW.md §3 and §8, and master plan §8. Write docs/sections/02-database-schema.md using the template in WORKFLOW.md §8, with tasks and batches following the rules in §3. Ask me anything unclear before finishing. Don't write code.
```

**Section 3**
```text
Start Section 3 (Track A) following docs/WORKFLOW.md. Read CLAUDE.md, docs/PROGRESS.md, docs/WORKFLOW.md §3 and §8, docs/BRIEF.md, and master plan §4, §11.1–11.2, §11.11, §17.1–17.2. Write docs/sections/03-auth-eval.md using the template in WORKFLOW.md §8, with tasks and batches following the rules in §3. Ask me anything unclear before finishing. Don't write code.
```

**Section 12**
```text
Start Section 12 (Track A) following docs/WORKFLOW.md. Read CLAUDE.md, docs/PROGRESS.md, docs/WORKFLOW.md §3 and §8, and master plan §20. Write docs/sections/12-frontend.md using the template in WORKFLOW.md §8, with tasks and batches following the rules in §3. Ask me anything unclear before finishing. Don't write code.
```

**Section 13**
```text
Start Section 13 (Track A) following docs/WORKFLOW.md. Read CLAUDE.md, docs/PROGRESS.md, docs/WORKFLOW.md §3 and §8, and master plan §19.5, §28, §29. Write docs/sections/13-polish.md using the template in WORKFLOW.md §8, with tasks and batches following the rules in §3. Ask me anything unclear before finishing. Don't write code.
```

### P2 — Draft a Track B section (plan mode off)

**Section 4**
```text
Write the implementation design for Section 4 (Orders & state machine) following docs/WORKFLOW.md step B1, and save it as docs/sections/04-orders.md. Inputs: CLAUDE.md, docs/BRIEF.md, docs/PROGRESS.md, docs/WORKFLOW.md §3 and §8, and master plan §9, §10.5–10.6, §11.3–11.5. The master plan and its decisions (§26) are fixed — don't reopen them. Work one part at a time (scope; files and modules; interfaces and data flow; edge cases and failure modes; test cases; tasks and batches) and pause after each part for my feedback. Before finishing, compare the design with docs/BRIEF.md and the master plan and list every mismatch for me to decide — don't fix them silently. Don't write code.
```

**Section 5**
```text
Write the implementation design for Section 5 (Payments) following docs/WORKFLOW.md step B1, and save it as docs/sections/05-payments.md. Inputs: CLAUDE.md, docs/BRIEF.md, docs/PROGRESS.md, docs/WORKFLOW.md §3 and §8, and master plan §15, §11.10, §11.14. The master plan and its decisions (§26) are fixed — don't reopen them. Work one part at a time (scope; files and modules; interfaces and data flow; edge cases and failure modes; test cases; tasks and batches) and pause after each part for my feedback. Before finishing, compare the design with docs/BRIEF.md and the master plan and list every mismatch for me to decide — don't fix them silently. Don't write code.
```

**Section 6**
```text
Write the implementation design for Section 6 (Rider locations) following docs/WORKFLOW.md step B1, and save it as docs/sections/06-locations.md. Inputs: CLAUDE.md, docs/BRIEF.md, docs/PROGRESS.md, docs/WORKFLOW.md §3 and §8, and master plan §13, §11.7. The master plan and its decisions (§26) are fixed — don't reopen them. Work one part at a time (scope; files and modules; interfaces and data flow; edge cases and failure modes; test cases; tasks and batches) and pause after each part for my feedback. Before finishing, compare the design with docs/BRIEF.md and the master plan and list every mismatch for me to decide — don't fix them silently. Don't write code.
```

**Section 7**
```text
Write the implementation design for Section 7 (Dispatch) following docs/WORKFLOW.md step B1, and save it as docs/sections/07-dispatch.md. Inputs: CLAUDE.md, docs/BRIEF.md, docs/PROGRESS.md, docs/WORKFLOW.md §3 and §8, and master plan §12, §11.8–11.9, §21. The master plan and its decisions (§26) are fixed — don't reopen them. Work one part at a time (scope; files and modules; interfaces and data flow; edge cases and failure modes; test cases; tasks and batches) and pause after each part for my feedback. Before finishing, compare the design with docs/BRIEF.md and the master plan and list every mismatch for me to decide — don't fix them silently. The test cases must include every race test in master plan §21. Don't write code.
```

**Section 8**
```text
Write the implementation design for Section 8 (Live tracking & ETA) following docs/WORKFLOW.md step B1, and save it as docs/sections/08-tracking-eta.md. Inputs: CLAUDE.md, docs/BRIEF.md, docs/PROGRESS.md, docs/WORKFLOW.md §3 and §8, and master plan §14, §11.6. The master plan and its decisions (§26) are fixed — don't reopen them. Work one part at a time (scope; files and modules; interfaces and data flow; edge cases and failure modes; test cases; tasks and batches) and pause after each part for my feedback. Before finishing, compare the design with docs/BRIEF.md and the master plan and list every mismatch for me to decide — don't fix them silently. Don't write code.
```

**Section 9**
```text
Write the implementation design for Section 9 (AI support) following docs/WORKFLOW.md step B1, and save it as docs/sections/09-ai-support.md. Inputs: CLAUDE.md, docs/BRIEF.md, docs/PROGRESS.md, docs/WORKFLOW.md §3 and §8, and master plan §16, §11.12. The master plan and its decisions (§26) are fixed — don't reopen them. Work one part at a time (scope; files and modules; interfaces and data flow; edge cases and failure modes; test cases; tasks and batches) and pause after each part for my feedback. Before finishing, compare the design with docs/BRIEF.md and the master plan and list every mismatch for me to decide — don't fix them silently. Don't write code.
```

**Section 10**
```text
Write the implementation design for Section 10 (Simulator, load test & audit) following docs/WORKFLOW.md step B1, and save it as docs/sections/10-simulator-audit.md. Inputs: CLAUDE.md, docs/BRIEF.md, docs/PROGRESS.md, docs/WORKFLOW.md §3 and §8, and master plan §19.1–19.3, §22, §11.13, §1.4. The master plan and its decisions (§26) are fixed — don't reopen them. Work one part at a time (scope; files and modules; interfaces and data flow; edge cases and failure modes; test cases; tasks and batches) and pause after each part for my feedback. Before finishing, compare the design with docs/BRIEF.md and the master plan and list every mismatch for me to decide — don't fix them silently. Don't write code.
```

**Section 11**
```text
Write the implementation design for Section 11 (Bonus: rate limiting, batching, surge) following docs/WORKFLOW.md step B1, and save it as docs/sections/11-bonus.md. Inputs: CLAUDE.md, docs/BRIEF.md, docs/PROGRESS.md, docs/WORKFLOW.md §3 and §8, and master plan §17.4, §18, §12. The master plan and its decisions (§26) are fixed — don't reopen them. Work one part at a time (scope; files and modules; interfaces and data flow; edge cases and failure modes; test cases; tasks and batches) and pause after each part for my feedback. Before finishing, compare the design with docs/BRIEF.md and the master plan and list every mismatch for me to decide — don't fix them silently. Build order is rate limiting → batching → surge; include the migrations. Don't write code.
```

P3 and P4 were the prompts for the agent reviews. They no longer exist; after P2 comes P5.

### P5 — Approve the section plan (both tracks)

```text
I approve docs/sections/<NN-name>.md. Set its status to "in progress", update docs/PROGRESS.md (current section <N>, status 🟨), and commit with "docs(section-<N>): approved section plan".
```
Then `/clear`.

### P6 — Plan a batch (step C1; plan mode on)

```text
Plan batch <BN> of docs/sections/<NN-name>.md (tasks <N.x–N.y>) following docs/WORKFLOW.md §4 step C1. Read CLAUDE.md and the master plan sections the tasks reference. List assumptions (each marked "covered by plan §…" or "question for owner"), files to create or change, tests to write, and anything that differs from the section file. Ask your questions, then wait for my approval.
```

### P7 — Build and check a batch (steps C2–C4; plan mode off, default mode)

```text
Build batch <BN> exactly as approved, following docs/WORKFLOW.md §4 steps C2–C4. Write and run the tests until green. Then do the self-check of §5 yourself, without any agent. Fix clear mistakes, ask me about anything that needs a decision, and tell me in a few lines what you found.
```

### P8 — Close a batch (step C5)

```text
Close batch <BN> of Section <N> following docs/WORKFLOW.md §4 "Closing a batch".
```
Then `/clear`.

### P9 — End a work session (always)

```text
Update docs/PROGRESS.md with where we stopped, what's next, and any open questions.
```

### P10 — Close a section

```text
Close Section <N> following docs/WORKFLOW.md §4 "Closing a section".
```

### P11 — Final check of the documents (before submission)

```text
Without any agent: go through the final submission checklist (master plan §29), and compare docs/BRIEF.md, README.md, .env.example and /docs with the code. List every mismatch with your recommendation (fix doc / fix code / accept), contract items of the brief first, and apply only what I approve.
```

### P12 — Unsure about a problem

Bring it to the claude.ai chat, or ask:
```text
Explain this problem to me in plain language: what the problem is, what happens if we ignore it, and what fixing it costs. <paste problem>
```

---

## 8. Section file template

Track A writes this in plan mode. Track B's design may add its own parts (files and modules, interfaces, data flow, edge cases, test cases), but must end with the **Tasks** and **Batches** tables and include the **Definition of done** and **Notes** sections.

```markdown
# Section N — <Name>

**Track:** A | B   **Risk:** low | medium | high
**Master plan sections:** §x, §y
**Status:** planning | in progress | done

## Goal
One or two sentences: what exists when this section is done.

## Questions answered before starting
- Q: … → A: … (owner, date)

## Tasks

| ID | Task | Plan § | Files | Test | Risk |
|---|---|---|---|---|---|
| N.1 | … | §… | … | … | low |

## Batches

- [ ] **B1** — N.1, N.2: <why they belong together>
- [ ] **B2** — N.3: <why separate>

## Definition of done
- [ ] All batch tests green, full suite green
- [ ] Self-check done for every batch
- [ ] Deployed; live check passed
- [ ] README, `.env.example` and `/docs` match the code
- [ ] PROGRESS.md updated
- [ ] Owner given explanation + judge questions
- [ ] (High-risk sections) ADR and walkthrough notes written

## Notes
(One line per completed task and per real problem found, with date.)
```
