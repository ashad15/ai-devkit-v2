#!/usr/bin/env node
// render-report.mjs: turns a /security-scan run folder into a self-contained HTML report.
//
//   node .claude/tools/security-scan/render-report.mjs --run <run-dir> [--mode scan|fix] [--open]
//
//   scan (default): <run>/findings.json            -> <run>/report.html
//   fix:            <run>/findings.json + <run>/fix/results.json -> <run>/fix-report.html
//
// The report quotes text that came from scanned code, so everything is escaped, links are
// limited to https:, images to files inside the run folder, and a hash-based CSP in the page
// blocks any script or style but the two this file writes. It opens from disk with no network.

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'

const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info']
const SEVERITY_LABEL = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low', info: 'Info' }
const STATUS_LABEL = { fixed: 'Fixed', partial: 'Partly fixed', not_fixed: 'Not fixed (reverted)', blocked: 'Blocked' }
const SCAN_STATUS_LABEL = { ran: 'Ran', partial: 'Partly ran', skipped: 'Skipped', blocked: 'Blocked', 'not-connected': 'Not connected', 'not-requested': 'Not requested' }

function argValue(name) {
  const at = process.argv.indexOf(name)
  return at >= 0 ? process.argv[at + 1] : undefined
}

function fail(message) {
  console.error(`render-report: ${message}`)
  process.exit(1)
}

/**
 * Terminal escapes are dropped; bidi overrides and zero-width characters become visible code
 * points, so quoted code cannot read differently from what it is ("Trojan Source").
 */
const clean = (value) =>
  String(value ?? '')
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/[​-‏‪-‮⁠-⁩؜﻿]/g, (char) => `[U+${char.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}]`)

const esc = (value) =>
  clean(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])

/** Plain text with line breaks kept: model-written fields are paragraphs, never markup. */
const prose = (value) => esc(value).replace(/\r?\n/g, '<br>')

const dash = (label) => `<span class="dash" aria-hidden="true">—</span><span class="sr">${esc(label)}</span>`

function safeHttpsUrl(value) {
  const text = String(value ?? '').trim()
  return /^https:\/\/[^\s"'<>\\]+$/i.test(text) ? text : null
}

function readJson(path, what) {
  if (!existsSync(path)) fail(`${what} not found: ${path}`)
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    fail(`${what} is not valid JSON (${path}): ${error.message}`)
  }
}

/** An image the report may embed: only a jpg/png inside the run folder. */
function imageData(runDir, file) {
  if (!file) return null
  const path = isAbsolute(file) ? resolve(file) : resolve(runDir, file)
  const inside = relative(runDir, path)
  if (inside.startsWith('..') || isAbsolute(inside)) return null
  const type = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' }[extname(path).toLowerCase()]
  if (!type || !existsSync(path)) return null
  return `data:${type};base64,${readFileSync(path).toString('base64')}`
}

function severityOf(finding) {
  const value = String(finding.severity ?? '').toLowerCase()
  return SEVERITIES.includes(value) ? value : 'info'
}

function badge(severity) {
  return `<span class="sev sev-${severity}">${SEVERITY_LABEL[severity]}</span>`
}

const METHOD_LABEL = { CVSSv31: 'CVSS 3.1', CVSSv4: 'CVSS 4.0', OWASP: 'OWASP likelihood × impact', source: 'severity from the source tool' }

function tagList(finding) {
  const labels = finding.labels ?? {}
  const rating = finding.rating ?? {}
  const tags = []
  if (finding.baseline_state === 'new') tags.push('New since the last scan')
  if (finding.baseline_state === 'regressed') tags.push('Came back after a fix')
  for (const key of ['cve', 'ghsa', 'cwe', 'owasp']) for (const item of [].concat(labels[key] ?? [])) tags.push(item)
  if (rating.cvss?.score != null) tags.push(`${rating.cvss.nomenclature ?? `CVSS ${rating.cvss.version ?? ''}`.trim()} ${rating.cvss.score}`)
  if (labels.epss != null) tags.push(`EPSS ${(Number(labels.epss) * 100).toFixed(1)}%`)
  if (labels.kev) tags.push('Known exploited (CISA KEV)')
  if (rating.disputed) tags.push('Severity disputed: see details')
  if (finding.known?.id) tags.push(`Already tracked: ${finding.known.id}${finding.known.status ? ` (${finding.known.status})` : ''}`)
  return tags.map((tag) => `<span class="tag">${esc(tag)}</span>`).join(' ')
}

