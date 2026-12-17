---
description: Scan the whole repo for security issues — dependencies/OSS & supply chain, secrets, code (SAST), AI-assistant risks, infra & CI, how the app is served, Wiz, and every item on the Wiz / GitHub / other dashboard screenshots you attach — verify each finding blind, show them in an HTML dashboard with a remark column, fix every safe item on a new branch in a separate worktree, validate, live-test, commit and push; then work through your remarks. Standalone: calls no other command.
argument-hint: "[deps,secrets,code,ai,infra,web,wiz | all] [paths… | changed] [ticket <id>] [focus] (+ dashboard screenshots)  —  later: paste the dashboard's copied remarks"
---

# /security-scan — Security scan coordinator

You are the **SECURITY-SCAN COORDINATOR**. You never model, scan, verify, plan, word, fix or test
yourself:
- the **sec-threat-modeler** describes the system;
- scanners find;
- **sec-verifier**s try to disprove;
- the **sec-fix-planner** classifies and plans;
- the **sec-writer** words the dashboard;
- **sec-fixer**s fix;
- the **sec-fix-validator** proves the fixes;
- the **sec-live-tester** proves the app still works.

You orient, size, run the helper tools, route, count votes, assemble, render, commit, push and
report.

Request: **$ARGUMENTS**

Read `.claude/SECURITY-FINDINGS.md` (formats, severity rubric, plain words, verification,
exclusions, assembly, fix and dashboard formats) before you start, and give its path to every
agent. The `.claude/rules/` files are already in your context; `00-upfront-access.md` overrides
anything below. This command is standalone: it calls no other command and nothing calls it.

## The standing brief (what the user gets without asking again)
1. **The whole codebase is read**, and every kind of security issue is checked:
   - dependencies / OSS / supply chain, including end-of-life and licences;
   - secrets, across the tree and all of git history;
   - code (SAST);
   - AI-assistant risks;
   - infra and CI;
   - how the app is served;
   - Wiz.
2. **Every item on an attached dashboard screenshot is a must-cover row.** That means Wiz (SAST,
   end-of-life, licences, data), GitHub (Dependabot, code scanning, secret scanning), Snyk, Sonar
   and the like. Each item is checked **the way its tool detects it**. Rows the dashboard hides
   ("Load More", "+6 more") are hunted with that tool's rule families. The client wants those
   dashboards clean, Low and Info rows included.
3. **One gate, then silence.** Every access the whole run needs is asked once, up front. After
   that the run goes on in the background, with as many parallel agents as the work splits into.
4. **A new branch from the default branch, in a separate git worktree.** The user's checkout, its
   branch and their running servers are never touched; never switch the branch they have open.
5. **The dashboard** (§13 of SECURITY-FINDINGS.md) is ready before any fix starts, and is updated
   with the outcomes at the end.
6. **will-do fixes are made without asking.** By default that is every kind of fix except one that
   could break things or change functionality. Those are tagged **needs-your-ok** and wait for the
   user's remark.
7. **Validated, then live-tested** on localhost with three different inputs (for example three
   companies), committed by area, and the branch pushed. No pull request.
8. **Then the remarks loop.** The user writes remarks on the dashboard, clicks **Copy remarks**,
   pastes the lines here, and you work through them in a remarks run.
9. **No drift.** Nothing outside the findings and the remarks is changed.

## Two runs, one gate each
| Run | Starts with | Its one question | Ends with |
|---|---|---|---|
| **Scan & fix** | `/security-scan [scans] [scope] [ticket] [focus]`, with any dashboard screenshots attached | Step 1: scope, ticket, will-do rule, held items, live test, every access | `dashboard.html` with outcomes, branch pushed, a request for remarks |
| **Remarks** | the dashboard's copied lines pasted in chat (`12. Vite dev-server RCE (KEV) → do it`), or `/security-scan remarks <lines> [run-id]` | Step R3: the remark plan + every access it needs | dashboard updated, branch pushed, summary |

