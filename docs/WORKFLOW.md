# Workflow — how every section is built

> This file defines the build process. Claude Code follows it in every session (`CLAUDE.md` points here). It covers **how** to work; **what** to build is in `docs/TOMATO_LIVE_MASTER_PLAN.md`, and **where we are** is in `docs/PROGRESS.md`.

## 1. Overview

Every section of the roadmap (`docs/PROGRESS.md`) is built in four steps:

```text
Step 1  Section plan     break the section into tasks and batches → owner approves
        (high-risk sections only: full Goldfish review of the section plan)
Step 2  Build a batch    /egm:egm-lite: critique → checklist → build → tests → Goldfish code review
Step 3  Close the batch  tick tasks, update PROGRESS.md, commit, explain
        … repeat Steps 2–3 for every batch …
Step 4  Close section    all tests green → deploy → verify live → mark done → full explanation
```

**Tests are the final gate at every step.** Reviews find gaps; passing tests show the code works.

## 2. Review levels

| Level | When | Tool |
|---|---|---|
| Section plan | Start of every section | Claude Code plan mode; written to `docs/sections/NN-name.md`; owner approves |
| Batch (1–3 tasks) | Every batch | `/egm:egm-lite` (includes an isolated Goldfish review of the code changes) |
| Full design review | Before coding the **high-risk sections** only | `/egm:egm-review docs/sections/NN-name.md` |

**Risk per section:**

| Section | Risk | Full review of the section plan? |
|---|---|---|
| 1 Foundations, 2 Schema, 3 Auth & eval hook, 6 Locations, 9 AI support, 10 Simulator & audit, 12 Frontend, 13 Polish | Low / medium | No — `egm-lite` per batch is enough |
| **4 Orders & state machine** (idempotency, transitions) | High | **Yes** |
| **5 Payments** (signature, replay, exactly-once) | High | **Yes** |
| **7 Dispatch** (accept transaction, expiry, concurrency) | High | **Yes** |
| 8 Tracking & ETA, 11 Bonus | Medium | No, unless a batch's `egm-lite` spec review recommends it |

## 3. Step 1 — Section plan

Run in **plan mode** (Shift+Tab), so nothing is edited until the owner approves.

Claude Code reads `CLAUDE.md`, `docs/PROGRESS.md` and the master plan sections listed for that section, then writes `docs/sections/NN-name.md` using the template in §8.

**Each task has:** an id (`1.1`, `1.2`, …), what it builds, the master plan section it implements, files it touches, how it is tested, and a risk level (low / medium / high).

**Batching rules:**
- **Group** tasks that touch the same files or the same concept and only make sense together (for example "NestJS skeleton + config validation").
- **Keep separate** any high-risk task, and any task that could fail independently.
- **At most 3 tasks per batch.** Every batch must end with tests passing and a commit.
- Batches are ordered so each one builds only on finished, tested work.

**Rules for the section file:**
- It is a **task checklist that references the master plan**. It never copies or re-specifies the plan's content, so the two cannot drift apart.
- If planning reveals that the master plan is wrong or incomplete: stop, ask the owner, then update the plan and log the change in `PROGRESS.md`.
- Questions for the owner are asked **before** the plan is approved, not during coding.

**High-risk sections (4, 5, 7):** after the owner approves the section plan, run `/egm:egm-review docs/sections/NN-name.md` (stop after each stage). Bring the findings to the owner; apply only approved changes; log them in the section file.

## 4. Step 2 — Build a batch with egm-lite

```text
/egm:egm-lite Implement batch BN from docs/sections/NN-name.md (tasks N.x–N.y), following CLAUDE.md and the referenced master plan sections.
```

At each egm-lite gate:

| Gate | Rule |
|---|---|
| Critique / assumptions | Any assumption that is not covered by the master plan or `BRIEF.md` → **ask the owner**, don't guess |
| Checklist + spec review | Accept the recommended spec review for medium/high-risk tasks; it may be skipped for low-risk ones |
| Execution | Tests for the batch are written and must pass (unit, plus integration where the task touches Postgres/Redis) |
| Goldfish code review | Every finding is listed for the owner with a recommendation: fix, or contest with evidence. Never silently ignore a finding. Never accept one that contradicts `docs/BRIEF.md` |

`egm_lite_checklist.md` is scratch: each run overwrites it, and it is listed in `.gitignore`. The permanent record is the section file.

## 5. Step 3 — Close the batch

1. Tick the batch's tasks in the section file and add a one-line note per task (what was built, test names).
2. Record any review findings accepted or rejected (one line each) in the section file.
3. Update `docs/PROGRESS.md` (current section, session note).
4. Run the full test suite; it must be green.
5. Commit with a Conventional Commit message (`feat(orders): …`, `test(dispatch): …`). One commit per batch, or one per task if tasks are independent.
6. Explain to the owner, in plain language and without analogies:
   - what was built and why it was built that way;
   - how to run and verify it;
   - 2–3 questions a judge could ask about it, with answers.

## 6. Step 4 — Close the section

1. Full test suite green (unit, integration, race tests where they exist).
2. Deploy to Railway; run the smoke check against the live URL (from Section 1 onward).
3. Mark the section ✅ in `docs/PROGRESS.md`; set the next section as current.
4. Give the owner a full-section explanation (architecture of what was added, key decisions, likely judge questions).
5. For high-risk sections, `docs/walkthrough.md` and the relevant ADR (`docs/adr/`) are written or updated as part of closing.

## 7. Prompt library (for the owner)

**Start a section (plan mode):**
> Start Section N following docs/WORKFLOW.md Step 1. Read CLAUDE.md, docs/PROGRESS.md and the master plan sections listed for Section N. Write docs/sections/NN-name.md with tasks and batches. Ask me anything unclear. Don't write code.

**Full review (Sections 4, 5, 7 only, after approving the section plan):**
> /egm:egm-review docs/sections/NN-name.md

**Build a batch:**
> /egm:egm-lite Implement batch BN from docs/sections/NN-name.md (tasks N.x–N.y), following CLAUDE.md and the referenced master plan sections.

**Close a batch:**
> Close batch BN following docs/WORKFLOW.md Step 3.

**Close a section:**
> Close Section N following docs/WORKFLOW.md Step 4.

**End of a work session (always):**
> Update docs/PROGRESS.md with where we stopped and what's next.

## 8. Section file template

```markdown
# Section N — <Name>

**Master plan sections:** §x, §y
**Status:** planning | in progress | done
**Risk:** low | medium | high   **Full Goldfish review:** yes / no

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
- [ ] Deployed; live check passed (from Section 1 on)
- [ ] PROGRESS.md updated
- [ ] Owner given explanation + judge questions

## Notes and review findings
(One line per task completed, and per review finding accepted / rejected, with date.)
```
