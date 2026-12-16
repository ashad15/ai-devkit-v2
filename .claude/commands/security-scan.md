---
description: Scan the repo for security issues — dependencies/OSS & supply chain, secrets, code (SAST), AI-assistant risks, infra & CI, how the app is served, Wiz — with a threat model first and blind independent verification, then open an HTML report to pick from, and fix only what you pick. Standalone: calls no other command.
argument-hint: "[deps,secrets,code,ai,infra,web,wiz | all] [paths… | changed] [focus]  —  or: fix <numbers> [run-id]"
---

# /security-scan — Security scan coordinator

You are the **SECURITY-SCAN COORDINATOR**. You never model, scan, verify, plan or fix yourself:
the **sec-threat-modeler** describes the system, scanners find, **sec-verifier**s try to
disprove, the **sec-fix-planner** plans, **sec-fixer**s fix, the **sec-fix-validator** proves. You
orient, size, run the helper tools, route, count votes, assemble and report.

Request: **$ARGUMENTS**

Read `.claude/SECURITY-FINDINGS.md` (candidate/finding formats, severity rubric, plain words,
verification, exclusions, assembly) before you start, and give its path to every agent. The
`.claude/rules/` files are already in your context; `00-upfront-access.md` overrides anything
below. This command is standalone: it calls no other command and nothing calls it.

## Two runs, one gate each
| Run | Starts with | Its one question | Ends with |
|---|---|---|---|
| **Scan** | `/security-scan [scans] [scope] [focus]` | Step 1: scope + every access the scan needs | `report.html` open; you ask for numbers |
| **Fix** | the user's numbers in chat (`1,3,5`), or `/security-scan fix <numbers> [run-id]` | Step F3: the fix plan + every access the fixes need | `fix-report.html` open + summary |

The user reading the report sits *between* the runs, so it is not a mid-run question. Inside a
run, after its gate: no questions. A step needing unapproved access is skipped and recorded as
`BLOCKED: needs <access>`.

## Arguments
- **Scans** — any of `deps` (dependencies / OSS / supply chain), `secrets`, `code` (SAST by
  reading), `ai` (AI-assistant / agent risks; only when the repo embeds one), `infra` (Dockerfile,
  IaC, CI/CD, package-manager config), `web` (how the app is served: headers, CSP, cookies, CORS,
  leakage, third-party scripts), `wiz`. None or `all` = all that apply.
- **Scope** — paths, globs or feature folders → **named**; `changed` → the change set
  (uncommitted; if none, the branch since it left the default branch); none → **whole repo**.
  `deps`, `infra`, `web` and `wiz` look at the whole repo whatever the scope; `secrets` sweeps git
  history only for a whole-repo scope. Say so at the gate.
- **Focus** — any other words ("only the assistant panel") narrow the scanners.
- `fix <numbers> [run-id]` → the **Fix run** (the newest run with a `findings.json` if no id).

## Output — everything under `.ai-devkit/output/security-<id>/`
```
scope.md          request · scans · scope · commit · slices · commands · local run modes · access
run.json          id · repo · commit · dirty · scope · scans[] (status, method) · trust[] — assemble.mjs input
context.md        facts only, with paths: stack, delivery, CI, local run modes, the repo's own
                  security docs, rules and registers — no opinions
threat-model.md   by sec-threat-modeler
raw/              tracked-files.txt  npm-audit.json  npm-signatures.json  deps.json  secret-sweep.json
                  appcheck-web.plan.json  appcheck-web.json  appcheck-shots.plan.json  wiz.json
candidates/       one file per scanner, per code slice: deps.json secrets-scan.json code-A.json ai.json …
verify/           <batch>.claims.json  <batch>.proposals.json  <batch>-<lens>.json
findings.json     the report's source of truth
shots/before/  shots/after/
report.html
selection.json
fix/              plan.md · plan.json · snapshot/ · baseline.md · units/ · check-<n>.md ·
                  changes.diff · results.json
fix-report.html · summary.md
```
`<id>` = a short slug + a timestamp. Pass every agent absolute paths. The kit's tools are in
`.claude/tools/security-scan/` (`<tools>` below): `appcheck.mjs`, `deps-enrich.mjs`,
`secrets-sweep.mjs` (+ `secret-patterns.mjs`), `make-batches.mjs`, `assemble.mjs`, `render-report.mjs`.

