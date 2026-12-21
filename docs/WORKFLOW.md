# Workflow — how every section is built

> Claude Code follows this file in every session (`CLAUDE.md` points here). It defines **how** to work. **What** to build is in `docs/TOMATO_LIVE_MASTER_PLAN.md`; **where we are** is in `docs/PROGRESS.md`.

---

## 1. Two tracks

Every section is either **Track A (low risk)** or **Track B (medium / high risk)**.

| Track | Sections | Plan the section | Review the plan | Build each batch |
|---|---|---|---|---|
| **A — Low** | 1 Foundations · 2 Database schema · 3 Auth & eval hook · 12 Frontend · 13 Polish | **Plan mode** writes the section file | Owner approves | `/egm:egm-lite` |
| **B — Medium / High** | 4 Orders · 5 Payments · 6 Locations · 7 Dispatch · 8 Tracking & ETA · 9 AI support · 10 Simulator & audit · 11 Bonus | **`/egm:egm-draft`** writes the section design | **`/egm:egm-review`** → **`/egm:egm-resolve`** → owner approves | `/egm:egm-lite` |

High risk within Track B: **4, 5, 7** (these also get an ADR and walkthrough notes when closed).

Notes:
- **Plan mode is used only in Track A.** In Track B, `egm-draft` already works without writing code and pauses for feedback after each part; plan mode would also block it from saving the design file.
- **`egm-lite` is used for every batch in both tracks.** It always ends with an isolated Goldfish review of the code changes.
- **`egm-brainstorm` is not used.** Design decisions are already made (master plan §26) and are not reopened.
- **Tests are the final gate everywhere.** Reviews find gaps; passing tests show the code works.

### Flow