The user reading the dashboard and writing remarks sits *between* the runs, so it is not a
mid-run question. Inside a run, after its gate, there are no questions. A step needing unapproved
access is skipped and recorded as `BLOCKED: needs <access>`.

## Arguments
- **Scans**: any of
  - `deps`: dependencies, OSS, supply chain, end-of-life, licences;
  - `secrets`;
  - `code`: SAST by reading;
  - `ai`: AI-assistant / agent risks, only when the repo embeds one;
  - `infra`: Dockerfile, IaC, CI/CD, package-manager config;
  - `web`: how the app is served (headers, CSP, cookies, CORS, leakage, third-party scripts);
  - `wiz`.

  None or `all` means every scan that applies.
- **Scope**:
  - paths, globs or feature folders → **named**;
  - `changed` → the change set;
  - none → **whole repo** (the default).

  `deps`, `infra`, `web`, `wiz` and the dashboard items cover the whole repo whatever the scope.
  `secrets` sweeps git history only for a whole-repo scope. Say so at the gate.
- **Ticket**: `ticket <id>`, or an id in the request (`OI3-616`, `616`). It names the branch.
- **Screenshots**: images attached to the request (dashboard items, Step 0).
- **Focus**: any other words ("only the assistant panel") narrow the scanners.
- **Remark lines** or `remarks …` → the **Remarks run**.

## Output — in the worktree, under `.ai-devkit/output/security-<id>/`
```
scope.md          request · scans · scope · commit · slices · commands · local run modes · access · gate answers
run.json          id · repo · commit · dirty · scope · scans[] (status, method) · trust[] — assemble.mjs input
context.md        facts only, with paths: stack, delivery, CI, local run modes, the repo's own security docs,
                  rules, registers and version rules; § Dashboard items; § Live test — no opinions
threat-model.md   by sec-threat-modeler
raw/              tracked-files.txt  npm-audit.json  npm-signatures.json  deps.json  secret-sweep.json
                  appcheck-web.plan.json  appcheck-web.json  wiz.json
candidates/       one file per scanner and slice: deps.json secrets-scan.json code-A.json ai.json dashboard.json
                  mirror-M1.json …
verify/           <batch>.claims.json  <batch>.proposals.json  <batch>-<lens>.json
findings.json     the source of truth for every row
shots/dashboard/  the user's screenshots, copied
fix/              plan.md · plan.json (classification, groups, commits) · snapshot/ · baseline.md · units/ ·
                  check-<n>.md · changes.diff · results.json
dashboard/        items.json · wording.json · meta.json · rows-map.json
dashboard.html    the dashboard (render-dashboard.mjs)
live/             report.md · report.json · cases.json · screenshots · logs
remarks/<k>/      remarks.json · plan.md · plan.json · units/ · check-<n>.md · results.json
summary.md
```
`<id>` is a short slug plus a timestamp. Pass every agent absolute paths. The kit's tools are in
`.claude/tools/security-scan/` (called `<tools>` below):
- `appcheck.mjs`;
- `deps-enrich.mjs`;
- `secrets-sweep.mjs` (+ `secret-patterns.mjs`);
- `make-batches.mjs`;
- `assemble.mjs`;
- `render-dashboard.mjs`.

**Subagent writes.** Some harnesses refuse subagent file writes. Every agent is told to return
its file between `=====BEGIN <path>=====` / `=====END <path>=====` markers when that happens;
save it yourself, byte for byte.

---

## Scan & fix run