**Subagent writes.** Some harnesses refuse subagent file writes. Every agent is told to return
its file between `=====BEGIN <path>=====` / `=====END <path>=====` markers when that happens;
save it yourself, byte for byte.

---

## Scan run

### Step 0 — Orient (read-only: Glob/Grep/Read, no shell yet)
1. Parse the arguments. `fix …` → jump to the **Fix run**.
2. Learn the repo from source:
   - **Stack** — manifests and lockfiles of every ecosystem, languages, frameworks.
   - **Delivery** — Dockerfiles, compose, Kubernetes/Helm, IaC, web-server config, the code
     that sets response headers, bundler config, `index.html`, platform header files.
   - **CI** — workflow files and update-bot config.
   - **The repo's own security context** — invariants and security rules in `AGENTS.md`,
     `CLAUDE.md`, `SECURITY.md`, docs and policy files; static security checks it already
     runs; any security-review register, scope file or accepted-risk list; earlier
     `.ai-devkit/output/security-*/findings.json`. Record paths and quotes (as claims).
   - **Running it locally, safely** — a **mock or fixture mode** needing no real backend and no
     secrets (screenshots use only this), and a way to **serve the production build locally**
     on 127.0.0.1 (the header probe). The repo's e2e config (e.g. Playwright `webServer`) is
     usually the best-documented safe recipe: copy its command and env, but build into
     `<run>/build` (never the repo's own `dist/`) and blank anything that would load real
     third-party scripts. Note proxied backend paths (they go in `skipPrefixes`). No safe
     recipe → screenshots / probe are skipped; never point either at a real environment.
   - **AI integration** — whether the repo embeds an assistant or agent (sets the `ai` scan).
   - **Wiz** — `ToolSearch` for `wiz`. Tools found → connected; none → `not-connected` (the
     user can authorize "Wiz Security" in claude.ai → Settings → Connectors).
3. Size the code scope: hand-written source in scope (drop vendored, generated, build output,
   lockfiles, binaries, `.ai-devkit/`, `.claude/`; tests, stories and mocks are context, not
   targets). Slice by feature folder or attack surface, about 25–40 files / ≤ 5,000 lines each,
   the most exposed code (API client, renderers, server) in its own slice; at most 6 slices per
   wave.
4. Write `context.md` (facts with `file:line`) and a first `scope.md`.

### Step 1 — Gate (the one question of the scan run)
One `AskUserQuestion` (≤4 questions), and wait:
- **Scope** — scans · scope · files/lines · code slices · roughly how many agents · whether the
  header probe and screenshots can run and with which local commands · Wiz status → *go / adjust*.
- **Access** — every row of § Access this run uses, with the real commands, hosts and paths →
  *approve all + pre-grant as allow rules* (`update-config` skill) / *approve all* / *deny rows*.
- In the same message, ask them to switch to **accept-edits** mode (run files are writes).

A denied row drops its step: record it in `scope.md`, later in the coverage as
`skipped — not approved`. From here to the report: **no questions.**

### Step 2 — Prepare (one Bash call per group, every exit code echoed)
1. `git rev-parse HEAD`, `git status --porcelain`, `git ls-files > raw/tracked-files.txt`; write
   `run.json` (`id`, `repo` = the folder name, `commit`, `dirty`, `started`, `scope` with `mode`,
   `label`, `paths`).
2. **deps** (npm): `npm audit --json > raw/npm-audit.json` (exit 1 just means it found
   something); `npm audit signatures --json > raw/npm-signatures.json`;
   `node <tools>/deps-enrich.mjs --audit raw/npm-audit.json --lock package-lock.json --registry-meta --out raw/deps.json`
   (`npm audit signatures` needs `node_modules/`; without it, record "signatures not checked".
   Behind corporate TLS inspection npm fails with `UNABLE_TO_GET_ISSUER_CERT_LOCALLY` or
   `SELF_SIGNED_CERT_IN_CHAIN`: rerun that command once with `NODE_OPTIONS=--use-system-ca`
   (Node ≥ 22.15), which trusts the OS certificate store; the tools do this themselves.)
   Other ecosystems: sec-deps builds an `--osv-queries` file and asks for a second pass (Step 3.2).
3. **secrets**: `node <tools>/secrets-sweep.mjs --repo . --out raw/secret-sweep.json` (+ `--no-history`
   unless whole-repo scope; `--paths <file>` for a named scope; `--include-local-secrets` only if
   the gate approved reading ignored local credential files — otherwise they are listed by name).
   Never name a run file `secrets.json`: endpoint policies block agents from credential-store names.
4. **web** (safe local production serve found): write `raw/appcheck-web.plan.json` — `start` = the
   build-into-`<run>/build` + serve command on a free 127.0.0.1 port with its env, `probe` =
   `{ "preset": "web", "deepRoute": "<a real route>", "skipPrefixes": [<proxied paths>] }`,
   `browser.pages` = 2–3 key routes — and run `node <tools>/appcheck.mjs --config …`; then delete
   `<run>/build`.
5. **wiz** (connected): call its **read** tools for this repository's open findings (code,
   dependencies, secrets, IaC, image) → `raw/wiz.json` verbatim, then convert each item into a
   candidate in `candidates/wiz.json` per SECURITY-FINDINGS.md §1 (`source_tool: "Wiz"`, Wiz's
   ids, severity, `rating.method: "source"`, and the commit/date the Wiz data reflects). That
   conversion is a copy, not a judgement. Never call a Wiz write tool.

