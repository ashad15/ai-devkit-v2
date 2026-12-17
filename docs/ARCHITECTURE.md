# claude-devkit — Architecture

An **adversarial multi-agent engineering org**, run by Claude Code, that turns a
single prompt (`/task "<what you want>"`) into reviewed, tested, standards-clean
code. It is the Claude Code counterpart to `ai-devkit` (which targets Cursor):
same agent brains, re-platformed onto Claude Code's subagents, slash commands,
and skills — and upgraded from a linear pipeline into a coordinator-led org with
**adversarial skeptics** at every phase.

> Design principle: **the model is cheap to ask and expensive to trust.** So we
> never let one agent both produce and bless its own work. Producers and critics
> run **independently** (unbiased), and a reconciler decides. Quality comes from
> the structure, not from any single agent being smart.

---

## 1. The org chart

```
                         ┌─────────────────┐
            /task ───────►   COORDINATOR    │  (the boss — holds full context,
                         │   (main session) │   drives every phase, hands each
                         └───────┬─────────-┘   agent ONLY its scoped context)
                                 │
                    GATE 1: you confirm the task (intake)
                                 │
   ┌──────────────PLANNING (quick, ≤2 rounds)─────────────────┐
   │  planner ── writes plan.detail.md + plan.brief.md        │
   │     │                                                    │
   │  plan-skeptic ── own context; BLOCKER/MAJOR flaws first  │
   │     │                                                    │
   │  plan-reviewer ── quick verdict ─► at most one revision  │
   └──────────────────────────────────────────────────────────┘
                                 │  (consensus → GATE 2: you approve plan + access manifest)
                                 ▼
          two plan files:  plan.brief.md (for you) + plan.detail.md (for agents)
                                 │
   ┌──────────────── PARALLEL WORK (coordinator fans out) ─────┐
   │  TEST track:   test-writer ─► test-skeptic (harden)       │
   │  IMPL track:   impl sub-agent #1 ┐                        │
   │                impl sub-agent #2 ├─ scoped, independent   │
   │                impl sub-agent #N ┘  chunks → report back  │
   └───────────────────────────────────────────────────────────┘
                                 │
                                 ▼
              VALIDATION:  test-validator (adversarial) runs tests
                   │ fail → impl fix, or re-PLAN if the plan is wrong (max 3 rounds)
                   │ still failing after 3 → HALT, ask the user
                   ▼ pass
         SANITIZATION (/sanitize playbook): coordinator sizes the scope → slices
                   │ per slice, in waves:
                   │   sanitizer-norms ─► sanitizer-relevance ─► sanitizer-reducer
                   │   (each fixes in place; every change = a revertable ledger unit)
                   │ sanitizer-skeptic: checks vs baseline + reads every unit
                   │   P1: no behavior / UI / a11y change
                   │ BREAK/FLAW → back to the stage that made it (max 3 rounds)
                   │ still failing after 3 → coordinator reverts those units
                   ▼
            FINAL REVIEW:  no secrets / console.log / TODO / vulns (OSS)
                   ▼
              Summary shown to the user.
```

---

## 2. The agents