function ratingDetails(finding) {
  const rating = finding.rating ?? {}
  const context = finding.context ?? {}
  const lines = []
  if (rating.method) lines.push(`Rated with ${METHOD_LABEL[rating.method] ?? rating.method}${rating.cvss?.vector ? `: <code>${esc(rating.cvss.vector)}</code>` : ''}`)
  if (rating.owasp?.likelihood_level) lines.push(`Likelihood ${esc(rating.owasp.likelihood_level)} × impact ${esc(rating.owasp.impact_level ?? '?')}`)
  for (const modifier of rating.modifiers ?? []) lines.push(`${esc(modifier.name)} ${Number(modifier.delta) > 0 ? '+' : ''}${esc(modifier.delta)}: ${esc(modifier.evidence)}`)
  if (rating.rationale) lines.push(esc(rating.rationale))
  const where = ['reachability', 'exposure', 'auth_required', 'runtime_scope'].filter((key) => context[key]).map((key) => `${key.replace('_', ' ')}: ${esc(context[key])}`)
  if (where.length) lines.push(where.join(' · '))
  return lines.length ? `<p class="label">How it was rated</p><ul>${lines.map((line) => `<li>${line}</li>`).join('')}</ul>` : ''
}

function references(finding) {
  const links = [].concat(finding.references ?? []).map((reference) => {
    const url = safeHttpsUrl(reference?.url ?? reference)
    const label = reference?.label ?? reference?.url ?? reference
    return url ? `<li><a href="${esc(url)}" target="_blank" rel="noreferrer noopener">${esc(label)}</a></li>` : `<li>${esc(label)}</li>`
  })
  return links.length ? `<p class="label">References</p><ul class="refs">${links.join('')}</ul>` : ''
}

function technicalDetails(finding) {
  const where = finding.location?.file
    ? `${finding.location.file}${finding.location.line ? `:${finding.location.line}` : ''}${finding.location.symbol ? ` · ${finding.location.symbol}` : ''}`
    : null
  const verification = finding.verification ?? {}
  return `<details><summary>Technical details</summary>
    ${where ? `<p class="label">Where</p><p><code>${esc(where)}</code></p>` : ''}
    ${finding.check_id ? `<p class="label">Check</p><p>${esc(finding.check_id)}${finding.category ? ` · ${esc(finding.category)}` : ''}</p>` : ''}
    ${finding.evidence ? `<p class="label">Evidence</p><pre>${esc(finding.evidence)}</pre>` : ''}
    ${finding.exploit_scenario ? `<p class="label">How it could be abused</p><p>${prose(finding.exploit_scenario)}</p>` : ''}
    ${verification.reasoning ? `<p class="label">Independent check (${esc(verification.verdict ?? 'confirmed')}, confidence ${esc(verification.confidence ?? '?')}/10)</p><p>${prose(verification.reasoning)}</p>` : ''}
    ${ratingDetails(finding)}
    ${(finding.locations ?? []).length > 1 ? `<p class="label">All places (${finding.locations.length})</p><ul>${finding.locations.slice(0, 30).map((place) => `<li><code>${esc(place.file ?? place.path ?? '')}${place.line ? `:${esc(place.line)}` : ''}</code></li>`).join('')}</ul>` : ''}
    ${references(finding)}
  </details>`
}

function shotCell(runDir, file, alt, label) {
  const data = imageData(runDir, file)
  if (!data) return dash(label)
  return `<button type="button" class="shot" aria-label="Enlarge: ${esc(alt)}"><img src="${data}" alt="${esc(alt)}"></button>`
}