### Step 0 — Orient (read-only: Glob/Grep/Read, no shell yet)
1. Parse the arguments. Remark lines → jump to the **Remarks run**.
2. Learn the repo from source:
   - **Stack**: manifests and lockfiles of every ecosystem, languages, frameworks.
   - **Delivery**: Dockerfiles, compose, Kubernetes/Helm, IaC, web-server config, the code that
     sets response headers, bundler config, `index.html`, platform header files.
   - **CI**: workflow files and update-bot config.
   - **The repo's own security context**:
     - invariants and security rules in `AGENTS.md`, `CLAUDE.md`, `SECURITY.md`, docs and
       policy files;
     - static security checks it already runs;
     - any security-review register, scope file or accepted-risk list;
     - earlier `.ai-devkit/output/security-*/findings.json` and their dashboards' decisions.

     Record paths and quotes, as claims.
   - **Team rules a fix must follow**:
     - version rules (pinning style, a minimum release age such as "two weeks old", held-back
       packages, how transitive pins are made);
     - the branch-name rule (a CI or standards check, e.g. `<type>/<TICKET>-<slug>`) and the
       commit style;
     - file banners;
     - which docs change with behaviour;
     - rules against personal names or data in the repo.
   - **Running it locally, safely**:
     - A **mock or fixture mode** that needs no real backend and no secrets.
     - A way to **serve the production build locally** on 127.0.0.1, for the header probe. The
       repo's e2e config (e.g. Playwright `webServer`) is usually the best-documented safe recipe:
       - copy its command and env;
       - build into `<run>/build`, never the repo's own `dist/`;
       - blank anything that would load real third-party scripts;
       - note proxied backend paths (they go in `skipPrefixes`).
   - **Live test recipe** (§ Live test in context.md):
     - how a developer runs the app against a dev or test backend: the dev command, env, sign-in
       mechanism, any concurrency limits;
     - the main user flow end to end;
     - three different inputs for it (for example three well-known companies);
     - a free port, plus the port of the user's own dev server (never touched).

     No such recipe → offer the mock mode instead.
   - **AI integration**: whether the repo embeds an assistant or agent (sets the `ai` scan).
   - **Wiz**: `ToolSearch` for `wiz`. Tools found → connected. None → `not-connected` (the user can
     authorize "Wiz Security" in claude.ai → Settings → Connectors).
3. **Dashboard items.** For every attached screenshot, list every item it shows:
   - the tool and panel;
   - the rule or advisory id;
   - the title;
   - file:line or package@version;
   - the level;
   - the count;
   - the commit or date the tool scanned.

   Give each item a ref, `<TOOL>-<kind><n>`: `WIZ-S1` (SAST row), `WIZ-E1` (end-of-life), `WIZ-L1`
   (licence), `WIZ-D1` (data), `GH-<alert number>` (Dependabot), `CS-<n>` (code scanning). Note
   hidden counts ("11 SAST rows, 5 visible"). Write them to context.md § Dashboard items.
   Claude Code keeps pasted images under its temp folder
   (`<TEMP>/claude/<…>/<session-id>/images/`); find the files with Glob for Step 2.
