# /security-scan — design, standards and sources

`/security-scan` finds security issues in a whole repository, including every item on the Wiz,
GitHub or other dashboard screenshots you attach. It has every finding checked by an independent
verifier and shows them all in an HTML dashboard with a remark column. Then it fixes every item
that can't break anything, on a new branch in a separate git worktree. It validates the fixes,
live-tests the app with three inputs, commits by area and pushes the branch. After that it works
through the remarks you paste back. It is a standalone command: it calls no other kit command
and nothing calls it. It installs no
scanner; industry rule sets are encoded as agent checklists and as four small Node tools in
`.claude/tools/security-scan/`.

## Flow

```
/security-scan [deps,secrets,code,ai,infra,web,wiz | all] [paths | changed] [ticket <id>] [focus]  (+ screenshots)
  SCAN & FIX RUN
   0  orient (read-only): stack, delivery, CI, the repo's own security and team rules, dashboard
      items from the screenshots, held items, the live-test recipe, the worktree and branch names
   1  GATE — run plan + every access · will-do rule · held items · live test (one question)
   2  worktree + branch from the default branch · screenshots → items.json + dashboard candidates ·
      npm audit → deps-enrich (OSV, EPSS, KEV, registry metadata) · secrets-sweep · appcheck web
      probe (local production serve, loopback only) · Wiz (if connected, read-only)
   3  sec-threat-modeler → then all at once: sec-deps · sec-secrets · sec-ai · sec-infra · sec-web ·
      sec-code ×slices · sec-code rule-mirror ×slices (the dashboard tool's rules, hidden rows)
   4  sec-verifier ×batches — blind (claims only), two lenses, a third on a split vote
   5  assemble findings.json
   6  sec-fix-planner (classify every row, plan the will-do fixes) ∥ sec-writer (dashboard text)
   7  dashboard.html opens (first look)
   8  snapshot + baseline → sec-fixer ×groups → sec-fix-validator (≤3 rounds; failures restored)
   9  sec-live-tester — three inputs end to end on a local dev server
  10  commits by area under your git identity → one push of the branch (no PR)
  11  dashboard.html with outcomes + summary
  you write remarks, click Copy remarks, paste "12. Vite dev-server RCE (KEV) → do it" in the chat
  REMARKS RUN (repeatable)
   R2 sec-fix-planner (one action per remark) → R3 GATE — remark plan + access (one question)
   R4 steps 8–10 again in the same worktree and branch → R5 dashboard updated
```

Everything lands in the worktree's `.ai-devkit/output/security-<id>/` (git-ignored). Your own
checkout, branch and running servers are never touched. The dashboard is a local file; it lists
open weaknesses, so keep it inside the team.

## The scanners and the standards they follow