| # | Agent | Role | Adversarial | Ported from ai-devkit |
|---|-------|------|:-----------:|-----------------------|
| 0 | **coordinator** | Owns full context; sequences all phases; gives each agent *scoped* context, never the whole thing | — | new |
| 1 | **planner** | Quickly produce the implementation plan (what/where/how) and write the two plan files | — | `planner` |
| 2 | **plan-skeptic** | One quick pass for the flaws that would make the plan fail (BLOCKER/MAJOR first); runs in its own context so it isn't biased | ✅ | new |
| 3 | **plan-reviewer** | Quick check: reconcile planner vs. plan-skeptic → consensus verdict | — | new |
| 4 | **test-writer** | Write the `test-cases.json` test matrix | — | `testCaseWriter` |
| 5 | **test-skeptic** | Harden/de-bias the test cases (reload, edge, regression) | ✅ | new |
| 6 | **implementer** (×N) | Each sub-agent builds ONE independent chunk from scoped context | — | `implementer` |
| 7 | **test-validator** | Run tests adversarially — "scores" on failures found | ✅ | `validator` |
| 8 | **sanitizer-norms** (×slice) | Stage 1: code in the right file, order, naming, imports, tokens, comments vs. `CONVENTIONS.md` | — | `reviewer` |
| 9 | **sanitizer-relevance** (×slice) | Stage 2: every character earns its place — unrequired/dead code, redundant tokens, empty comments, untrue words, vacuous tests | — | `reviewer` |
| 10 | **sanitizer-reducer** (×slice) | Stage 3: fewer, clearer lines and reuse, after a dependency check | — | `reviewer` |
| 11 | **sanitizer-skeptic** | Proves sanitization broke nothing: checks vs. baseline + every unit's before/after (behavior, UI, a11y first) | ✅ | new |
| 12 | **final-reviewer** | Secrets, tokens, `console.log`, TODOs, OSS/vuln audit | ✅ | new |

"Adversarial" / "scores points" is a **prompt-framing device**: the agent is told
its job is to *find problems*, not to approve. There is no literal scoreboard.

---

## 3. The phases in detail

### Phase 0 — Context + Gate 1 (intake)
1. Coordinator orients itself by reading the relevant source directly
   (`Glob`/`Grep`/`Read`) — entry points, touched files, and their importers. Read-only.
2. **Gate 1** — before any subagent runs, it restates its understanding and asks you to
   confirm it, resolve any fork the code can't answer, and switch to accept-edits mode.
   `/task` never starts silently.
3. It then writes `planning/context.md`, a facts-only pack every agent starts from.

### Phase 1 — Planning (quick, ≤2 rounds)
1. **planner** writes two artifacts:
   - `plan.detail.md` — full implementation detail; the **coordinator and downstream
     agents work off this one**.
   - `plan.brief.md` — bullets, human-facing; **linked for you** once the plan passes
     review.
