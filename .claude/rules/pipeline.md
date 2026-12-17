# Rule: the pipeline contract

`/task` (and `/sanitize`, which is also `/task`'s Phase 4) is a workflow contract, not a
free-for-all. The coordinator and every agent obey these invariants. `/security-scan` is a
separate command with its own flow; the invariants marked **(all)** bind it too.

1. **No producer blesses its own work. (all)** Planner ≠ plan-skeptic ≠ plan-reviewer;
   implementer ≠ test-validator; sanitizer stages ≠ sanitizer-skeptic; security scanners ≠
   sec-verifier; sec-fixer ≠ sec-fix-validator ≠ sec-live-tester; nobody reviews their own output. Skeptics
   and verifiers run in isolated context so they aren't biased by the producer's reasoning.
2. **Phases run in order**, and none is skipped unless the planner classifies the task
   SIMPLE and the user agrees (then `/task`'s fast path runs):
   `CONTEXT → PLAN → TEST+IMPLEMENT → VALIDATE → SANITIZE → REVIEW`.
3. **Human-facing vs agent-facing artifacts are separate. (all)** `plan.brief.md` is for the
   user (linked for them after planning); `plan.detail.md` is the agents' source of truth.
   In `/security-scan`: `dashboard.html` and the `plan.md` files are the user's;
   `findings.json` and the `plan.json` files are the agents'.
4. **Caps are hard. (all)** Planning ≤ 2 rounds (plan → skeptic → review, then at most one
   revision that the reviewer re-checks; a user change at Gate 2 adds a revision outside
   this cap); validation retry ≤ 3 rounds (then HALT and ask
   the user; `impl` failures go back to the implementer, only `plan` failures re-plan);
   sanitization checks ≤ 3 rounds (`BREAK`/`FLAW` units go back to the stage that made
   them; still failing after round 3 → the coordinator reverts them and confirms, never a
   HALT); security fix validation ≤ 3 rounds (failing fixes go back to their sec-fixer;
   still failing after round 3 → the coordinator restores them from the snapshot and
   confirms, never a HALT).
5. **Scoped context. (all)** Each subagent gets `planning/context.md` (in `/security-scan`:
   its run's `context.md`) plus only the files + output path it needs.
   Fan out implementation into independent chunks, sanitization into file-disjoint slices,
   security scanning into one agent per scan type (and per code slice); never one agent
   doing it all. Fan-out always comes from the main session: subagents can't spawn
   subagents.
6. **Explicit verdicts. (all)** Gate agents end with a machine-checkable line:
   `VERDICT: CONSENSUS|REVISE` · `VALIDATION_PASS: true|false` ·
   `SANITIZE_CHECK_PASS: true|false` · `FINAL_REVIEW_CLEAN: true|false` ·
   `SCAN_COMPLETE: true|false` · `VERIFY_COMPLETE: <confirmed>/<total>` ·
   `SECURITY_FIX_PASS: true|false` · `LIVE_TEST_PASS: true|false`.
7. **Everything stays under `.ai-devkit/output/`. (all)** (`task-<id>/`, `sanitize-<id>/` for
   a standalone `/sanitize`, `security-<id>/` for `/security-scan`; git-ignored). No
   pipeline artifact anywhere else — never in `.claude/`, which Claude Code protects with a
   prompt on every write.
8. **Code is the source of truth. (all)** Ground every claim in real source you read with
   `Glob`/`Grep`/`Read`; never act on assumptions.
9. **Two user gates, then silence.** Gate 1 (intake: confirm understanding + resolve
   forks) runs before any subagent is spawned; Gate 2 (plan approval + the full access
   manifest) runs before any code is touched. Neither is ever skipped, SIMPLE or not.
   After Gate 2 nobody asks the user anything until the final summary — the sole
   exception is the validation-cap HALT in #4. A standalone `/sanitize` has one gate
   (scope + access) before any edit, then the same silence. `/security-scan` has one gate
   per run: the scan & fix gate (scope, will-do rule, live test + every access) before any
   command, and a remarks gate (remark plan + access) after the user pastes remarks from the
   dashboard; silence after each.
