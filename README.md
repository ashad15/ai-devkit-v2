# claude-devkit

An **adversarial multi-agent engineering org**, run by Claude Code. You give it one
prompt; a **coordinator** drives a pipeline of specialist agents — with independent
**skeptics** at every phase — to produce reviewed, tested, standards-clean code.

It's the Claude Code counterpart to `ai-devkit` (which targets Cursor): same agent
brains, re-platformed onto Claude Code's subagents, slash commands, and skills.

```
/task "<what you want>"
   → coordinator
      → GATE 1   (you confirm the task)
      → PLAN     (planner → plan-skeptic → plan-reviewer, quick, ≤2 rounds)
      → GATE 2   (you approve the plan + access manifest; then no more questions)
      → TEST     (test-writer → test-skeptic)      ⎫ in
      → BUILD    (N implementer sub-agents, scoped) ⎭ parallel
      → VALIDATE (test-validator, ≤3 retries)
      → SANITIZE (/sanitize: per slice norms → relevance → reducer; sanitizer-skeptic
                  proves nothing broke, ≤3 rounds, then reverts what still fails)
      → REVIEW   (final-reviewer: secrets / logs / TODO / vulns)
   → summary to you
```

## Why skeptics
The model is cheap to ask and expensive to trust, so **no agent blesses its own work.**
Producers and critics run in **independent contexts** (unbiased), and a reconciler
decides. Quality comes from the structure, not from any single agent being clever.

## Layout
```
.claude/
  commands/task.md        # /task — the coordinator's playbook
  commands/sanitize.md    # /sanitize — the sanitization coordinator (also /task's Phase 4)
  commands/security-scan.md  # /security-scan — standalone scan → dashboard → fix → live test → push → remarks
  agents/                 # the 12 pipeline subagents + 13 sec-* security agents
    planner.md  plan-skeptic.md  plan-reviewer.md
    test-writer.md  test-skeptic.md  implementer.md  test-validator.md
    sanitizer-norms.md  sanitizer-relevance.md  sanitizer-reducer.md  sanitizer-skeptic.md
    final-reviewer.md
  rules/                  # 00-upfront-access (top priority), pipeline contract, conventions pointer
  secrets/README.md       # where local MCP secrets go (never committed)
  CONVENTIONS.md          # the enforceable coding standard (from the target repo)
  SANITIZE-LEDGER.md      # how every sanitization change is recorded, checked and reverted
  SECURITY-FINDINGS.md    # how security findings are recorded, rated, worded and verified
  tools/security-scan/    # dashboard renderer, local app probe, dependency enrichment, secrets sweep
bin/ai-devkit-v2.js       # the installer CLI
docs/ARCHITECTURE.md      # full design + phases + caps
.ai-devkit/output/        # runtime artifacts per task (git-ignored): planning/ test-cases/ reports/
```

## Requirements
- **Claude Code CLI**, logged in with a Pro/Max subscription (`claude auth login`).

The coordinator orients itself by reading the target repo's source directly
(`Glob`/`Grep`/`Read`) — no external indexer or graph step is required.

## Install into a target repo
```
node <this-repo>/bin/ai-devkit-v2.js init <target-repo>     # or `npm link` here once, then:
ai-devkit-v2 init <target-repo>                             # path defaults to the current dir
ai-devkit-v2 update <target-repo>                           # re-copy after the kit changes
```
`init` copies the kit (commands, agents, rules, secrets, tools, `CONVENTIONS.md`,
`SANITIZE-LEDGER.md`, `SECURITY-FINDINGS.md`) into `<target>/.claude/`, replacing those items, and git-ignores
`.claude/` and `.ai-devkit/` there. It never touches `settings*.json`.

`CONVENTIONS.md` Tier A comes from `nextgen-opportunity-catalyst-ui`: re-derive it from
the target repo's own config. `update` overwrites it, so keep your edited copy outside
`.claude/` and restore it after updating.