2. **plan-skeptic** reads the plan in its own context (**not** the planner's reasoning)
   and returns a short flaw list, BLOCKER/MAJOR first → **plan-reviewer** quick-checks
   it → verdict. Only a VALID BLOCKER/MAJOR forces `REVISE`; MINOR/PARTIAL flaws become
   implementer notes.
3. On `REVISE`, the same planner revises once (resumed with its context) and the same
   reviewer re-checks just those changes — no second skeptic pass. Still `REVISE` →
   the disagreement goes to you at Gate 2.
4. **Gate 2 — approval + access.** One consolidated question: approve the plan and its
   **Access manifest** (every command, write, network call, credential, git write or
   launch any phase needs), optionally pre-granted as allow rules; a SIMPLE plan can take
   the fast path here (§8). Phases 2–4 then never ask; an unapproved access is skipped
   and reported `BLOCKED`. See `.claude/rules/00-upfront-access.md` (top priority).

### Phase 2 — Parallel work
Coordinator starts two tracks at once:
- **Test track:** test-writer → `test-cases.json` (reviewable). Then **test-skeptic**
  adds the missing cases (reload behavior, edge cases, regressions) and checks for bias.
- **Impl track:** coordinator splits the work into **independent chunks** (e.g.
  target-screen / peers / …) and spawns **N implementer sub-agents**, each given only
  the files and context for its chunk. They implement and report back.

### Phase 3 — Validation (max 3 rounds)
- **test-validator** runs the tests adversarially. On any failure it returns a custom
  report to the coordinator.
- Each failed case is tagged `impl` (the code doesn't match the plan) or `plan` (the plan
  can't satisfy it). `impl` failures go straight back to the implementer for the affected
  chunk; only `plan` failures re-enter **Phase 1** (planner → skeptic → reviewer, inside
  the approved manifest — no new gate).
- **Cap: 3 validation rounds.** If still failing, **HALT** and ask the user:
  *ignore these tests / revert the changes / confirm anyway*. (The only mid-run stop —
  a decision about results, not an access request.)

### Phase 4 — Sanitization + final review
The coordinator runs `.claude/commands/sanitize.md` in `/task` mode. The same playbook is
also `/sanitize` on its own: named files (every line) or, by default, the change set
(changed lines + new files).
- **Size it.** Count files and changed lines, then cut file-disjoint slices by feature
  folder (a component stays with its `const/`/`helpers/`/`types/`). Snapshot every
  writable file.
- **Three stages per slice**, in waves (all slices in parallel, stages in order):
  **sanitizer-norms** → **sanitizer-relevance** → **sanitizer-reducer**. Each fixes in place
  and logs every change as a unit with its exact before/after, dependencies, the references
  it checked, and why it's neutral (`.claude/SANITIZE-LEDGER.md`).
- **sanitizer-skeptic** runs the repo's checks against the baseline, rebuilds the
  sanitize delta from the snapshot, confirms every hunk is in the ledger, and reads every
  unit for an observable difference: P1 behavior, UI, a11y (BREAK); P2 off-convention or
  false claims (FLAW).
- **Loop ≤ 3 rounds.** Failing units go back to the stage that made them, with the report.
  After round 3, the coordinator reverts what still fails (with everything built on it),
  the skeptic confirms the checks, and the run finishes with the rest. No HALT.
- **final-reviewer**: no secrets/tokens, no `console.log`, no `TODO`, OSS/vuln check.
- Coordinator shows the user the final summary, including the `not_fixed` items whose only
  fix would change behavior (their call).

---

## 4. Artifacts — everything under `.ai-devkit/output/task-<id>/`

All pipeline output stays inside `.ai-devkit/output/`, which the installer git-ignores in
the target repo. Not `.claude/`: Claude Code protects that folder and asks before every
write there, in every permission mode.
```
.ai-devkit/output/task-<id>/
  planning/    context.md, plan.brief.md, plan.detail.md
  test-cases/  test-cases.json
  reports/     changes.diff, validation-report.md, final-review.md
  sanitize/    scope.md, snapshot/, units/, check-<n>.md, sanitize.diff, summary.md
```
A standalone `/sanitize` writes the `sanitize/` contents to `.ai-devkit/output/sanitize-<id>/`.

| File | For | Contents |
|------|-----|----------|
| `planning/context.md` | agents | facts-only context pack: touched files, importers, excerpts, check commands |
| `planning/plan.brief.md` | human | bullet plan, linked for you |
| `planning/plan.detail.md` | agents | full implementation plan (source of truth) |
| `test-cases/test-cases.json` | agents + review | structured test matrix |
| `reports/changes.diff` | agents | the task's diff + new files, saved by the last validation round |
| `reports/validation-report.md` | coordinator | pass/fail per test, per round |
| `reports/final-review.md` | human | security/quality sign-off + summary |
| `sanitize/snapshot/` | coordinator, skeptic | every writable file before sanitization; the revert source |
| `sanitize/units/*.json` | agents | the ledger: every sanitization change, revertable |
| `sanitize/check-<n>.md` | coordinator | the skeptic's per-round verdicts + check output |
| `sanitize/summary.md` | human | kept / reverted / `not_fixed` |

---

## 5. Context & scoping

- The coordinator orients itself by reading the target repo's source directly with
  `Glob`/`Grep`/`Read` — entry points, the files a task touches, and their importers.
  There is no external indexer or graph step; source is the only source of truth. The
  coordinator gathers this once into `planning/context.md`, and agents start from that
  pack instead of each re-exploring the repo.
- **Scoped context is the rule:** sub-agents receive only the files they need, never
  the whole repo. This keeps them unbiased, cheap, and focused.

---

## 6. Coding standards

`.claude/CONVENTIONS.md` is the enforceable standard the **sanitizer stages**
apply. It is derived from how `nextgen-opportunity-catalyst-ui` is actually
written. Highlights (see the file for the full, evidence-backed rules):

- Per-feature split: `const/`, `helpers/`, `types/`, `components/`, `tests/`.
- `.tsx`/`.ts` ordering: imports → `useState` → other hooks → small non-exported
  helpers (≤30–50 lines) → render/return.
- Constants (timeouts, magic numbers, keys) live in the constants file; big/non-main
  functions in the helpers file; types in the types file.
- **No file over ~500 lines.**

---

## 7. How it maps onto Claude Code

| Concept | Claude Code mechanism |
|---------|-----------------------|
| `/task` | slash command → `.claude/commands/task.md` |
| `/sanitize` | slash command → `.claude/commands/sanitize.md` (also `/task`'s Phase 4) |
| coordinator | the main Claude Code session, following `task.md` / `sanitize.md`. Subagents can't spawn subagents, so every fan-out starts here |
| each agent | a subagent → `.claude/agents/<name>.md`, invoked via the Task tool in an isolated context |
| "independent / unbiased" | subagent context isolation — each gets only scoped input |
| agent skills / how-they-work | `.claude/skills/` (none shipped currently) |
| context / orientation | read source directly via `Glob`/`Grep`/`Read` |
| coding standard | `CONVENTIONS.md`, read by implementers and the sanitizer stages |

---

## 8. Cost & limits (read this)

A single `/task` can fan out to **dozens of agent invocations** (planning triad loop
+ test track + N implementers + up to 3 validation rounds + 3 sanitizer stages per slice
+ up to 4 sanitizer-skeptic runs).
On a Claude Pro/Max subscription these draw from one **shared usage window** — a
heavy task can exhaust it. Mitigations built into the design: hard round caps, one
shared context pack, an `effort` level in each agent's frontmatter (so subagents don't
inherit a session-wide `xhigh`), `impl` failures fixed without re-planning, each check
run once per validation round, and a **fast path** for SIMPLE tasks (after planning and
Gate 2: one implementer → validator → final-reviewer, with the user's OK).

---

## 9. Build status (phased)

- [x] **Step 0** — repo scaffold, ported agent brains, `CONVENTIONS.md`.
- [x] **Installer** — `ai-devkit-v2 init` / `update` (`bin/ai-devkit-v2.js`).
- [ ] **Step 1** — `/task` → coordinator + planning triad → two plan files. *(vertical slice)*
- [ ] **Step 2** — test-writer + test-skeptic.
- [ ] **Step 3** — implementer fan-out + test-validator + 3× retry.
- [ ] **Step 4** — sanitizer stages + sanitizer-skeptic + final-reviewer.

Steps 1–4 are written (playbooks + agents) but not yet run end to end; a step is checked
once a live run has exercised it.

- [ ] **`/security-scan`** — standalone scan → dashboard → will-do fixes → live test → push →
  remarks. Tools tested. A whole run (screenshots, rule mirrors, will-do fixes, two validation
  rounds, a three-company live test, commits and a push) ran end to end on a real repo on
  2026-12-17, coordinated by hand; this flow writes that run down. The remarks run is written
  but has not yet run end to end.

---

## 10. `/security-scan` (standalone)

A separate command with its own coordinator and thirteen `sec-*` agents: a threat modeler, six
scanners (dependencies, secrets, code, AI assistant, infra/CI, web delivery; sec-code also runs
as a rule mirror of the user's dashboard tool), a blind verifier, a writer for the dashboard,
three fix agents (planner, fixer, validator) and a live tester. It calls no other command. It follows the
**(all)** invariants of `rules/pipeline.md` — no self-blessing (scanners ≠ verifier, fixer ≠
fix-validator ≠ live tester), scoped context, explicit verdict lines, output under
`.ai-devkit/output/` — and Rule 0 with one gate per run. Findings, severity, verification and exclusions are defined in
`.claude/SECURITY-FINDINGS.md`; design, standards and sources in
[SECURITY-SCAN.md](SECURITY-SCAN.md).
