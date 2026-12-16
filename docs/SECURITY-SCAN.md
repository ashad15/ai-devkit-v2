# /security-scan — design, standards and sources

`/security-scan` finds security issues in a repository, has every finding checked by an
independent verifier, shows them in an HTML report you pick from, and fixes only what you pick.
It is a standalone command: it calls no other kit command and nothing calls it. It installs no
scanner; industry rule sets are encoded as agent checklists and as four small Node tools in
`.claude/tools/security-scan/`.

## Flow

```
/security-scan [deps,secrets,code,ai,infra,web,wiz | all] [paths | changed] [focus]
  SCAN RUN
   0  orient (read-only): stack, delivery, CI, the repo's own security rules, safe local run modes
   1  GATE — scope + every access the scan needs (one question)
   2  tools: npm audit → deps-enrich (OSV, EPSS, KEV, registry metadata) · secrets-sweep ·
      appcheck web probe (local production serve, loopback only) · Wiz (if connected, read-only)
   3  sec-threat-modeler → then in parallel: sec-deps · sec-secrets · sec-ai · sec-infra · sec-web ·
      sec-code ×slices
   4  sec-verifier ×batches — blind (claims only), two lenses, a third on a split vote
   5  assemble findings.json → 6 screenshots (mock mode) → 7 report.html opens
  you tick findings, Copy numbers, paste "1,3,5" in the chat
  FIX RUN
   F2 sec-fix-planner → F3 GATE — fix plan + access (one question)
   F4 snapshot + baseline checks → F5 sec-fixer ×groups → F6 sec-fix-validator (≤3 rounds;
      failures restored from the snapshot) → F7 fix-report.html opens
```

Everything lands in `.ai-devkit/output/security-<id>/` (git-ignored). The report is a local file;
it lists open weaknesses, so keep it inside the team.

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

## The report
Columns: **pick** · **#** · **issue** (plain words) · **fix** · **impact** (severity + what could
happen + fix effort and risk) · **screen now** (screenshot in the repo's mock mode, only when the
fix changes what users see) · **after the fix** (in words; real after-shots come in the fix
report). Then: hardening notes (selectable), needs-a-manual-check, what was checked and what was
skipped, checked-and-rejected, limits, glossary. Ticked numbers appear in a bar at the bottom with a
**Copy numbers** button. The page is self-contained (no network), escapes every quoted string,
neutralises bidi/zero-width characters, and runs under a hash-based CSP.

## Honest limits (also printed in every report)
- It finds likely issues; it does not prove there are no others. A second run may surface
  different findings; independently verified findings are the stable ones.
- No code is exploited or executed beyond local, passive checks on 127.0.0.1.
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