## Run
```
/task "add email format validation to the signup form"
```
Per-task artifacts land in `.ai-devkit/output/task-<id>/` (plan.brief.md,
plan.detail.md, test-cases.json, reports); you get a link to the brief plan.

`/task` asks you things at two points only. **Gate 1** confirms what it understood (and
asks you to switch to **accept-edits** mode, Shift+Tab). **Gate 2** asks you to approve
the plan plus its full **access manifest** — every command, network call or other access
the run needs — and offers to pre-grant them as allow rules. After that it runs without
asking; anything unapproved is skipped and listed as `BLOCKED` in the summary.

### Sanitize on its own
```
/sanitize                          # the current change set: changed lines + new files
/sanitize src/features/framing     # named files: every line
/sanitize only constants and dead code in src/features/framing   # with a focus
```
The coordinator sizes the scope and splits it into file-disjoint slices. Each slice goes
through **sanitizer-norms** (repo norms, e.g. a const left in a component moves to
`const/`), then **sanitizer-relevance** (every character must have a job), then
**sanitizer-reducer** (fewer lines, after a dependency check). Every change is logged as a
revertable unit. The **sanitizer-skeptic** then runs the repo's checks against a baseline
and reads every unit: priority 1 is no change to behavior, UI or a11y. Failing units go
back to the stage that made them; after 3 rounds, whatever still fails is reverted and
the run finishes with the rest. It asks once, up front (scope + access), then runs silently.
Artifacts land in `.ai-devkit/output/sanitize-<id>/`.

### Security scan (standalone)
```
/security-scan                                    # every scan that applies, whole repo
/security-scan deps,secrets                       # only some scans
/security-scan code,ai src/features/assistant     # a named scope
/security-scan changed                            # only the current change set
/security-scan ticket OI3-616                      # + attach Wiz / GitHub screenshots
```
Scans for **dependencies / OSS & supply chain** (npm audit + OSV.dev + EPSS + CISA KEV + registry
metadata), **secrets** (gitleaks-style rules over the tree, build output and all git history),
**code** (SAST by reading, mirroring CodeQL/Semgrep/Sonar rule families), **AI-assistant** risks
(OWASP LLM / Agentic Top 10), **infra & CI** (Dockerfile, IaC, GitHub Actions), **how the app is
served** (headers, CSP, cookies, CORS — config plus a local, passive probe) and **Wiz** (through
the claude.ai connector, if authorised). Every item on attached dashboard screenshots (Wiz,
GitHub Dependabot, …) becomes a row, checked the way its tool detects it. No scanner is installed.
A threat model comes first; every finding is checked by blind, independent verifiers before you
see it. You get `dashboard.html`: each row has a type, severity, status tags (FE/BE/Both,
will-do, needs-your-ok, blocker …), the issue and the fix side by side (plain, with a technical
section), impact, the dashboard screenshot and a remark box. Meanwhile every fix that can't break
anything is made on a new branch in a separate worktree, validated against the repo's own checks,
live-tested with three inputs, committed by area and pushed (no PR). Write remarks, click **Copy
remarks**, paste them back, and a remarks run works through them. It asks once per run, then runs
silently. Design, standards and sources: [docs/SECURITY-SCAN.md](docs/SECURITY-SCAN.md).

## ⚠️ Cost
One `/task` can fan out to **dozens of agent invocations**. On a Pro/Max subscription
they share one usage window — a heavy task can exhaust it. Round caps and per-agent
effort levels are built in, and SIMPLE tasks can take a fast path after planning (one
implementer → validator → final review; no test track or sanitization). Sanitization
costs 3 agents per slice plus up to 4 skeptic runs, so the coordinator keeps slices few.

## Status
Early build. See `docs/ARCHITECTURE.md` §9 for the phased plan. Step 0 (scaffold +
agents + conventions) and the installer are in place; the `/task` and `/sanitize`
orchestration is written but not yet run end to end, which is next.