function scanRow(runDir, finding) {
  const severity = severityOf(finding)
  const n = Number(finding.n)
  const plain = finding.plain ?? {}
  const fix = finding.fix ?? {}
  const ui = finding.ui ?? {}
  const changesUi = Boolean(ui.changes)
  const effort = [fix.effort ? `Fix effort: ${fix.effort}` : null, fix.risk ? `Risk of the fix: ${fix.risk}` : null].filter(Boolean)
  const review = [].concat(fix.needs_review ?? [])
  return `<tr data-n="${n}" data-sev="${severity}" data-scan="${esc(finding.scan ?? '')}">
  <td class="pick"><input type="checkbox" class="pick-box" id="pick-${n}" value="${n}" aria-label="Select finding ${n}: ${esc(finding.title ?? '')}"></td>
  <th scope="row" class="num">${n}</th>
  <td class="issue"><p class="title">${esc(finding.title ?? 'Untitled finding')}</p>
    <p>${prose(plain.issue ?? '')}</p>
    <p class="tags">${badge(severity)} ${tagList(finding)}</p>
    <p class="source">Found by: ${esc(finding.source_tool ?? finding.source ?? finding.scan ?? 'scan')}${finding.confidence ? ` · confidence ${esc(finding.confidence)}/10` : ''}</p>
    ${technicalDetails(finding)}</td>
  <td class="fix"><p>${prose(plain.fix ?? '')}</p>
    ${review.length ? `<p class="review">Needs a careful review: ${review.map(esc).join(', ')}</p>` : ''}
    ${fix.technical || (fix.files ?? []).length ? `<details><summary>Exact change</summary>${fix.technical ? `<pre>${esc(fix.technical)}</pre>` : ''}${(fix.files ?? []).length ? `<p class="label">Files</p><ul>${fix.files.map((file) => `<li><code>${esc(file)}</code></li>`).join('')}</ul>` : ''}${(fix.needs ?? []).length ? `<p class="label">The fix needs</p><ul>${fix.needs.map((need) => `<li>${esc(need)}</li>`).join('')}</ul>` : ''}</details>` : ''}</td>
  <td class="impact"><p>${badge(severity)}</p><p>${prose(plain.impact ?? '')}</p>${effort.length ? `<p class="muted">${effort.map(esc).join('<br>')}</p>` : ''}</td>
  <td class="now">${changesUi ? shotCell(runDir, ui.shot, `Screen now: ${ui.screen ?? finding.title ?? ''}`, ui.shot_note ?? 'No screenshot') : dash('No UI change')}${changesUi && ui.screen ? `<p class="muted">${esc(ui.screen)}</p>` : ''}</td>
  <td class="after">${changesUi && ui.after ? `<p>${prose(ui.after)}</p>` : dash('No UI change')}</td>
</tr>`
}

function coverageTable(run) {
  const scans = run.scans ?? []
  if (!scans.length) return ''
  const rows = scans
    .map(
      (scan) => `<tr><th scope="row">${esc(scan.name ?? scan.id)}</th><td><span class="state state-${esc(scan.status ?? 'ran')}">${esc(SCAN_STATUS_LABEL[scan.status] ?? scan.status ?? 'Ran')}</span></td>
      <td>${esc(scan.method ?? '')}</td><td class="numcell">${esc(scan.confirmed ?? 0)}</td><td class="numcell">${esc(scan.rejected ?? 0)}</td><td>${prose(scan.note ?? '')}</td></tr>`,
    )
    .join('')
  return `<section aria-labelledby="coverage-h"><h2 id="coverage-h">What was checked</h2>
  <p class="muted">No findings in an area does not mean it is secure: it means these checks found nothing there.</p>
  <table class="coverage"><thead><tr><th scope="col">Scan</th><th scope="col">Status</th><th scope="col">How</th><th scope="col">Confirmed</th><th scope="col">Rejected</th><th scope="col">Notes</th></tr></thead><tbody>${rows}</tbody></table></section>`
}