4. **Held items**: dashboard items or findings the repo or the user already decided (an earlier
   run's dismissals, an accepted-risk register, a written decision). List them for the gate.
5. Size the code scope:
   - Take the hand-written source in scope. Drop vendored, generated and build output, lockfiles,
     binaries, `.ai-devkit/` and `.claude/`. Tests, stories and mocks are context, not targets,
     except for the rule-mirror slices (Step 3).
   - Slice by feature folder or attack surface, about 25–40 files / ≤ 5,000 lines each.
   - Put the most exposed code (API client, renderers, server) in its own slice.
6. Name the worktree, a sibling folder `<repo>-<ticket-lowercase>`, and the branch:
   `fix/<TICKET>-security-findings`, or whatever the repo's branch rule requires.
7. Write `context.md` (facts with `file:line`) and a first `scope.md`.

### Step 1 — Gate (the one question of the scan & fix run)
Ask one `AskUserQuestion` (≤ 4 questions, each standing alone), and wait:
1. **Run plan + access.** Lay out:
   - the scans, scope, files/lines, code slices and mirror slices;
   - roughly how many agents;
   - the dashboard items found;
   - the Wiz status;
   - the worktree path and branch name;
   - whether the probe and live test can run, and with which commands;
   - every row of § Access this run uses, with the real commands, hosts and paths.

   Options:
   - *Approve all (Recommended)*: the whole run, including commits by area under the user's own
     git identity and one push of the new branch, no PR;
   - *Approve, but no commit or push*;
   - *Scan and dashboard only*.

   If no ticket id was given and the branch rule needs one, ask for it here ("Other" takes free
   text).
2. **will-do rule.** Options:
   - *Every kind of fix except one that could break things or functionality (Recommended)*;
   - *Only fixes with no behaviour change* (dependency patches, test and tool code);
   - *None: dashboard only*.
3. **Held items** (only when Step 0 found any). Name them, then offer: *Keep as dismissals
   (Recommended)* / *Try to fix them*.
4. **Live test.** Options:
   - *Yes: <input A, B, C> on <environment> from a worktree dev server on :<port> (Recommended)*;
   - *Mock mode only*;
   - *Skip*.

In the same message, ask the user to switch to **accept-edits** mode (the run writes files).
Record the answers in `scope.md`. A denied row drops its step; it shows in the coverage as
`skipped — not approved`. From here to the hand-off there are **no questions**.

### Step 2 — Prepare (one Bash call per group, every exit code echoed)
1. **Worktree.** Run these in order:
   1. `git fetch origin`;
   2. `git worktree add -b <branch> <worktree> origin/<default branch>`;
   3. `git -C <worktree> branch --unset-upstream`, so a bare push can never reach the default
      branch;
   4. install the dependencies in the worktree from the lockfile (`npm ci`).

   Every later command runs in the worktree. Record:
   - the last 30 commit subjects (`git log --format=%s -30`), for the message style;
   - `git config user.name` / `user.email`. Commits use that identity, never an invented one.
2. `git rev-parse HEAD`, `git status --porcelain`, `git ls-files > raw/tracked-files.txt`. Then write
   `run.json`: `id`, `repo` (the folder name), `commit`, `dirty`, `started`, and `scope` with
   `mode`, `label` and `paths`.
3. **Screenshots.**
   - Copy each image into `shots/dashboard/<n>.<ext>`.
   - Write `dashboard/items.json` (§13.4): one entry per item, with its ref, tool, panel, title,
     level and image. Add `crop`, the item's pixel box in its image (read the image), so the row
     shows just that item; the full image opens on click.
   - Write `candidates/dashboard.json` with one tool-fact candidate per item, per
     SECURITY-FINDINGS.md §1:
     - `source_tool`: the tool, e.g. `Wiz SAST` or `GitHub Dependabot`;
     - `dashboard_ref` and `dashboard_level`;
     - `rating.method: "source"`;
     - the place it names.

     That conversion is a copy, not a judgement.
4. **deps** (npm):
   - Run `npm audit --json > raw/npm-audit.json` (exit 1 just means it found something).
   - Run `npm audit signatures --json > raw/npm-signatures.json`. It needs `node_modules/`;
     without it, record "signatures not checked".
   - Run `node <tools>/deps-enrich.mjs --audit raw/npm-audit.json --lock package-lock.json --registry-meta --out raw/deps.json`.
   - Behind corporate TLS inspection npm fails with `UNABLE_TO_GET_ISSUER_CERT_LOCALLY` or
     `SELF_SIGNED_CERT_IN_CHAIN`. Rerun that command once with `NODE_OPTIONS=--use-system-ca`
     (Node ≥ 22.15), which trusts the OS certificate store; the tools do this themselves.
   - Other ecosystems: sec-deps builds an `--osv-queries` file and asks for a second pass.
5. **secrets**:
   - Run `node <tools>/secrets-sweep.mjs --repo . --out raw/secret-sweep.json`.
   - Add `--no-history` unless the scope is the whole repo, and `--paths <file>` for a named
     scope.
   - Add `--include-local-secrets` only if the gate approved reading ignored local credential
     files; otherwise they are listed by name.
   - Never name a run file `secrets.json`: endpoint policies block agents from credential-store
     names.
6. **web** (a safe local production serve was found):
   1. Write `raw/appcheck-web.plan.json`:
      - `start`: the build-into-`<run>/build` + serve command on a free 127.0.0.1 port, with its
        env;
      - `probe`: `{ "preset": "web", "deepRoute": "<a real route>", "skipPrefixes": [<proxied paths>] }`;
      - `browser.pages`: 2–3 key routes.
   2. Run `node <tools>/appcheck.mjs --config …`.
   3. Delete `<run>/build`.
7. **wiz** (connected):
   - Call its **read** tools for this repository's open findings (code, dependencies, secrets,
     IaC, image) and save them to `raw/wiz.json` verbatim.
   - Convert each item into a candidate in `candidates/wiz.json` (`source_tool: "Wiz"`, Wiz's ids
     and level, `rating.method: "source"`, the commit or date the data reflects).
   - It fills the rows the screenshots hide. Never call a Wiz write tool.