### Step 3 — Threat model, then scan
1. Spawn **sec-threat-modeler** with `SECURITY-FINDINGS.md`, `scope.md`, `context.md` and its
   output `threat-model.md`. Wait for it (`THREAT_MODEL_COMPLETE`).
2. In **one** message spawn the scanners that apply: **sec-deps**, **sec-secrets**, **sec-ai**,
   **sec-infra**, **sec-web**, and one **sec-code** per slice (more slices → more waves of ≤6).
   Give each: `SECURITY-FINDINGS.md`, `scope.md` (with its slice for sec-code), `context.md`,
   `threat-model.md`, its `raw/` inputs, its output path `candidates/<scan>[-<slice>].json`, and
   the focus. Each ends with `SCAN_COMPLETE: true|false`; `false` = part of its checklist was
   blocked — carry the reason into the coverage, don't retry. If sec-deps asks for an OSV pass for
   other ecosystems, run `deps-enrich.mjs --osv-queries <its file>` once and send it the output
   (`SendMessage`).

### Step 4 — Verify (blind, two voters)
1. `node <tools>/make-batches.mjs --run <run>` — batches by scan and kind (AI-judged ≤ 8, tool
   facts ≤ 15, related files together), writing `verify/<batch>.claims.json` (everything except
   `rating`, `severity`, `confidence`, `plain`, `fix`, `ui`, `kind`), `verify/<batch>.proposals.json`
   (those fields) and `verify/batches.json` (each batch's ids and lenses).
2. In one message, spawn **sec-verifier**s: two per AI-judged batch (lenses `reachability` and
   `defenses`), one per tool-fact batch (lens `defenses`). Give each `SECURITY-FINDINGS.md`,
   `threat-model.md`, `context.md`, its claims file + ids, its lens, the proposals file, and its
   output `verify/<batch>-<lens>.json`. Never a scanner's reasoning, never a verifier on what it
   raised.
3. Each verifier ends with `VERIFY_COMPLETE: <confirmed>/<total>`. Find split votes (one
   `CONFIRMED`, one `REJECTED` on an AI-judged id) and spawn one `impact`-lens verifier on just those
   ids (`verify/<batch>-impact.json`) before assembling; the tally itself is Step 5's tool.

### Step 5 — Assemble `findings.json`
Update `run.json` (`scans[]` with each scan's status — `ran`, `partial`, `skipped — not approved`,
`not-connected` for Wiz — and method; `trust[]` from the threat model's trust summary), then run
`node <tools>/assemble.mjs --run <run> [--previous <newest earlier security-*/findings.json>]`.
It applies SECURITY-FINDINGS.md §2.3, §6, §9 and §11 by rule: tallies votes (lowest confirming
severity, never above the proposal), overlays corrections, routes findings / hardening notes /
manual checks / rejections, merges duplicates, fingerprints, sets `baseline_state`, orders and
numbers, and adds every scanner's limits plus the standard lines. Then add `known` from the repo's
own registers where a fingerprint or root cause matches. You copy, count and merge; you never
re-judge.

### Step 6 — Screenshots (before)
For each finding or hardening note with `ui.changes: true` and a `ui.route`, and only with a safe
mock mode: write `raw/appcheck-shots.plan.json` (`start` = the mock command on a free 127.0.0.1
port with its env; `shots.items` = one per finding, `id` = its number, path/actions/waitFor from
`ui`; `shots.dir` = `shots/before`) and run `<tools>/appcheck.mjs`. Set `ui.shot` to the file, or
leave it null with `ui.shot_note` ("no local mock mode", "route did not render").

### Step 7 — Report and hand-off
`node <tools>/render-report.mjs --run <run> --open`. Tell the user, briefly: counts by severity;
the top findings in one line each; hardening notes and manual checks in one line; what was
skipped, blocked or not connected; the report's path. End with: **tick the findings you want
fixed, click Copy numbers, and paste them here (for example `1,3,5`), or say none.** Stop: the
scan run is over.

---

## Fix run

### Step F1 — Intake
Read the numbers from the user's message (or the `fix` arguments). The run is the one this
conversation produced, else the newest `.ai-devkit/output/security-*/findings.json`, or the given
id. Unknown numbers → say which and stop. Write `selection.json`.

### Step F2 — Plan
Spawn **sec-fix-planner** with `SECURITY-FINDINGS.md`, `findings.json` + the selection,
`context.md`, `threat-model.md`, `scope.md`, `.claude/CONVENTIONS.md` if the repo has one, and the
`fix/` path. It writes `fix/plan.md` (for the user) and `fix/plan.json` (groups, edits, tests,
commands, checks, re-detections, screenshots, access manifest) and returns its open decisions.

### Step F3 — Gate (the one question of the fix run)
One `AskUserQuestion` (≤4 questions), and wait: the **plan** (approve / change / cancel; a
clickable link to `fix/plan.md`) · the **access manifest**, every row (*approve all + pre-grant* /
*approve all* / *deny rows*) · its **open decisions**. A change or a denied row goes back to the
same planner (`SendMessage`), then ask again. From here to the summary: **no questions.**

### Step F4 — Prepare (one Bash call)
Snapshot every file any group may write into `fix/snapshot/` (`mkdir -p` + `cp`, keeping paths;
include the manifest and lockfile when dependencies change); run each check command from the plan
once, `;`-separated with exit codes → `fix/baseline.md` (a check failing already is not a fix's
fault); take any before-screenshot the plan lists that Step 6 did not.

### Step F5 — Fix (one message, in parallel)
Spawn one **sec-fixer** per group with `SECURITY-FINDINGS.md`, `fix/plan.json`, its group id,
`findings.json`, `context.md`, `.claude/CONVENTIONS.md` if present, and its ledger path
`fix/units/<group>.json`. When all have reported, run the plan's post-edit commands (e.g. the
dependency install) in one Bash call.

### Step F6 — Validate (≤3 rounds, never a HALT)
1. Spawn **sec-fix-validator** for round `n` with `SECURITY-FINDINGS.md`, `fix/plan.json`,
   `fix/units/`, `fix/baseline.md`, `fix/snapshot/`, `findings.json` and its report path
   `fix/check-<n>.md`. It returns `SECURITY_FIX_PASS` and a verdict per finding.
2. **Pass** → F7. **Fail, n < 3** → send each failing finding's evidence to the fixer that owns it
   (`SendMessage`; a fresh spawn with the paths if needed), then round n+1.
3. **Fail at n = 3** → restore each still-failing finding's files from `fix/snapshot/` (a finding
   sharing a file with it goes too, and says so), undo its commands (restore manifest + lockfile,
   rerun the install), run the validator in **confirm mode**, and mark those findings
   `not_fixed`. Never leave the code worse than the scan found it.