function summaryCounts(findings) {
  const counts = Object.fromEntries(SEVERITIES.map((severity) => [severity, 0]))
  for (const finding of findings) counts[severityOf(finding)] += 1
  return `<ul class="counts">${SEVERITIES.map((severity) => `<li>${badge(severity)} <strong>${counts[severity]}</strong></li>`).join('')}</ul>`
}

function listSection(id, title, items, render) {
  if (!items?.length) return ''
  return `<section aria-labelledby="${id}"><details><summary><h2 id="${id}">${esc(title)} (${items.length})</h2></summary><ul class="plain">${items.map(render).join('')}</ul></details></section>`
}

const STYLE = `
:root{--fg:#101828;--muted:#475467;--line:#d0d5dd;--bg:#fff;--soft:#f2f4f7;--accent:#1849a9}
*{box-sizing:border-box}
body{margin:0;font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:var(--fg);background:var(--bg);padding:0 0 96px}
header,main{max-width:1500px;margin:0 auto;padding:16px 24px}
h1{font-size:24px;margin:8px 0}
h2{font-size:18px;margin:20px 0 8px;display:inline}
p{margin:4px 0}
.meta{color:var(--muted)}
.note{background:var(--soft);border-left:4px solid var(--accent);padding:8px 12px;margin:12px 0}
.counts{list-style:none;padding:0;display:flex;gap:16px;flex-wrap:wrap;margin:8px 0}
table{border-collapse:collapse;width:100%;margin:8px 0}
th,td{border:1px solid var(--line);padding:8px;vertical-align:top;text-align:left}
thead th{background:var(--soft);position:sticky;top:0;z-index:1}
.findings td.pick{width:44px;text-align:center}
.findings th.num{width:44px;text-align:center;font-weight:700}
.findings td.issue{width:30%}.findings td.fix{width:22%}.findings td.impact{width:16%}
.findings td.now{width:14%}.findings td.after{width:14%}
.title{font-weight:700}
.sev{display:inline-block;border-radius:4px;padding:0 6px;font-size:12px;font-weight:700;color:#fff;white-space:nowrap}
.sev-critical{background:#7a0019}.sev-high{background:#b42318}.sev-medium{background:#93370d}.sev-low{background:#175cd3}.sev-info{background:#475467}
.tag{display:inline-block;border:1px solid var(--line);border-radius:4px;padding:0 6px;font-size:12px;margin:2px 0}
.source,.muted{color:var(--muted);font-size:13px}
.label{font-weight:700;margin-top:8px}
pre{white-space:pre-wrap;word-break:break-word;background:var(--soft);padding:8px;border-radius:4px;font-size:12.5px;max-height:320px;overflow:auto}
code{font-size:12.5px;word-break:break-all}
details summary{cursor:pointer;color:var(--accent);margin-top:6px}
.dash{color:var(--muted);font-size:20px}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.shot{border:1px solid var(--line);padding:0;background:none;cursor:zoom-in;display:block}
.shot img{display:block;max-width:100%;height:auto}
input[type=checkbox]{width:24px;height:24px;cursor:pointer}
.review{color:#93370d;font-size:13px;font-weight:600}
:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
.toolbar{display:flex;gap:12px;flex-wrap:wrap;align-items:center;margin:8px 0}
.toolbar fieldset{border:1px solid var(--line);border-radius:6px;padding:4px 10px;display:flex;gap:10px;flex-wrap:wrap}
.toolbar button,.selbar button{font:inherit;padding:6px 12px;border:1px solid var(--accent);background:#fff;color:var(--accent);border-radius:6px;cursor:pointer}
.selbar button.primary{background:var(--accent);color:#fff}
.selbar button:disabled{opacity:.5;cursor:not-allowed}
.selbar{position:fixed;left:0;right:0;bottom:0;background:#fff;border-top:2px solid var(--accent);padding:10px 24px;display:flex;gap:12px;align-items:center;flex-wrap:wrap;box-shadow:0 -2px 8px rgba(16,24,40,.08)}
.selbar output{font:700 18px/1.2 ui-monospace,Consolas,monospace;min-width:4ch}
.coverage .numcell{text-align:right}
.state{font-weight:700}.state-skipped,.state-blocked,.state-not-connected{color:#93370d}
.status-fixed{color:#067647;font-weight:700}.status-partial,.status-not_fixed,.status-blocked{color:#b42318;font-weight:700}
ul.plain{padding-left:20px}
dialog{max-width:95vw;max-height:95vh;padding:0;border:0}dialog img{max-width:95vw;max-height:90vh;display:block}
dialog::backdrop{background:rgba(16,24,40,.7)}
[hidden]{display:none!important}
@media print{.selbar,.toolbar,.pick{display:none}thead th{position:static}body{padding:0}}
`