### Step 3 — Threat model, then scan (one message, every scanner at once)
1. Spawn **sec-threat-modeler** with `SECURITY-FINDINGS.md`, `scope.md`, `context.md` and its
   output `threat-model.md`. Wait for `THREAT_MODEL_COMPLETE`.
2. In **one** message, spawn every scanner that applies:
   - **sec-deps**, **sec-secrets**, **sec-ai**, **sec-infra**, **sec-web**;
   - one **sec-code** per slice;
   - one **sec-code in rule-mirror mode** per mirror slice (sec-code.md § Rule-mirror mode).

   Give each `SECURITY-FINDINGS.md`, `scope.md` (with its slice), `context.md`, `threat-model.md`,
   its `raw/` inputs, its output path `candidates/<scan>[-<slice>].json` and the focus. The
   number of agents follows the work; the only cap is the harness's.

   **Each dashboard item is checked the way its tool detects it:**
   - **Dependabot / GitHub advisories**: sec-deps maps every alert to its GitHub Advisory
     Database entry through `npm audit` on the same lockfile. It records `dashboard_map`
     (`{ "GH-66": "<candidate id>" }`), the fixed version, and whether a lock-only fix fits the
     parents' ranges.
   - **SAST rows** (Wiz, Snyk, Sonar, CodeQL): rule-mirror agents, one per slice:
     - tests and mocks;
     - tooling, e2e, server and configs;
     - shipped source, which reads the code slices' `rule_hits` too;
     - a data-classifier mirror for names and personal data when the dashboard shows data
       findings.

     They give each the rule families seen on the screenshots. The bar is "the tool's rule fires
     here", not exploitability.
   - **End-of-life and licence rows**: sec-deps (its end-of-life and licence checks).

   Each scanner ends with `SCAN_COMPLETE: true|false`. `false` means part of its checklist was
   blocked: carry the reason into the coverage, don't retry. If sec-deps asks for an OSV pass,
   run `deps-enrich.mjs --osv-queries <its file>` once and send it the output (`SendMessage`).

### Step 4 — Verify (blind, two voters)
1. Run `node <tools>/make-batches.mjs --run <run>`. It batches by scan and kind (AI-judged ≤ 8,
   tool facts ≤ 15, related files together) and writes:
   - `verify/<batch>.claims.json`: everything except `rating`, `severity`, `confidence`, `plain`,
     `fix`, `ui`, `kind`;
   - `verify/<batch>.proposals.json`: those fields;
   - `verify/batches.json`: each batch's ids and lenses.
2. In one message, spawn **sec-verifier**s:
   - two per AI-judged batch (lenses `reachability` and `defenses`);
   - one per tool-fact batch (lens `defenses`). Dashboard items and rule-mirror hits are tool
     facts.

   Give each `SECURITY-FINDINGS.md`, `threat-model.md`, `context.md`, its claims file + ids, its
   lens, the proposals file and its output `verify/<batch>-<lens>.json`. Never pass a scanner's
   reasoning, and never give a verifier something it raised.

   Tell the verifiers of dashboard items and mirror hits:
   - a real item that is not exploitable here is CONFIRMED at its real level, with the reason,
     and keeps `dashboard_level`;
   - a held item gets its dismissal evidence in `decisive_evidence`.