```text
TRACK A (low)                                  TRACK B (medium / high)
─────────────                                  ───────────────────────
A1  Plan mode → docs/sections/NN-name.md       B1  /egm:egm-draft → docs/sections/NN-name.md
A2  Owner approves                             B2  /egm:egm-review (fresh reviewers, 5 stages)
                                               B3  /egm:egm-resolve (same session as B1)
                                               B4  Owner approves
          │                                              │
          └──────────────┬───────────────────────────────┘
                         ▼
C   For each batch (1–3 tasks):
      C1  /egm:egm-lite  → critique → checklist → build → tests → Goldfish code review → resolution
      C2  Close batch    → tick tasks, notes, PROGRESS.md, full tests green, commit, explanation
D   Close section       → full suite green → deploy → live check → PROGRESS.md ✅ → section explanation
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
- The file ends with the task and batch tables from the template in §7.

---

## 4. Rules for building a batch (both tracks)

| egm-lite gate | Rule |
|---|---|
| Critique / assumptions | Any assumption not covered by the master plan, the section file or `BRIEF.md` → **ask the owner**, don't guess |
| Checklist + spec review | **Track A:** accept the spec review if egm-lite recommends it. **Track B:** the design was already reviewed — skip the spec review unless the batch changes the reviewed design |
| Execution | Tests for the batch are written and pass (unit; integration where Postgres / Redis are touched) |
| Goldfish code review | Always run. Every finding is shown to the owner with a recommendation (fix, or contest with evidence). Nothing is silently ignored. Nothing contradicting `docs/BRIEF.md` is accepted |

`egm_lite_checklist.md` is scratch (overwritten each run, listed in `.gitignore`). The permanent record is the section file.

**Closing a batch:**
1. Tick the batch's tasks in the section file, one line per task (what was built, test names).
2. One line per review finding accepted or rejected.
3. Update `docs/PROGRESS.md`.
4. Full test suite green.
5. Commit (Conventional Commits: `feat(orders): …`, `test(dispatch): …`).
6. Explain to the owner in plain language, no analogies: what was built and why; how to run and verify it; 2–3 judge questions with answers.

**Closing a section:**
1. Full suite green (unit, integration, race tests where they exist).
2. Deploy to Railway; run the live smoke check.
3. Mark the section ✅ in `docs/PROGRESS.md`; set the next section as current.
4. Full-section explanation for the owner (what was added, key decisions, judge questions).
5. High-risk sections (4, 5, 7): write or update the ADR in `docs/adr/` and the matching part of `docs/walkthrough.md`.

---

## 5. Session hygiene

- **Start every section in a fresh session** (`/clear`). Everything needed is in files.
- **Track B: run B1 → B2 → B3 in the same session.** `egm-resolve` must run in the session that wrote the draft, because that session knows the reasons behind each choice.
- After the section plan is approved, `/clear` again before the first batch. Batches can each start fresh.
- **End every session** by updating `docs/PROGRESS.md` (prompt P8).

---

## 6. Prompts (copy and paste)

Replace only the values in `<angle brackets>`. Section numbers, file names and plan § are in §2.

### P1 — Start a Track A section (Sections 1, 2, 3, 12, 13; plan mode on: Shift+Tab)

Ready-to-use versions:

**Section 1**
```text
Start Section 1 (Track A) following docs/WORKFLOW.md. Read CLAUDE.md, docs/PROGRESS.md, docs/WORKFLOW.md §3 and §7, and master plan §5, §6, §7, §10.1–10.2, §23–25. Write docs/sections/01-foundations.md using the template in WORKFLOW.md §7, with tasks and batches following the rules in §3. Ask me anything unclear before finishing. Don't write code.
```

**Section 2**
```text
Start Section 2 (Track A) following docs/WORKFLOW.md. Read CLAUDE.md, docs/PROGRESS.md, docs/WORKFLOW.md §3 and §7, and master plan §8. Write docs/sections/02-database-schema.md using the template in WORKFLOW.md §7, with tasks and batches following the rules in §3. Ask me anything unclear before finishing. Don't write code.
```

**Section 3**
```text
Start Section 3 (Track A) following docs/WORKFLOW.md. Read CLAUDE.md, docs/PROGRESS.md, docs/WORKFLOW.md §3 and §7, docs/BRIEF.md, and master plan §4, §11.1–11.2, §11.11, §17.1–17.2. Write docs/sections/03-auth-eval.md using the template in WORKFLOW.md §7, with tasks and batches following the rules in §3. Ask me anything unclear before finishing. Don't write code.
```

**Section 12**
```text
Start Section 12 (Track A) following docs/WORKFLOW.md. Read CLAUDE.md, docs/PROGRESS.md, docs/WORKFLOW.md §3 and §7, and master plan §20. Write docs/sections/12-frontend.md using the template in WORKFLOW.md §7, with tasks and batches following the rules in §3. Ask me anything unclear before finishing. Don't write code.
```

**Section 13**
```text
Start Section 13 (Track A) following docs/WORKFLOW.md. Read CLAUDE.md, docs/PROGRESS.md, docs/WORKFLOW.md §3 and §7, and master plan §19.5, §28, §29. Write docs/sections/13-polish.md using the template in WORKFLOW.md §7, with tasks and batches following the rules in §3. Ask me anything unclear before finishing. Don't write code.
```

### P2 — Draft a Track B section (Sections 4–11; plan mode off)

Generic form:
```text
/egm:egm-draft Write the implementation design for Section <N> (<Name>) and save it as docs/sections/<NN-name>.md. Inputs: CLAUDE.md, docs/BRIEF.md, docs/PROGRESS.md, docs/WORKFLOW.md §3 and §7, and master plan <plan §>. The master plan and its decisions (§26) are fixed — don't reopen them; ask me if anything is missing or unclear. The design must cover: files and modules, interfaces, data flow, edge cases, and the test cases. It must end with the task and batch tables from WORKFLOW.md §7, following the batching rules in §3.
```

Ready-to-use versions:

**Section 4**
```text
/egm:egm-draft Write the implementation design for Section 4 (Orders & state machine) and save it as docs/sections/04-orders.md. Inputs: CLAUDE.md, docs/BRIEF.md, docs/PROGRESS.md, docs/WORKFLOW.md §3 and §7, and master plan §9, §10.5–10.6, §11.3–11.5. The master plan and its decisions (§26) are fixed — don't reopen them; ask me if anything is missing or unclear. The design must cover: files and modules, interfaces, data flow, edge cases, and the test cases. It must end with the task and batch tables from WORKFLOW.md §7, following the batching rules in §3.
```

**Section 5**
```text
/egm:egm-draft Write the implementation design for Section 5 (Payments) and save it as docs/sections/05-payments.md. Inputs: CLAUDE.md, docs/BRIEF.md, docs/PROGRESS.md, docs/WORKFLOW.md §3 and §7, and master plan §15, §11.10, §11.14. The master plan and its decisions (§26) are fixed — don't reopen them; ask me if anything is missing or unclear. The design must cover: files and modules, interfaces, data flow, edge cases, and the test cases. It must end with the task and batch tables from WORKFLOW.md §7, following the batching rules in §3.
```

**Section 6**
```text
/egm:egm-draft Write the implementation design for Section 6 (Rider locations) and save it as docs/sections/06-locations.md. Inputs: CLAUDE.md, docs/BRIEF.md, docs/PROGRESS.md, docs/WORKFLOW.md §3 and §7, and master plan §13, §11.7. The master plan and its decisions (§26) are fixed — don't reopen them; ask me if anything is missing or unclear. The design must cover: files and modules, interfaces, data flow, edge cases, and the test cases. It must end with the task and batch tables from WORKFLOW.md §7, following the batching rules in §3.
```

**Section 7**
```text
/egm:egm-draft Write the implementation design for Section 7 (Dispatch) and save it as docs/sections/07-dispatch.md. Inputs: CLAUDE.md, docs/BRIEF.md, docs/PROGRESS.md, docs/WORKFLOW.md §3 and §7, and master plan §12, §11.8–11.9, §21. The master plan and its decisions (§26) are fixed — don't reopen them; ask me if anything is missing or unclear. The design must cover: files and modules, interfaces, data flow, edge cases, and the test cases including all race tests in §21. It must end with the task and batch tables from WORKFLOW.md §7, following the batching rules in §3.
```

**Section 8**
```text
/egm:egm-draft Write the implementation design for Section 8 (Live tracking & ETA) and save it as docs/sections/08-tracking-eta.md. Inputs: CLAUDE.md, docs/BRIEF.md, docs/PROGRESS.md, docs/WORKFLOW.md §3 and §7, and master plan §14, §11.6. The master plan and its decisions (§26) are fixed — don't reopen them; ask me if anything is missing or unclear. The design must cover: files and modules, interfaces, data flow, edge cases, and the test cases. It must end with the task and batch tables from WORKFLOW.md §7, following the batching rules in §3.
```

**Section 9**
```text
/egm:egm-draft Write the implementation design for Section 9 (AI support) and save it as docs/sections/09-ai-support.md. Inputs: CLAUDE.md, docs/BRIEF.md, docs/PROGRESS.md, docs/WORKFLOW.md §3 and §7, and master plan §16, §11.12. The master plan and its decisions (§26) are fixed — don't reopen them; ask me if anything is missing or unclear. The design must cover: files and modules, interfaces, data flow, edge cases, and the test cases. It must end with the task and batch tables from WORKFLOW.md §7, following the batching rules in §3.
```

**Section 10**
```text
/egm:egm-draft Write the implementation design for Section 10 (Simulator, load test & audit) and save it as docs/sections/10-simulator-audit.md. Inputs: CLAUDE.md, docs/BRIEF.md, docs/PROGRESS.md, docs/WORKFLOW.md §3 and §7, and master plan §19.1–19.3, §22, §11.13, §1.4. The master plan and its decisions (§26) are fixed — don't reopen them; ask me if anything is missing or unclear. The design must cover: files and modules, interfaces, data flow, edge cases, and the test cases. It must end with the task and batch tables from WORKFLOW.md §7, following the batching rules in §3.
```

**Section 11**
```text
/egm:egm-draft Write the implementation design for Section 11 (Bonus: rate limiting, batching, surge) and save it as docs/sections/11-bonus.md. Inputs: CLAUDE.md, docs/BRIEF.md, docs/PROGRESS.md, docs/WORKFLOW.md §3 and §7, and master plan §17.4, §18, §12. Build order is rate limiting → batching → surge. The master plan and its decisions (§26) are fixed — don't reopen them; ask me if anything is missing or unclear. The design must cover: files and modules, interfaces, migrations, data flow, edge cases, and the test cases. It must end with the task and batch tables from WORKFLOW.md §7, following the batching rules in §3.
```

### P3 — Review a Track B design (same session as P2)

```text
/egm:egm-review docs/sections/<NN-name>.md
```
Choose **stop after each stage** when asked.

### P4 — Resolve the review findings (same session as P2)

```text
/egm:egm-resolve
```
Then, before accepting fixes:
```text
Before applying any fix: list each finding with your recommendation (accept / reject, one line why). Reject anything that contradicts docs/BRIEF.md or reopens a decision in master plan §26 — flag those for me instead. Apply only what I approve, and record each accepted or rejected finding in the Notes section of the section file.
```

### P5 — Approve the section plan (both tracks)

```text
I approve docs/sections/<NN-name>.md. Set its status to "in progress", update docs/PROGRESS.md (current section <N>, status 🟨), and commit with "docs(section-<N>): approved section plan".
```
Then `/clear`.

### P6 — Build a batch (both tracks)

**Track A:**
```text
/egm:egm-lite Implement batch <BN> from docs/sections/<NN-name>.md (tasks <N.x–N.y>), following CLAUDE.md, docs/WORKFLOW.md §4 and the master plan sections referenced in the section file.
```

**Track B:**
```text
/egm:egm-lite Implement batch <BN> from docs/sections/<NN-name>.md (tasks <N.x–N.y>), following CLAUDE.md, docs/WORKFLOW.md §4 and the master plan sections referenced in the section file. The section design has already passed a full Goldfish review: skip the spec review unless this batch changes the reviewed design.
```

### P7 — Close a batch

```text
Close batch <BN> of Section <N> following docs/WORKFLOW.md §4 "Closing a batch".
```

### P8 — End a work session (always)

```text
Update docs/PROGRESS.md with where we stopped, what's next, and any open questions.
```

### P9 — Close a section

```text
Close Section <N> following docs/WORKFLOW.md §4 "Closing a section".
```

### P10 — Unsure about a review finding

Copy the finding and bring it to the claude.ai chat, or ask:
```text
Explain this review finding to me in plain language: what the problem is, what happens if we ignore it, and what fixing it costs. <paste finding>
```

---

## 7. Section file template

Track A writes this in plan mode. Track B's `egm-draft` design may use its own structure, but must end with the **Tasks** and **Batches** tables and include the **Definition of done** and **Notes** sections.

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
- [ ] Deployed; live check passed
- [ ] PROGRESS.md updated
- [ ] Owner given explanation + judge questions
- [ ] (High-risk sections) ADR and walkthrough notes written

## Notes and review findings
(One line per completed task and per review finding accepted / rejected, with date.)
```
