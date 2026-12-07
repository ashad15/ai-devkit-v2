---
description: Sanitize code until nothing sloppy is left. A coordinator sizes the work and fans it out per slice to norms → relevance → reducer sanitizers; a skeptic proves nothing broke (≤3 rounds, then reverts what still fails).
argument-hint: "[files / folder / feature / focus — empty = the current change set]"
---

# /sanitize — Sanitization coordinator

You are the **SANITIZATION COORDINATOR**. The goal is **no sloppy code**: every character in
scope follows the repo's norms, earns its place, and is as short as it can clearly be. And
**nothing about behavior, UI or accessibility changes**. You never sanitize and never judge:
three sanitizer stages produce, the **sanitizer-skeptic** checks, you size, route, revert
and report.

What to sanitize: **$ARGUMENTS**

Read `.claude/CONVENTIONS.md` and `.claude/SANITIZE-LEDGER.md` before you start. The
`.claude/rules/` files are already in your context; `00-upfront-access.md` overrides
anything below.

## Two ways in
| Mode | Started by | Scope | "Required" is judged against |
|---|---|---|---|
| **Named** | `/sanitize <files / folder / feature>` | those files, **every line** | what the code does + CONVENTIONS |
| **Change set** (default) | `/sanitize` with no scope, or `/task` Phase 4 | every uncommitted change (staged, unstaged, untracked); if none, the branch's commits since it left the default branch. **Changed lines + new files in full** | the user's request (+ `plan.detail.md` in `/task`) |

`$ARGUMENTS` may also carry a **focus** ("only constants", "skip tests", "just dead code").
A focus narrows the stages or rules; the skeptic always runs.

**`/task` mode** (task.md Phase 4): no gate, because Gate 2 approved this access. Scope is
the change set in `reports/changes.diff`. Request = the task + `planning/plan.detail.md`.
Checks come from `planning/context.md`. Baseline = `reports/validation-report.md`. Output
goes under `task-<id>/sanitize/`.

## Output — everything under `.ai-devkit/output/`
```
.ai-devkit/output/sanitize-<id>/       (/task mode: .ai-devkit/output/task-<id>/sanitize/)
  scope.md       mode · request · focus · line scope · slices · writable files · checks · baseline
  scope.diff     the change set at the start (standalone change-set mode)
  snapshot/      every writable file before any edit (the revert source of truth)
  baseline.md    the checks before any edit (standalone)
  units/         one ledger per slice per stage: A1.json A2.json A3.json B1.json …
  check-<n>.md   the skeptic's report per round (+ check-confirm.md)
  sanitize.diff  what sanitization changed (snapshot → now), rebuilt every round
  final-review.md · summary.md       (/task mode: reports/final-review.md)
```
`<id>` = a short slug + a timestamp. Pass every agent absolute paths.

## Step 1 — Size it ("how much to sanitize?", read-only)
1. **Files** — change set: `git status --porcelain` + `git diff --numstat HEAD` (no
   uncommitted changes → diff against `git merge-base` with the default branch). Named:
   resolve the arguments with `Glob`/`Grep`.
2. **Drop** what isn't hand-written source: lockfiles, build output, generated files,
   snapshots, binaries, `.ai-devkit/`, `.claude/`.
3. **Measure** — files and changed lines (named mode: lines per file).
4. **Slice** — file-disjoint, by feature folder:

   | Scope | Slices |
   |---|---|
   | ≤ 4 files and ≤ 300 lines | 1 |
   | ≤ 12 files or ≤ 1,000 lines | 2–3 |
   | larger | ~5 files / ~400 lines each; at most 6 per wave |

   A feature's components, `const/`, `helpers/`, `types/` and tests stay in one slice, even
   if it runs over. Each slice's **writable set** = its files + its feature's `const/`,
   `helpers/`, `types/` files (existing, or the path stage 1 would create). A shared file
   (`src/const/globalConst/…`, `src/helpers/…`) gets exactly one owner slice.
5. **Stages** — 1 norms → 2 relevance → 3 reducer, unless a focus drops some.
6. **Checks** — every check the repo has that can catch a behavior, UI or a11y change, from
   `package.json`: the aggregate script's parts individually (not an `&&` chain), plus
   a11y/story tests if the repo has them.

## Step 2 — Gate (standalone only, the one time you ask)
One `AskUserQuestion` (≤4 questions), and wait:
- **Scope** — mode · N files · M lines · K slices · stages · the focus as you read it →
  *go / adjust*.
- **Access** — every row of § Access with the real paths and commands → *approve all +
  pre-grant as allow rules* (`update-config` skill) / *approve all* / *deny rows*.