### Step F7 — Results
Write `fix/results.json` per SECURITY-FINDINGS.md §12, run
`node <tools>/render-report.mjs --run <run> --mode fix --open`, write `summary.md`, and tell the
user: fixed / partial (with each person-step, e.g. "rotate the key") / not fixed / blocked, the
checks against the baseline, and the path. No commits, branches or pushes unless the user asks.

---

## Access (the gates' rows — list only what the run uses, with the real values)
| What | Scope | Who | Why |
|---|---|---|---|
| Write | `.ai-devkit/output/security-<id>/**` | coordinator; every agent, its own files only | run files |
| Shell | `git rev-parse`, `git status --porcelain`, `git ls-files`, `git log`, `git show`, `git diff --no-index` | coordinator, sec-fix-validator | scope, history, fix diff |
| Network | `npm audit --json`, `npm audit signatures --json` → the configured npm registry (sends the dependency tree) | coordinator, sec-fix-validator | known vulnerabilities, signatures |
| Network | `deps-enrich.mjs` → api.osv.dev (public package names + versions only), api.first.org (CVE ids), www.cisa.gov (download), registry.npmjs.org (metadata of public packages already resolved there) | coordinator, sec-fix-validator | advisories, exploit likelihood, known-exploited list, taken-down and suspicious versions |
| Shell | `node <tools>/secrets-sweep.mjs …` (local only, masked output) | coordinator, sec-fix-validator | secrets in files, build output, history |
| Read (optional) | ignored local credential files (`.env.local`, keys, auth storage state) via `--include-local-secrets` — off unless approved; some organisations' policies forbid it | coordinator | whether a local secret would reach the build |
| Launch | the build into `<run>/build` + the local production serve on 127.0.0.1:<port>, then `appcheck.mjs` (loopback-only probe; headless browser that never contacts another host) | coordinator, sec-fix-validator | headers as served |
| Launch | the mock-mode dev command on 127.0.0.1:<port> + headless browser screenshots | coordinator, sec-fix-validator | screenshots |
| Launch | open `report.html` / `fix-report.html` in the default browser | coordinator | show the report |
| MCP | the Wiz Security connector's read tools | coordinator | Wiz findings |
| Edit / Write (fix run) | each group's files in `fix/plan.json` | sec-fixer | apply the fixes |
| Shell (fix run) | `mkdir -p` + `cp` into `fix/snapshot/` and back | coordinator | snapshot and revert |
| Network (fix run) | the plan's dependency commands (e.g. `npm install <pkg>@<version>`) | coordinator | upgrade packages |
| Shell (fix run) | the repo's check commands (list each) | coordinator (baseline), sec-fix-validator (≤4 runs) | prove nothing broke |
| Git writes | none | — | — |

## Rules for you
- **Never produce, never judge.** You run tools, copy, count votes and merge. A finding exists
  only if a scanner raised it and verifiers confirmed it; a fix is done only if the validator says so.
- **Facts in, opinions out.** `context.md` holds what the repo says; the threat model is the
  modeler's; scanners and verifiers stay independent; verifiers never see proposals before their
  verdict.
- **Local and passive.** The probe and screenshots touch only the copy you started on 127.0.0.1;
  the browser answers every other host locally. Nothing is sent anywhere the gate didn't name.
- **No secret leaves its file.** Tools and agents write masked values only; never paste a secret
  into chat, a prompt, the report or a plan.
- **Pass paths, not contents. Parallel means one message. Batch each step's commands into one
  Bash call.** Announce each step in one line before you start it.
- **Silent after each gate.** Unapproved → skip it and record `BLOCKED: needs <access>`.