| Scan | Agent | What it checks | Standards and labels | Industry tools whose rules it mirrors (none are run) |
|---|---|---|---|---|
| Dependencies / OSS / supply chain | sec-deps | known CVEs/GHSAs on installed versions, triaged for reachability; malicious and taken-down versions; install scripts; lockfile integrity; dependency confusion; freshness, deprecation, overrides; licences | GHSA, OSV, NVD CVE ids; CVSS v3.1/v4.0 (CVSS-B); FIRST EPSS; CISA KEV; OpenVEX; OWASP Top 10:2025 A03; CWE-1395/506/829 | npm audit, OSV-Scanner, Dependabot, Snyk Open Source, Socket, lockfile-lint, OpenSSF Scorecard |
| Secrets | sec-secrets | ~100 vendor formats + generic entropy rules in the tree, ignored files, build output, the bundle, CI, containers, test artefacts, and all git history (refs + reflog, merges, commit messages, deleted files) | CWE-798/321/522/312/532/540; OWASP Secrets Management Cheat Sheet; ASVS 5.0 | gitleaks / betterleaks (rules adapted, MIT), GitLab secret detection, Microsoft security-utilities, detect-secrets, GitHub secret scanning |
| Code (SAST) | sec-code | source → sink taint tracing with sanitiser validity per sink: XSS (incl. markdown/HTML renderers, AG Grid string renderers), URLs and redirects, code injection, prototype pollution, ReDoS, browser storage and data exposure, auth/session, CSRF/CORS, postMessage, CSV/formula injection, crypto, logging, Node server (path traversal), build config | OWASP Top 10:2025, CWE Top 25 (2025), OWASP ASVS 5.0, OWASP Cheat Sheets, WSTG | CodeQL (js security-extended), Semgrep registry, SonarQube/SonarJS, ESLint security plugins, Snyk Code |
| AI assistant | sec-ai | model output reaching the DOM, auto-loading images/links as exfiltration channels (the "lethal trifecta"), model-callable actions without confirmation or argument validation, over-shared state, provider keys in the bundle, indirect prompt-injection paths, runtime auth, denial-of-wallet | OWASP Top 10 for LLM Applications, OWASP Top 10 for Agentic Applications (2026), MITRE ATLAS, CWE-1427 | Anthropic claude-code-security-review / Claude Security, Trail of Bits skills, vendor AI-SAST |
| Infra / containers / CI | sec-infra | Dockerfile and image build, compose/Kubernetes/Helm, Terraform/CloudFormation/Bicep, GitHub Actions (injection, pwn requests, permissions, pinning), GitLab/Azure basics, package-manager config, repo settings in files | CIS Docker Benchmark, NIST SP 800-190, Kubernetes Pod Security Standards, OWASP Top 10 CI/CD Security Risks, GitHub Actions hardening guide | hadolint, Trivy, Checkov, KICS, zizmor, actionlint, OpenSSF Scorecard |
| How the app is served | sec-web | security headers, CSP (incl. CSP Evaluator bypass hosts), cookies, CORS, caching, information leakage, third-party scripts, transport — from config **and** a local passive probe | OWASP Secure Headers Project, OWASP ASVS 5.0 V3, Mozilla HTTP Observatory, CSP Level 3, Bugcrowd VRT calibration | OWASP ZAP passive rules, Mozilla Observatory, Google CSP Evaluator, securityheaders.com |
| Wiz | coordinator | the findings Wiz already holds for the repo, through the claude.ai "Wiz Security" connector (read tools only) | Wiz's own severity, kept as a floor | Wiz (exact results — only by asking Wiz) |
| Dashboard screenshots | coordinator + the scanner whose tool it is | every item on the screenshots you attach (Wiz SAST / end-of-life / licence / data, GitHub Dependabot / code scanning, Snyk, Sonar), copied as rows and checked the way the tool detects it: Dependabot through `npm audit` on the same lockfile; SAST rows through **rule-mirror** sec-code agents that find every place the tool's rule families fire, including the rows it hides behind "Load More" | the tool's level, shown beside ours | the tool itself |