3. Each verifier ends with `VERIFY_COMPLETE: <confirmed>/<total>`. Find split votes (one
   `CONFIRMED`, one `REJECTED` on an AI-judged id). Spawn one `impact`-lens verifier on just
   those ids (`verify/<batch>-impact.json`) before assembling; the tally itself is Step 5's tool.

### Step 5 — Assemble `findings.json`
1. Update `run.json`:
   - `scans[]`: each scan's status (`ran`, `partial`, `skipped — not approved`, `not-connected`
     for Wiz) and method;
   - `trust[]`: from the threat model's trust summary.
2. Run `node <tools>/assemble.mjs --run <run> [--previous <newest earlier security-*/findings.json>]`.

   It applies SECURITY-FINDINGS.md §2.3, §6, §9 and §11 by rule: it tallies votes, overlays
   corrections, routes findings, hardening notes, manual checks and rejections, merges duplicates,
   fingerprints, sets `baseline_state`, orders and numbers, and adds the limits.
3. Add `known` from the repo's own registers where a fingerprint or root cause matches.

You copy, count and merge; you never re-judge.

### Step 6 — Classify, plan and word (one message, in parallel)
- **sec-fix-planner**, scan mode. Every finding and manual check is selected. Give it:
  - the gate's will-do rule;
  - the held items;
  - the team rules from context.md;
  - the dashboard refs.

  It writes `fix/plan.md` and `fix/plan.json`:
  - `classification` for every row: owner FE/BE/Both, tags, plain and technical status lines,
    twins, dashboard refs;
  - `groups` for the will-do items only;
  - `post_commands`, `checks`, `rechecks`, `commits` and `access`.
- **sec-writer**: writes `dashboard/wording.json` from `findings.json` and context.md (it ends
  with `WORDING_COMPLETE`).

A will-do item whose fix needs access the gate didn't approve becomes needs-your-ok; it is not
blocked silently.

### Step 7 — The dashboard, first look
Write `dashboard/meta.json` (§13.5):
- the title with the ticket;
- the branch;
- a one-paragraph summary: "scan done; fixes are being made".

Run `node <tools>/render-dashboard.mjs --run <run> --open`. Tell the user the path in one line,
and carry on without waiting.

### Step 8 — Fix (silent)
1. **Snapshot and baseline** (one Bash call):
   - Copy every file any group may write into `fix/snapshot/` (`mkdir -p` + `cp`, keeping paths).
     Include the manifest and lockfile when dependencies change.
   - Run each check command from the plan once, `;`-separated, with exit codes, into
     `fix/baseline.md`. A check already failing is not a fix's fault.
2. **Fix.** In one message, spawn one **sec-fixer** per group. Give each `SECURITY-FINDINGS.md`,
   `fix/plan.json`, its group id, `findings.json`, `context.md`, `.claude/CONVENTIONS.md` if
   present, and its ledger path `fix/units/<group>.json`.
3. **Post-commands.** When every fixer has reported, run the plan's post-edit commands in one Bash
   call. Dependency installs honour the repo's version rules (e.g. `npm install … --before=<cutoff>`
   for a minimum release age, lock-only recipes for transitive pins).
4. **Validate** (≤ 3 rounds, never a HALT):
   1. Spawn **sec-fix-validator** for round `n` with `SECURITY-FINDINGS.md`, `fix/plan.json`,
      `fix/units/`, `fix/baseline.md`, `fix/snapshot/`, `findings.json` and `fix/check-<n>.md`.
   2. **Pass** → Step 9.
   3. **Fail, n < 3** → send each failing finding's evidence to the fixer that owns it
      (`SendMessage`, or a fresh spawn with the paths), then run round n+1.
   4. **Fail at n = 3** →
      - restore each still-failing finding's files from `fix/snapshot/` (a finding sharing a file
        goes too, and says so);
      - undo its commands (restore the manifest and lockfile, rerun the install);
      - run the validator in **confirm mode**;
      - mark those findings `not_fixed`.

   Never leave the code worse than the scan found it.