const SCRIPT = `
(() => {
  const boxes = Array.from(document.querySelectorAll('input.pick-box'));
  const out = document.getElementById('sel');
  const copy = document.getElementById('copy');
  const status = document.getElementById('copy-status');
  const picked = () => boxes.filter((b) => b.checked).map((b) => Number(b.value)).sort((a, b) => a - b);
  const render = () => {
    const nums = picked();
    if (out) out.textContent = nums.length ? nums.join(',') : 'none';
    if (copy) copy.disabled = nums.length === 0;
    const fallback = document.getElementById('copy-fallback');
    if (fallback) fallback.hidden = true;
    try { history.replaceState(null, '', nums.length ? '#pick=' + nums.join(',') : location.pathname + location.search); } catch (e) { /* file: URLs may refuse */ }
  };
  const fromHash = /#pick=([0-9,]+)/.exec(location.hash);
  if (fromHash) { const set = new Set(fromHash[1].split(',').map(Number)); boxes.forEach((b) => { b.checked = set.has(Number(b.value)); }); }
  boxes.forEach((b) => b.addEventListener('change', render));
  const visibleBoxes = () => boxes.filter((b) => !b.closest('tr').hidden);
  const all = document.getElementById('pick-shown');
  if (all) all.addEventListener('click', () => { visibleBoxes().forEach((b) => { b.checked = true; }); render(); });
  const clear = document.getElementById('pick-none');
  if (clear) clear.addEventListener('click', () => { boxes.forEach((b) => { b.checked = false; }); render(); });
  const filters = Array.from(document.querySelectorAll('input.sev-filter'));
  const applyFilters = () => {
    const on = new Set(filters.filter((f) => f.checked).map((f) => f.value));
    document.querySelectorAll('tbody tr[data-sev]').forEach((row) => { row.hidden = !on.has(row.dataset.sev); });
  };
  filters.forEach((f) => f.addEventListener('change', applyFilters));
  const say = (text) => { if (status) { status.textContent = text; setTimeout(() => { status.textContent = ''; }, 2500); } };
  if (copy) copy.addEventListener('click', async () => {
    const text = picked().join(',');
    try { await navigator.clipboard.writeText(text); say('Copied ' + text); return; } catch (e) { /* fall back below */ }
    const area = document.getElementById('copy-fallback');
    area.value = text; area.hidden = false; area.select();
    try { document.execCommand('copy'); say('Copied ' + text); } catch (e) { say('Select the numbers and copy them'); }
  });
  const dialog = document.getElementById('zoom');
  document.querySelectorAll('button.shot').forEach((button) => button.addEventListener('click', () => {
    const img = button.querySelector('img');
    dialog.querySelector('img').src = img.src;
    dialog.querySelector('img').alt = img.alt;
    dialog.showModal();
  }));
  if (dialog) dialog.addEventListener('click', () => dialog.close());
  render();
})();
`