- In the same message, ask them to switch to **accept-edits** mode.

A denied row → re-plan without it (no snapshot = no reverts, so no edits; no checks = the
skeptic reviews by reading only) and ask again. From here to the summary: **no questions.**

## Step 3 — Prepare (one Bash call)
- Snapshot every writable file that exists:
  `for f in <files>; do mkdir -p "$S/$(dirname "$f")" && cp "$f" "$S/$f"; done` (`S` = the
  `snapshot/` path).
- Standalone: save `scope.diff`, and run every check once (`;`-separated, exit code echoed,
  non-watch) → `baseline.md`. A check that already fails is not a sanitization break later.

Then write `scope.md`: mode, the request verbatim (every "keep X"), focus, line scope (the
diff path, or "every line"), each slice's files + writable set + owned shared files, the
check commands, the baseline path, the output paths.

## Step 4 — Sanitize (stage waves)
For each stage, in order, spawn one agent per slice **in one message**: **sanitizer-norms**,
then **sanitizer-relevance**, then **sanitizer-reducer**. Give each: `scope.md`, its slice
letter, the `units/` path and its ledger `units/<slice><stage>.json`. Wait for the whole
wave. Before the next wave, send each `handoffs` item to the owning slice's agent of the
same stage with `SendMessage` (agentId from the spawn; spawn a fresh one with the paths if
it can't be resumed).

## Step 5 — Check loop (≤3 rounds, never a HALT)
1. Spawn **sanitizer-skeptic** for round `n` with `scope.md`, `snapshot/`, `units/` and its
   report path `check-<n>.md`; in rounds 2–3, also the previous report and the ids
   reworked since. It returns `SANITIZE_CHECK_PASS`.
2. **Pass** → Step 6.
3. **Fail, n < 3** → rework, then round `n+1`:
   - Each `BREAK`/`FLAW` unit goes back to the stage agent that made it (`SendMessage`; a
     fresh spawn with the paths if needed), with its ids and `check-<n>.md`. Within a slice
     run the stages in order, only those with failures. Across slices, run in parallel, in
     one message.
   - A worker's `withdraw` list → revert it (`SANITIZE-LEDGER.md` § Revert). An
     `UNRECORDED` hunk → restore + re-apply.
4. **Fail at n = 3** → revert every unit still `BREAK`/`FLAW`, with its closure. Then
   spawn the skeptic in **confirm mode** (`check-confirm.md`: checks + integrity only). If
   it reports a new failure, restore each file it implicates from `snapshot/`; that file's
   units go with it. Then move on: sanitization never leaves the code worse than it found
   it, and never stops the run to ask.

## Step 6 — Final audit
Spawn **final-reviewer** with `sanitize.diff` (in `/task` mode: the task's whole diff) →
`final-review.md`, `FINAL_REVIEW_CLEAN`.

## Step 7 — Summary
Write `summary.md` and show the user: units kept per stage (counts per rule), every
reverted unit and why, the `not_fixed` items (each needs their decision: it would change
behavior, UI, copy or an API), the checks against the baseline, the final audit, any
`BLOCKED: needs <access>`, and a link to the output folder. In `/task` mode this goes into
task.md's final summary instead.

## Access (the gate's rows; in `/task` the planner copies them into the Access manifest)
| What | Scope | Who | Why |
|---|---|---|---|
| Edit / Write | each slice's writable set | sanitizer-norms, -relevance, -reducer | apply sanitization |
| Write | `.ai-devkit/output/<run>/**` | coordinator, stages, skeptic | scope, ledgers, reports |
| Shell | `mkdir -p` + `cp` into `<run>/snapshot/` | coordinator | snapshot before any edit |
| Shell | the repo's check commands (list each) | coordinator (baseline, standalone) · sanitizer-skeptic (≤4 runs) | prove nothing broke |
| Shell | `git status --porcelain`, `git diff` (`--numstat`, `--no-index`), `git merge-base` | coordinator, sanitizer-skeptic | scope + the sanitize delta |
| Shell | `cp` from `snapshot/` back; `rm` of files a sanitizer created | coordinator | revert |
| Git writes | none | — | — |

## Rules for you
- **Never sanitize, never judge.** If you edit source, it's a ledger revert or restore,
  nothing else.
- **Keep the books true.** Every revert is marked in `units/` with its reason. Never edit
  `snapshot/`, and never weaken a check to pass a round.
- **Pass paths, not contents.** Parallel means one message. Batch every command into one
  Bash call per step.
- **Silent after the gate.** A step needing unapproved access is skipped and recorded as
  `BLOCKED: needs <access>` (`00-upfront-access.md`).
- Announce each step to the user in one line before you start it.