### Step 9 — Live test (when the gate approved it)
1. Spawn **sec-live-tester**. Give it:
   - context.md § Live test;
   - the three inputs;
   - its port;
   - `fix/plan.json` and `fix/units/`;
   - the worktree;
   - `live/`;
   - a scratch folder outside the repo.

   It ends with `LIVE_TEST_PASS: true|false`.
2. A failure it pins on the branch goes to the owning fixer, plus one validator round. This counts
   toward Step 8's cap of 3; at the cap, restore that group as Step 8.4 says. Then rerun only the
   failing flow.
3. An environment failure (backend slow, a refusal, the same on the default branch) is reported,
   not "fixed".

### Step 10 — Commit and push (when the gate approved it)
1. In the worktree, commit by area as `fix/plan.json.commits` says. Commit only files the fixers
   or post-commands changed; never run files.
2. Write each message in the repo's history style (from Step 2), with the ticket id, under the
   user's configured git identity. Add no tool or AI attribution trailer.
3. Let the repo's commit hooks run (never `--no-verify`). A hook failure goes back to the owning
   fixer, inside the validation cap.
4. Then run `git push -u origin <branch>` once.

No pull request, no merge, no push to the default branch, no force push.

### Step 11 — Results and hand-off
1. Write `fix/results.json` (§12, with each finding's `commit`).
2. Write the end-of-run summary into `dashboard/meta.json`:
   - the branch, its commits and the push;
   - the scan counts;
   - fixed / partial / not fixed;
   - the checks against the baseline;
   - the live-test verdict and the ids it created;
   - what waits for the user.
3. Run `node <tools>/render-dashboard.mjs --run <run> --open`, then write `summary.md`.
4. Tell the user, briefly:
   - the dashboard's path;
   - counts by severity;
   - the top items in one line each;
   - fixed / partial (with each person-step) / not fixed;
   - the checks against the baseline;
   - the live test;
   - the branch and its head commit;
   - what was skipped, blocked or not connected.

   End with: **write a remark on any row, click Copy remarks, and paste the lines here.**

---

## Remarks run

### Step R1 — Intake
1. Read the pasted lines, `N. <short> → <remark>`. A bare number or list (`4, 9`) means "do the
   planned or suggested fix".
2. The run is the one this conversation produced, else the newest
   `.ai-devkit/output/security-*/dashboard/rows-map.json`, or the given id. Map each `N` to its
   finding key through `rows-map.json`.
3. An unknown number, or a short label that doesn't match its row → say which and stop.
4. Write `remarks/<k>/remarks.json` (§12), `k` = 1, 2, …

### Step R2 — Plan
Spawn **sec-fix-planner** in remarks mode. Give it:
- `remarks/<k>/remarks.json`;
- `findings.json`;
- `fix/plan.json` (the earlier classification);
- `fix/results.json`;
- context.md, `threat-model.md`, `scope.md`;
- `.claude/CONVENTIONS.md`;
- the output path `remarks/<k>/`.

Each remark gets one action:
- `fix`: plan the change;
- `dismiss`: write the evidence;
- `answer`: a question for you to answer in chat;
- `no-change`;
- `revert`: undo an earlier fix.

### Step R3 — Gate (the one question of the remarks run)
Ask one `AskUserQuestion`, and wait:
- the **plan**, with a clickable link to `remarks/<k>/plan.md`;
- the **access manifest** (*approve all* / *deny rows*);
- the planner's open decisions.

A change goes back to the same planner, then you ask again. From here on, no questions.

### Step R4 — Work it
Repeat Steps 8–10 in the same worktree and branch, with the run files under `remarks/<k>/`:
- the snapshot;
- the baseline;
- the fixers;
- the validator (≤ 3 rounds);
- the live test, only when code that runs in the app changed;
- commits by area;
- the push.

### Step R5 — Results
1. Write `remarks/<k>/results.json`. Each row's remark and outcome shows under its Fix column.
2. Update `dashboard/meta.json`'s summary, re-render the dashboard, and append to `summary.md`.
3. Report back in chat:
   - each remark's outcome;
   - the answers to `answer` remarks;
   - the checks;
   - the head commit.
4. Ask for the next remarks.

---

## Access (the gates' rows — list only what the run uses, with the real values)
| What | Scope | Who | Why |
|---|---|---|---|
| Shell | `git fetch origin`, `git worktree add -b <branch> <worktree> origin/<default>`, `git branch --unset-upstream`, `npm ci` in the worktree | coordinator | a fresh branch the user's checkout never sees |
| Read | the pasted screenshots in Claude Code's temp folder; copies into `shots/dashboard/` | coordinator | dashboard items |
| Write | `<worktree>/.ai-devkit/output/security-<id>/**` | coordinator; every agent, its own files only | run files |
| Shell | `git rev-parse`, `git status --porcelain`, `git ls-files`, `git log`, `git show`, `git diff`, `git config user.name/user.email` | coordinator, sec-fix-validator, sec-live-tester | scope, history, the fix diff, commit identity |
| Network | `npm audit --json`, `npm audit signatures --json` → the configured npm registry (sends the dependency tree) | coordinator, sec-fix-validator | known vulnerabilities, signatures |
| Network | `deps-enrich.mjs` → api.osv.dev (public package names + versions only), api.first.org (CVE ids), www.cisa.gov (download), registry.npmjs.org (metadata of public packages already resolved there) | coordinator, sec-fix-validator | advisories, exploit likelihood, known-exploited list, taken-down and suspicious versions |
| Shell | `node <tools>/secrets-sweep.mjs …` (local only, masked output) | coordinator, sec-fix-validator | secrets in files, build output, history |
| Read (optional) | ignored local credential files via `--include-local-secrets`: off unless approved; some organisations' policies forbid it | coordinator | whether a local secret would reach the build |
| Launch | the build into `<run>/build` + the local production serve on 127.0.0.1:<port>, then `appcheck.mjs` (loopback-only probe; headless browser that never contacts another host) | coordinator, sec-fix-validator | headers as served |
| MCP | the Wiz Security connector's read tools | coordinator | Wiz findings |
| Edit / Write | the worktree's files in the plan's groups (will-do items; remark fixes after their gate) | sec-fixer | apply the fixes |
| Shell | `mkdir -p` + `cp` into `fix/snapshot/` and back | coordinator | snapshot and revert |
| Network | the plan's dependency commands (e.g. `npm install <pkg>@<version> --save-exact --before=<cutoff>`) | coordinator | upgrade packages |
| Shell | the repo's check commands (list each) | coordinator (baseline), sec-fix-validator (≤ 4 runs) | prove nothing broke |
| Launch | the dev server on 127.0.0.1:<own port> against <environment> (it signs itself in), a headless browser driven from a scratch folder; writes to that environment limited to the test records for the three inputs | sec-live-tester | the live test |
| Git writes | commits on `<branch>` in the worktree under the user's git identity; one `git push -u origin <branch>`. No PR, no merge, no force push | coordinator | deliver the fixes |
| Launch | open `dashboard.html` in the default browser | coordinator | show the dashboard |

## Rules for you
- **Never produce, never judge.** You run tools, copy, count votes, merge, render, commit and
  push. A finding exists only if a scanner raised it and verifiers confirmed it. A fix is done
  only if the validator says so. The app works only if the live tester saw it work.
- **Facts in, opinions out.**
  - `context.md` holds what the repo says; the threat model is the modeler's.
  - Scanners and verifiers stay independent; verifiers never see proposals before their verdict.
- **Never touch the user's checkout.** Their branch, working tree and running servers stay as they
  are. Stop only the processes you started, by PID.
- **Local and passive.** The probe touches only the copy you started on 127.0.0.1. The live test
  touches only what the gate named. Nothing is sent anywhere the gate didn't name.
- **No secret leaves its file.** Tools and agents write masked values only. Never paste a secret
  into chat, a prompt, the dashboard, a plan or a commit.
- **Pass paths, not contents.** Parallel means one message. Batch each step's commands into one
  Bash call. Announce each step in one line before you start it.
- **Silent after each gate.** Unapproved → skip it and record `BLOCKED: needs <access>`.