const GLOSSARY = [
  ['CVE / GHSA', 'Public IDs for a known flaw in a published package (CVE from MITRE, GHSA from GitHub).'],
  ['CVSS', 'The industry 0–10 severity score published with an advisory. This report never invents one; findings without an advisory are rated with OWASP likelihood × impact.'],
  ['EPSS', 'The estimated chance (FIRST.org) that a CVE is exploited in the wild in the next 30 days.'],
  ['CISA KEV', 'The US government list of flaws known to be exploited by attackers right now.'],
  ['CWE', 'The standard name of a weakness type, such as CWE-79 for cross-site scripting.'],
  ['OWASP Top 10', 'The best-known list of the most important web application risk categories.'],
  ['XSS', 'Cross-site scripting: an attacker gets their script to run in another user’s browser session.'],
  ['CSP', 'Content-Security-Policy: a response header that tells the browser which scripts and resources a page may load.'],
  ['Severity', 'Critical, High, Medium, Low, Info. How bad it is if abused, after accounting for how this repo uses the code.'],
  ['Confidence', 'How sure the independent verifier is that the issue is real here (1–10). It does not change severity.'],
]

function page({ title, head, body, withSelection, runId }) {
  const styleHash = createHash('sha256').update(STYLE).digest('base64')
  const scriptHash = createHash('sha256').update(SCRIPT).digest('base64')
  const csp = `default-src 'none'; img-src data:; style-src 'sha256-${styleHash}'; script-src 'sha256-${scriptHash}'; base-uri 'none'; form-action 'none'`
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="referrer" content="no-referrer">
<title>${esc(title)}</title>
<style>${STYLE}</style>
</head>
<body>
${head}
<main>
${body}
</main>
${
  withSelection
    ? `<div class="selbar" role="region" aria-label="Your selection">
  <span>Selected:</span> <output id="sel" aria-live="polite">none</output>
  <button type="button" id="copy" class="primary" disabled>Copy numbers</button>
  <span id="copy-status" role="status" aria-live="polite"></span>
  <span class="muted">Paste the numbers in the chat to have those findings fixed.${runId ? ` Run: <code>${esc(runId)}</code>` : ''}</span>
  <textarea id="copy-fallback" aria-label="Selected numbers" rows="1" hidden readonly></textarea>
</div>`
    : ''
}
<dialog id="zoom" aria-label="Screenshot"><img alt=""></dialog>
<script>${SCRIPT}</script>
</body>
</html>`
}

function header(run, heading, extra) {
  const when = run.finished ?? run.started ?? new Date().toISOString()
  const scope = run.scope?.label ?? (run.scope?.paths?.length ? run.scope.paths.join(', ') : 'whole repository')
  return `<header>
<h1>${esc(heading)}</h1>
<p class="meta">${esc(run.repo ?? '')} · commit <code>${esc(String(run.commit ?? '').slice(0, 12))}</code>${run.dirty ? ' (with uncommitted changes)' : ''} · scope: ${esc(scope)} · ${esc(when.replace('T', ' ').slice(0, 16))}</p>
<p class="note">This report lists security weaknesses in your code. Keep it on your machine or inside your team; don't post it publicly.</p>
${extra ?? ''}
</header>`
}

function renderScan(runDir) {
  const data = readJson(join(runDir, 'findings.json'), 'findings.json')
  const run = data.run ?? {}
  const findings = [...(data.findings ?? [])].sort((a, b) => Number(a.n) - Number(b.n))
  const numbers = findings.map((finding) => Number(finding.n))
  if (new Set(numbers).size !== numbers.length || numbers.some((n) => !Number.isInteger(n) || n < 1)) fail('every finding needs a unique positive integer "n"')
  const how = `<ol class="plain"><li>Read each finding. <strong>Issue</strong> says what is wrong, <strong>Fix</strong> what would change, <strong>Impact</strong> how serious it is.</li>
<li>Tick the ones you want fixed. Your picks appear at the bottom of the page.</li>
<li>Click <strong>Copy numbers</strong> and paste them in the chat (for example <code>1,3,5</code>).</li></ol>`
  const toolbar = `<div class="toolbar">
<fieldset><legend>Show</legend>${SEVERITIES.map((severity) => `<label><input type="checkbox" class="sev-filter" value="${severity}" checked> ${SEVERITY_LABEL[severity]}</label>`).join('')}</fieldset>
<button type="button" id="pick-shown">Select all shown</button> <button type="button" id="pick-none">Clear selection</button>
</div>`
  const head = '<thead><tr><th scope="col">Pick</th><th scope="col">#</th><th scope="col">Issue</th><th scope="col">Fix</th><th scope="col">Impact</th><th scope="col">Screen now</th><th scope="col">After the fix</th></tr></thead>'
  const main = findings.filter((finding) => finding.kind !== 'hardening')
  const hardening = findings.filter((finding) => finding.kind === 'hardening')
  const table = main.length
    ? `<table class="findings"><caption class="sr">Findings, most severe first</caption>${head}
<tbody>${main.map((finding) => scanRow(runDir, finding)).join('\n')}</tbody></table>`
    : '<p class="note">No confirmed findings. Check "What was checked" below for what this scan covered and what it could not.</p>'
  const hardeningTable = hardening.length
    ? `<section aria-labelledby="hardening-h"><h2 id="hardening-h">Hardening notes (${hardening.length})</h2>
<p class="muted">Gaps in defence-in-depth with no attack path of their own. Worth fixing, but not urgent; tick them like any finding.</p>
<table class="findings"><caption class="sr">Hardening notes</caption>${head}<tbody>${hardening.map((finding) => scanRow(runDir, finding)).join('\n')}</tbody></table></section>`
    : ''
  const manual = listSection('manual-h', 'Needs a manual check', data.manual_checks, (item) => `<li><strong>${esc(item.title ?? '')}</strong>${item.file ? ` · <code>${esc(item.file)}${item.line ? `:${esc(item.line)}` : ''}</code>` : ''}<br>Open question: ${prose(item.open_fact ?? '')}${item.manual_test ? `<br>How to check: ${prose(item.manual_test)}` : ''}${(item.also ?? []).map((other) => `<br><span class="muted">Same root cause: ${esc(other.title ?? '')}${other.file ? ` · <code>${esc(other.file)}${other.line ? `:${esc(other.line)}` : ''}</code>` : ''}</span>`).join('')}</li>`)
  const trust = (run.trust ?? []).length ? `<details><summary>Trust assumptions this scan made (${run.trust.length})</summary><ul class="plain">${run.trust.map((line) => `<li>${prose(line)}</li>`).join('')}</ul></details>` : ''
  const rejected = listSection('rejected-h', 'Checked and rejected by the independent verifier', data.rejected, (item) => `<li><strong>${esc(item.title ?? '')}</strong>${item.file ? ` · <code>${esc(item.file)}${item.line ? `:${esc(item.line)}` : ''}</code>` : ''}<br><span class="muted">${prose(item.reason ?? '')}</span></li>`)
  const notAssessed = listSection('na-h', 'Not assessed', data.coverage?.not_assessed, (item) => `<li><strong>${esc(item.item ?? '')}</strong>: ${prose(item.reason ?? '')}</li>`)
  const limits = listSection('limits-h', 'Limits of this scan', run.limits, (item) => `<li>${prose(item)}</li>`)
  const glossary = listSection('glossary-h', 'Words used in this report', GLOSSARY, ([term, meaning]) => `<li><strong>${esc(term)}</strong>: ${esc(meaning)}</li>`)
  const html = page({
    title: `Security scan · ${run.repo ?? ''}`,
    head: header(run, 'Security scan', `${summaryCounts(main)}${how}${trust}`),
    body: `${findings.length ? toolbar : ''}<section aria-labelledby="findings-h"><h2 id="findings-h">Findings (${main.length})</h2>${table}</section>${hardeningTable}${manual}${coverageTable(run)}${rejected}${notAssessed}${limits}${glossary}`,
    withSelection: findings.length > 0,
    runId: run.id,
  })
  const out = join(runDir, 'report.html')
  writeFileSync(out, html)
  return out
}

function renderFix(runDir) {
  const data = readJson(join(runDir, 'findings.json'), 'findings.json')
  const fix = readJson(join(runDir, 'fix', 'results.json'), 'fix/results.json')
  const byNumber = new Map((data.findings ?? []).map((finding) => [Number(finding.n), finding]))
  const rows = (fix.results ?? [])
    .map((result) => {
      const finding = byNumber.get(Number(result.n)) ?? {}
      const severity = severityOf(finding)
      const status = STATUS_LABEL[result.status] ? result.status : 'not_fixed'
      return `<tr><th scope="row" class="num">${esc(result.n)}</th>
  <td><p class="title">${esc(finding.title ?? '')}</p><p class="tags">${badge(severity)}</p></td>
  <td><p class="status-${status}">${esc(STATUS_LABEL[status])}</p><p>${prose(result.summary ?? '')}</p>${result.reason ? `<p class="muted">${prose(result.reason)}</p>` : ''}</td>
  <td>${(result.files ?? []).length ? `<ul>${result.files.map((file) => `<li><code>${esc(file)}</code></li>`).join('')}</ul>` : dash('No files changed')}${result.tests ? `<p class="label">Tests</p><p>${prose(result.tests)}</p>` : ''}</td>
  <td>${result.before_shot ? shotCell(runDir, result.before_shot, `Before: ${finding.title ?? ''}`, 'No screenshot') : dash('No UI change')}</td>
  <td>${result.after_shot ? shotCell(runDir, result.after_shot, `After: ${finding.title ?? ''}`, 'No screenshot') : dash('No UI change')}</td>
  <td>${result.recheck ? `<details><summary>Re-check</summary><pre>${esc(result.recheck)}</pre></details>` : dash('Not re-checked')}</td></tr>`
    })
    .join('\n')
  const checks = (fix.checks ?? []).length
    ? `<section aria-labelledby="checks-h"><h2 id="checks-h">Repository checks</h2><table><thead><tr><th scope="col">Command</th><th scope="col">Before the fixes</th><th scope="col">After the fixes</th></tr></thead><tbody>${fix.checks
        .map((check) => `<tr><td><code>${esc(check.cmd)}</code></td><td>${esc(check.baseline ?? '')}</td><td>${esc(check.after ?? '')}</td></tr>`)
        .join('')}</tbody></table></section>`
    : ''
  const blocked = listSection('blocked-h', 'Blocked', fix.blocked, (item) => `<li>${prose(item)}</li>`)
  const html = page({
    title: `Security fixes · ${data.run?.repo ?? ''}`,
    head: header(data.run ?? {}, 'Security fixes', `<p>${esc((fix.results ?? []).filter((result) => result.status === 'fixed').length)} of ${esc((fix.results ?? []).length)} selected findings fixed.</p>`),
    body: `<section aria-labelledby="fixed-h"><h2 id="fixed-h">Selected findings</h2><table class="fixes"><thead><tr><th scope="col">#</th><th scope="col">Issue</th><th scope="col">Result</th><th scope="col">What changed</th><th scope="col">Before</th><th scope="col">After</th><th scope="col">Evidence</th></tr></thead><tbody>${rows}</tbody></table></section>${checks}${blocked}`,
    withSelection: false,
  })
  const out = join(runDir, 'fix-report.html')
  writeFileSync(out, html)
  return out
}

function openInBrowser(file) {
  const [command, args] =
    process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '""', `"${file}"`]]
      : process.platform === 'darwin'
        ? ['open', [file]]
        : ['xdg-open', [file]]
  const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: process.platform === 'win32' })
  child.unref()
}

const runArg = argValue('--run')
if (!runArg) fail('usage: node render-report.mjs --run <run-dir> [--mode scan|fix] [--open]')
const runDir = resolve(runArg)
const mode = argValue('--mode') ?? 'scan'
if (!['scan', 'fix'].includes(mode)) fail(`unknown --mode ${mode}`)
const out = mode === 'fix' ? renderFix(runDir) : renderScan(runDir)
console.log(`render-report: wrote ${out}`)
if (process.argv.includes('--open')) openInBrowser(out)