**Exact parity** comes from public data and open rules: the GitHub Advisory Database (what
npm audit and Dependabot use), OSV.dev, FIRST EPSS and CISA KEV for dependencies; gitleaks-style
rules for secrets. Proprietary engines (Wiz, Snyk's database and reachability, SonarQube's server
profile, CodeQL's data-flow engine) are not reproduced; for Wiz, connect the connector.

## How findings are judged
- **Threat model first** (sec-threat-modeler): trust is taken from what the code enforces, not
  from docs. Misjudged trust boundaries are the main source of false positives.
- **Blind, adversarial verification** (sec-verifier): a fresh agent gets the claim and the code,
  not the scanner's reasoning or severity; it assumes a false positive, must show *present / ships
  / reachable / gain* with `file:line`, and rates severity itself. Two voters with different
  lenses; a third only on a split; severity can only go down. Static review never claims "proven
  exploitable" — unsettled facts become **Needs a manual check**.
- **Severity**: CVSS only when an advisory publishes it (labelled `CVSS-B`); everything else uses
  the OWASP Risk Rating Methodology (likelihood × impact), calibrated against Bugcrowd's VRT;
  modifiers for KEV, EPSS, reachability, exposure, sign-in, dev-only, test-only, secret validity
  and toxic combinations. Confidence never changes severity.
- **Exclusions** (28, adapted from Anthropic's claude-code-security-review and
  defending-code-reference-harness and Cloudflare's security-audit-skill), narrowed so that
  AI-assistant risks stay in scope.
- Rules: `.claude/SECURITY-FINDINGS.md`.

## The dashboard
Columns: **#** · **Type** · **Severity** (ours, with the dashboard tool's beside it) · **Status**
(tags: FE / BE / Both, will-do, done, partial, needs-your-ok, blocker, dismiss, your-decision,
rescan, no-fix-yet, info-only) · **What is the issue** · **Fix** · **Impact** · **Dashboard
screenshot** (the item's crop from your screenshot; click for the full image) · **Remark**.
**Issue and Fix sit side by side and are the only columns with accordions**: a plain one, open,
with crisp points, and a technical one, closed. The other columns show short plain points; their
technical detail is folded into Issue's and Fix's technical sections. Rows come in sections: your
dashboard items, real risks, hardening notes, likely hidden dashboard rows, needs a manual check,
checked and not a risk. Then: what was checked, checked and rejected, limits. Remarks save in the
browser as you type; **Copy remarks** copies them as `N. title → remark` lines to paste back. The
page is self-contained (no network), escapes every quoted string, neutralises bidi/zero-width
characters, and runs under a hash-based CSP. Format: `.claude/SECURITY-FINDINGS.md` §13.

## Honest limits (also printed in every report)
- It finds likely issues; it does not prove there are no others. A second run may surface
  different findings; independently verified findings are the stable ones.
- No code is exploited. Beyond local, passive checks on 127.0.0.1, the only thing run is the
  live test the gate approved, driving the app's normal flow.
- No live secret verification (validity is "unknown"), no container-image or OS-package scan
  without Docker, no cloud/runtime view (that is Wiz's), no organisation settings, no whole-program
  data-flow engine.
- Brand-new malicious releases are missed until a database lists them; cooldown and install-script
  policies cover that gap.

## Wiz
Authorise the claude.ai **Wiz Security** connector (claude.ai → Settings → Connectors → Wiz
Security → Connect, then reopen the Claude Code conversation). The scan reads what Wiz has
already found for the repository — pushed, scanned code only, never uncommitted changes — and
lists only Wiz read tools in its access request. Not connected → the report says so.

## Key sources
Standards: OWASP Top 10:2025 (top10.owasp.org/2025), CWE Top 25 2025 (cwe.mitre.org/top25),
OWASP ASVS 5.0 (github.com/OWASP/ASVS), OWASP Cheat Sheet Series, OWASP Top 10 for LLM
Applications and for Agentic Applications (genai.owasp.org), OWASP Top 10 CI/CD Security Risks,
OWASP Secure Headers Project, OWASP Risk Rating Methodology, FIRST CVSS v4.0 and v3.1
specifications, FIRST EPSS (first.org/epss), CISA KEV and SSVC, OpenVEX spec, OASIS SARIF 2.1.0,
CIS Docker Benchmark, NIST SP 800-190, Kubernetes Pod Security Standards, Bugcrowd VRT, Mozilla
HTTP Observatory, W3C CSP Level 3.
Tools and their rule sets: GitHub Advisory Database and npm audit docs, OSV schema and API
(osv.dev), gitleaks config, GitLab secret-detection rules, Microsoft security-utilities, Yelp
detect-secrets, CodeQL JavaScript query help, Semgrep registry rules, SonarJS rules, hadolint,
Trivy/AVD, Checkov, KICS, zizmor, actionlint, OpenSSF Scorecard, OWASP ZAP alerts, Google CSP
Evaluator, AG Grid export security notes, react-markdown and DOMPurify docs, CopilotKit docs.
Method: anthropics/claude-code-security-review (MIT), anthropics/defending-code-reference-harness
(Apache-2.0), Claude Security plugin docs (paraphrased, not copied), trailofbits/skills (fp-check),
cloudflare/security-audit-skill (MIT), protectai/vulnhuntr, GitHub Security Lab taskflows, Google
Project Zero Naptime/Big Sleep, OpenAI Aardvark/Codex Security, Semgrep Assistant, and the
2024–2026 LLM-vulnerability-detection studies (SecLLMHolmes, PrimeVul, CASTLE, ZeroFalse,
SastBench, RealVuln). Full per-area source lists were compiled during research (2026-12-08).
