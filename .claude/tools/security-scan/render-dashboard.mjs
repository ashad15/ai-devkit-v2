#!/usr/bin/env node
// render-dashboard.mjs: turns a /security-scan run folder into the self-contained HTML dashboard the
// user reads and writes remarks in (SECURITY-FINDINGS.md §13).
//
//   node .claude/tools/security-scan/render-dashboard.mjs --run <run-dir> [--open]
//
// Reads  <run>/findings.json (required) and, when present: fix/plan.json (classification, steps),
//        dashboard/wording.json, dashboard/items.json, dashboard/meta.json, fix/results.json and
//        remarks/<k>/results.json (later rounds win).
// Writes <run>/dashboard.html, and <run>/dashboard/rows-map.json (row number -> finding key),
//        which the remarks run uses to read the user's "N. title → remark" lines.
//
// The page quotes text that came from scanned code, so everything is escaped, bidi and zero-width
// characters are made visible, no link is generated, images are only jpg/png files inside the run
// folder, and a hash-based CSP blocks any script or style but the two this file writes. It opens
// from disk with no network. Remarks stay in the browser's localStorage until the user copies them.

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'

const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info']

// Status tags (§13.3). Owner first, then the rest; a tag not listed here still shows, unstyled.
const TAGS = {
  FE: 'Fixable in this repo',
  BE: 'Needs the backend repo, the platform, a dashboard console or another team',
  Both: 'Needs a change here and one outside this repo',
  'will-do': 'Fixed on the branch without asking, under the rule you approved at the gate',
  done: 'Fixed on the branch and proven by the validator',
  partial: 'Fixed in the repo; a person, another team or the next tool scan finishes it',
  'not-fixed': 'Tried, but it could not be fixed safely in this run (restored)',
  'needs-your-ok': 'A fix exists but could change behaviour: waits for your remark',
  blocker: 'Must be closed before release (actively exploited, or it blocks a merge)',
  dismiss: 'Not a risk here: close it in the dashboard tool with the evidence under Issue › Technical',
  'your-decision': 'You decided this one',
  rescan: 'Closed in code; the dashboard tool drops the row at its next scan of the default branch',
  'no-fix-yet': 'No fixed version exists upstream yet',
  'info-only': 'Checked; not a real risk here. Listed so you can see it was looked at',
}
const STATUS_LINE = {
  done: 'Fixed on the branch and checked by the validator.',
  partial: 'Partly fixed; the rest needs a person, another team or a tool re-scan.',
  'not-fixed': 'Tried, but it could not be fixed safely in this run.',
  'will-do': 'I fix this on the branch myself (your gate rule covers it).',
  'needs-your-ok': 'Waits for your OK: the fix could change how something works.',
  dismiss: 'Close it by dismissing the row in the dashboard tool, with the evidence under Issue › Technical.',
  blocker: 'Must be closed before release.',
  'no-fix-yet': 'No fixed version exists upstream yet.',
  'info-only': 'No action needed: checked, not a risk here.',
}
const OWNER_LINE = {
  FE: 'Owner: this repo.',
  BE: 'Owner: outside this repo (backend, platform, dashboard console or another team).',
  Both: 'Owner: this repo plus a step outside it.',
}
const RESULT_TAG = { fixed: 'done', partial: 'partial', not_fixed: 'not-fixed', blocked: 'not-fixed' }
const RESULT_WORD = { fixed: 'Fixed', partial: 'Partly fixed', not_fixed: 'Not fixed (restored)', blocked: 'Blocked' }

function argValue(name) {
  const at = process.argv.indexOf(name)
  return at >= 0 ? process.argv[at + 1] : undefined
}

function fail(message) {
  console.error(`render-dashboard: ${message}`)
  process.exit(1)
}

/** Terminal escapes are dropped; bidi overrides and zero-width characters become visible code points ("Trojan Source"). */
const clean = (value) =>
  String(value ?? '')
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\u061c\ufeff]/g, (char) => `[U+${char.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}]`)

const esc = (value) =>
  clean(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])

/** Light markup for model-written cells: `code`, **bold**, "- " bullets, blank-line paragraphs, ``` blocks. Never links or HTML. */
function fmt(text) {
  if (text == null || text === '') return ''
  const source = Array.isArray(text) ? text.map((line) => `- ${line}`).join('\n') : String(text)
  const inline = (line) =>
    esc(line)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  return source
    .split('```')
    .map((block, index) => {
      if (index % 2) return `<pre>${esc(block.replace(/^[a-z]*\n/, ''))}</pre>`
      return block
        .split(/\n\s*\n/)
        .map((paragraph) => {
          const lines = paragraph.split('\n').filter((line) => line.trim())
          if (!lines.length) return ''
          if (lines.every((line) => /^\s*[-•]\s+/.test(line))) return `<ul>${lines.map((line) => `<li>${inline(line.replace(/^\s*[-•]\s+/, ''))}</li>`).join('')}</ul>`
          return `<p>${lines.map(inline).join('<br>')}</p>`
        })
        .join('')
    })
    .join('')
}

const parts = (...texts) => texts.filter(Boolean).join('\n\n')
const labelled = (label, text) => (text ? `**${label}:**\n\n${text}` : '')

function readJson(path, what, required) {
  if (!existsSync(path)) {
    if (required) fail(`${what} not found: ${path}`)
    return null
  }
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    fail(`${what} is not valid JSON (${path}): ${error.message}`)
  }
}

const runArg = argValue('--run')
if (!runArg) fail('usage: node render-dashboard.mjs --run <run-dir> [--open]')
const runDir = resolve(runArg)

const data = readJson(join(runDir, 'findings.json'), 'findings.json', true)
const run = data.run ?? {}
const plan = readJson(join(runDir, 'fix', 'plan.json'), 'fix/plan.json') ?? {}
const wording = readJson(join(runDir, 'dashboard', 'wording.json'), 'dashboard/wording.json') ?? {}
const items = readJson(join(runDir, 'dashboard', 'items.json'), 'dashboard/items.json')?.items ?? []
const meta = readJson(join(runDir, 'dashboard', 'meta.json'), 'dashboard/meta.json') ?? {}
const fixResults = readJson(join(runDir, 'fix', 'results.json'), 'fix/results.json')?.results ?? []
const remarksDir = join(runDir, 'remarks')
const remarkRounds = existsSync(remarksDir)
  ? readdirSync(remarksDir)
      .filter((dir) => existsSync(join(remarksDir, dir, 'results.json')))
      .sort((a, b) => Number(a) - Number(b) || a.localeCompare(b))
      .map((dir) => ({ round: dir, results: readJson(join(remarksDir, dir, 'results.json'), `remarks/${dir}/results.json`)?.results ?? [] }))
  : []

// ---- images: only jpg/png inside the run folder, each embedded once ---------------------------------------
const images = new Map()
function imageKey(file) {
  if (!file) return null
  const path = isAbsolute(file) ? resolve(file) : resolve(runDir, file)
  const inside = relative(runDir, path)
  if (!inside || inside.startsWith('..') || isAbsolute(inside)) return null
  const type = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' }[extname(path).toLowerCase()]
  if (!type || !existsSync(path)) return null
  const key = inside.split('\\').join('/')
  if (!images.has(key)) images.set(key, `data:${type};base64,${readFileSync(path).toString('base64')}`)
  return key
}

// ---- lookups --------------------------------------------------------------------------------------------------
const keyOf = (value) => String(value ?? '')
const classification = new Map()
for (const entry of plan.classification ?? []) {
  if (entry.id) classification.set(keyOf(entry.id), entry)
  if (entry.n != null) classification.set(`#${keyOf(entry.n)}`, entry)
}
const itemsByRef = new Map(items.map((item) => [item.ref, item]))
const stepsByKey = new Map()
for (const group of plan.groups ?? [])
  for (const step of group.steps ?? []) {
    const key = keyOf(step.finding)
    stepsByKey.set(key, [...(stepsByKey.get(key) ?? []), { ...step, group: group.id }])
  }
const fixByKey = new Map(fixResults.map((result) => [keyOf(result.n), result]))
// Twins fold into the first entry that names them, so two entries naming each other keep one row.
const folded = new Set()
for (const entry of plan.classification ?? []) {
  if (folded.has(keyOf(entry.id))) continue
  for (const twin of entry.twins ?? []) if (keyOf(twin) !== keyOf(entry.id)) folded.add(keyOf(twin))
}
const findingsById = new Map((data.findings ?? []).map((finding) => [keyOf(finding.id), finding]))

const isMirror = (finding) => /rule mirror/i.test(finding.source_tool ?? '')
const friendlySource = (finding) => {
  const tool = finding.source_tool ?? ''
  if (!tool || /^AI review$/i.test(tool)) return `Our ${finding.scan ?? 'code'} review`
  if (isMirror(finding)) return `${tool.replace(/\s*rule mirror/i, '')} rule (predicted)`
  if (/^secrets-sweep/.test(tool)) return 'Secrets sweep'
  if (/^probe$/i.test(tool)) return 'Header probe'
  return tool
}

function severityOf(finding) {
  const level = String(finding.severity ?? '').toLowerCase()
  return SEVERITIES.includes(level) ? level : 'info'
}

/** Status tags after the outcomes: a result replaces will-do / needs-your-ok with done, partial or not-fixed. */
function tagsFor(planned, latest, onDashboard) {
  let tags = [...new Set(planned)]
  const outcome = RESULT_TAG[latest?.status]
  if (outcome) {
    tags = [outcome, ...tags.filter((tag) => !['will-do', 'needs-your-ok', 'done', 'partial', 'not-fixed'].includes(tag))]
    if (outcome === 'done' && onDashboard && !tags.includes('rescan')) tags.push('rescan')
  }
  return tags
}

function statusLine(tags, owner) {
  const first = Object.keys(STATUS_LINE).find((tag) => tags.includes(tag))
  return [first ? STATUS_LINE[first] : '', tags.includes('rescan') ? 'The dashboard tool drops the row at its next scan of the default branch after merge.' : '', OWNER_LINE[owner] ?? '']
    .filter(Boolean)
    .join(' ')
}

const branchText = meta.branch ? ` on branch \`${meta.branch}\`` : ''
function resultPlain(result, word = 'Result') {
  if (!result) return ''
  return `**${word}:** ${RESULT_WORD[result.status] ?? result.status}${branchText}${result.commit ? ` (commit \`${String(result.commit).slice(0, 7)}\`)` : ''}. ${result.summary ?? ''}`.trim()
}
function resultTech(result) {
  if (!result) return ''
  return parts(
    (result.files ?? []).length ? `Files: ${result.files.map((file) => `\`${file}\``).join(', ')}` : '',
    result.tests ? `Test: ${result.tests}` : '',
    result.recheck ? `Re-check: ${result.recheck}` : '',
    result.reason ?? '',
  )
}

function placeText(place) {
  if (!place?.file) return ''
  return `\`${place.file}${place.line ? `:${place.line}` : ''}\`${place.symbol ? ` · ${place.symbol}` : ''}`
}

/** Fallback technical text when the writer gave none: the evidence, the place and the rating. */
function fallbackIssueTech(finding) {
  const places = [finding.location, ...(finding.locations ?? [])].filter((place) => place?.file).slice(0, 12)
  return parts(places.length ? places.map((place) => `- ${placeText(place)}`).join('\n') : '', finding.evidence ? `\`\`\`\n${finding.evidence}\n\`\`\`` : '')
}
function fallbackSeverityTech(finding) {
  const rating = finding.rating ?? {}
  const verification = finding.verification ?? {}
  return [
    rating.method ? `- Method \`${rating.method}\`${rating.cvss?.vector ? `: \`${rating.cvss.vector}\`` : ''}` : '',
    ...(rating.modifiers ?? []).map((modifier) => `- ${modifier.name} ${Number(modifier.delta) > 0 ? '+' : ''}${modifier.delta}: ${modifier.evidence ?? ''}`),
    verification.verdict ? `- Verification: ${verification.verdict}${verification.confidence ? `, confidence ${verification.confidence}/10` : ''}` : '',
  ]
    .filter(Boolean)
    .join('\n')
}
function fallbackTypeTech(finding) {
  const labels = finding.labels ?? {}
  const ids = ['cve', 'ghsa', 'cwe', 'owasp'].flatMap((key) => [].concat(labels[key] ?? []))
  return [finding.category ? `- \`${finding.category}\`${finding.check_id ? ` · ${finding.check_id}` : ''}` : '', ids.length ? `- ${ids.join(' · ')}` : ''].filter(Boolean).join('\n')
}

// ---- rows -------------------------------------------------------------------------------------------------------
function rowFor(finding, key, section) {
  const words = wording[keyOf(finding.id)] ?? wording[key] ?? {}
  const entry = classification.get(keyOf(finding.id)) ?? classification.get(`#${key}`) ?? {}
  const refs = [...new Set([...[].concat(finding.dashboard_ref ?? []), ...(entry.dashboard_refs ?? [])])]
  const refItems = refs.map((ref) => itemsByRef.get(ref)).filter(Boolean)
  // A screenshot item: copied from the user's screenshots, or mapped to one that items.json lists.
  const fromScreenshot = Boolean(finding.dashboard_ref) || refItems.length > 0
  const onDashboard = fromScreenshot || isMirror(finding)
  const remarkResults = remarkRounds.flatMap((round) => round.results.filter((result) => keyOf(result.n) === key).map((result) => ({ ...result, round: round.round })))
  const latest = remarkResults.at(-1) ?? fixByKey.get(key)
  const planned = entry.tags ?? []
  const tags = tagsFor(planned, latest, onDashboard)
  const owner = entry.owner
  const twins = (entry.twins ?? []).map((id) => findingsById.get(keyOf(id))).filter(Boolean)
  const manual = finding.kind === 'manual'
  const severity = manual ? 'info' : severityOf(finding)
  const dashboardLevel = manual
    ? 'unrated until checked'
    : refItems.length
      ? [...new Set(refItems.map((item) => `${item.tool}: ${item.level}`))].join(' · ')
      : finding.dashboard_level
        ? `${friendlySource(finding).replace(/ rule \(predicted\)$/, '')} would show: ${finding.dashboard_level}`
        : ''
  const shotPlain =
    words.shot?.plain ??
    (refItems.length
      ? refItems.map((item) => `${item.tool}${item.panel ? ` › ${item.panel}` : ''} (${item.ref})`).join('; ')
      : isMirror(finding)
        ? 'Likely one of the rows the dashboard hides: same rule family as the visible ones.'
        : `Not on a dashboard: found by our ${finding.scan ?? 'code'} review.`)
  const twinTech = twins
    .map((twin) => {
      const twinWords = wording[keyOf(twin.id)] ?? {}
      return labelled(`Also covers \`${twin.id}\``, parts(twinWords.issue?.tech, twinWords.fix?.tech) || fallbackIssueTech(twin))
    })
    .filter(Boolean)
    .join('\n\n')
  const stepsTech = (stepsByKey.get(key) ?? [])
    .map((step) => `**Planned change (${step.group}):** ${step.change}${step.test ? `\n**Test:** ${step.test}` : ''}`)
    .join('\n\n')
  const suggested = planned.includes('will-do') ? '' : words.fix?.plain ?? finding.plain?.fix ?? ''
  return {
    key,
    id: finding.id,
    section,
    refs,
    fromScreenshot,
    title: finding.title ?? finding.id,
    short: words.short ?? String(finding.title ?? finding.id).slice(0, 50),
    severity,
    dashboardLevel,
    sources: [...new Set([...refItems.map((item) => item.tool), friendlySource(finding)])],
    tags: owner ? [owner, ...tags] : tags,
    typePlain: words.type?.plain ?? String(finding.category ?? '').replace(/_/g, ' '),
    severityPlain: words.severity?.plain ?? '',
    statusPlain: entry.status_plain_override ?? statusLine(tags, owner),
    impactPlain: words.impact?.plain ?? finding.plain?.impact ?? '',
    shotPlain,
    shots: refItems.filter((item) => imageKey(item.image)).map((item) => ({ key: imageKey(item.image), crop: Array.isArray(item.crop) && item.crop.length === 4 ? item.crop.map(Number) : null, alt: `${item.tool} ${item.ref}: ${item.title ?? finding.title ?? ''}` })),
    issuePlain: words.issue?.plain ?? finding.plain?.issue ?? '',
    issueTech: parts(
      words.issue?.tech ?? fallbackIssueTech(finding),
      labelled('Type', words.type?.tech ?? fallbackTypeTech(finding)),
      labelled('Severity', words.severity?.tech ?? fallbackSeverityTech(finding)),
      labelled('Impact', words.impact?.tech),
      labelled('Where it shows', words.shot?.tech),
      twinTech,
      `Finding \`${finding.id}\`${twins.length ? ` (+ ${twins.map((twin) => `\`${twin.id}\``).join(', ')})` : ''}${finding.scan ? ` · scan ${finding.scan}` : ''}${finding.fingerprint ? ` · fingerprint \`${String(finding.fingerprint).slice(0, 14)}\`` : ''}`,
    ),
    fixPlain: parts(
      entry.status_plain ? `**Plan:** ${entry.status_plain}` : '',
      suggested ? labelled(manual ? 'Manual test' : 'Suggested fix', suggested) : '',
      resultPlain(fixByKey.get(key)),
      ...remarkResults.map((result) => parts(`**Your remark (round ${result.round}):** ${result.remark ?? ''}`, resultPlain(result, 'Outcome'))),
    ),
    fixTech: parts(
      stepsTech,
      resultTech(fixByKey.get(key)),
      ...remarkResults.map((result) => resultTech(result)),
      entry.status_tech ?? '',
      entry.group ? `Fix group: \`${entry.group}\`` : '',
      labelled(planned.includes('will-do') ? 'Scanner and verifier notes (alternatives considered)' : 'Scanner and verifier notes', words.fix?.tech ?? parts(finding.fix?.technical, (finding.fix?.files ?? []).length ? `Files: ${finding.fix.files.map((file) => `\`${file}\``).join(', ')}` : '')),
    ),
  }
}

const SECTIONS = [
  ['Your dashboard items', 'every item from your screenshots, with our analysis', (finding, row) => row.fromScreenshot],
  ['Real risks found by our scan', 'confirmed by independent verifiers', (finding) => finding.kind === 'finding' && severityOf(finding) !== 'info' && !isMirror(finding)],
  ['Hardening notes', 'real gaps with no attack path of their own today', (finding) => finding.kind === 'hardening'],
  ['Likely hidden dashboard rows', 'places where the dashboard tool’s rules fire; not exploitable, but they keep the dashboard red', (finding) => isMirror(finding)],
  ['Needs a manual check', 'one fact only running it, or a setting outside this repo, can settle', (finding) => finding.kind === 'manual'],
  ['Checked: not a risk here', 'real facts, not exploitable in this app', () => true],
]

const candidates = [
  ...(data.findings ?? []).filter((finding) => !folded.has(keyOf(finding.id))).map((finding) => ({ finding, key: keyOf(finding.n ?? finding.id) })),
  ...(data.manual_checks ?? []).map((check, index) => ({
    key: `M${index + 1}`,
    finding: {
      id: `M${index + 1}`,
      kind: 'manual',
      title: check.title,
      scan: check.scan,
      plain: { issue: check.open_fact, fix: check.manual_test },
      location: { file: check.file, line: check.line },
    },
  })),
]
const rows = []
const used = new Set()
for (const [section, note, belongs] of SECTIONS) {
  for (const { finding, key } of candidates) {
    if (used.has(key)) continue
    const row = rowFor(finding, key, section)
    if (!belongs(finding, row)) continue
    used.add(key)
    rows.push({ ...row, sectionNote: note })
  }
}
rows.forEach((row, index) => (row.n = index + 1))

// ---- HTML ---------------------------------------------------------------------------------------------------------
function tagChip(tag) {
  return `<span class="tag t-${esc(tag.replace(/[^a-z0-9]+/gi, '-').toLowerCase())}" title="${esc(TAGS[tag] ?? tag)}">${esc(tag)}</span>`
}

/** Issue and Fix are the only cells with accordions: Plain open, Technical closed. */
const accordion = (plain, tech) =>
  `<details class="plain" open><summary>Plain</summary><div>${fmt(plain) || '<p class="muted">—</p>'}</div></details>${tech ? `<details class="tech"><summary>Technical</summary><div>${fmt(tech)}</div></details>` : ''}`

function shotCell(row) {
  const thumbs = row.shots
    .map(
      (shot) =>
        `<button class="thumb" type="button" aria-label="Enlarge: ${esc(shot.alt)}"><span class="crop"><img data-img="${esc(shot.key)}"${shot.crop ? ` data-crop="${shot.crop.map((value) => esc(value)).join(',')}"` : ''} alt="${esc(shot.alt)}"></span></button>`,
    )
    .join('')
  return `${thumbs ? `<div class="thumbs">${thumbs}</div>` : ''}${fmt(row.shotPlain)}`
}

function rowHtml(row) {
  return `<tr id="row-${row.n}" data-sev="${row.severity}" data-tags="${esc(row.tags.join(' '))}">
<td class="num">${row.n}<div class="ref">${esc([row.id, ...row.refs].join(' · '))}</div></td>
<td><div class="title">${esc(row.title)}</div><div class="srcs">${row.sources.map((source) => `<span class="src">${esc(source)}</span>`).join('')}</div>${fmt(row.typePlain)}</td>
<td><div><span class="sev s-${row.severity}">${row.severity}</span></div>${row.dashboardLevel ? `<div><span class="src">${esc(row.dashboardLevel)}</span></div>` : ''}${fmt(row.severityPlain)}</td>
<td><div class="tags">${row.tags.map(tagChip).join('')}</div>${fmt(row.statusPlain)}</td>
<td class="issue">${accordion(row.issuePlain, row.issueTech)}</td>
<td class="fix">${accordion(row.fixPlain, row.fixTech)}</td>
<td>${fmt(row.impactPlain) || '<p class="muted">—</p>'}</td>
<td>${shotCell(row)}</td>
<td class="remark"><textarea data-n="${row.n}" data-title="${esc(row.short)}" placeholder="Your remark…" aria-label="Remark for row ${row.n}: ${esc(row.short)}"></textarea></td>
</tr>`
}

const count = (test) => rows.filter(test).length
const sevCounts = SEVERITIES.map((severity) => [severity, count((row) => row.severity === severity)])
const tagCounts = [...new Set(rows.flatMap((row) => row.tags))].map((tag) => [tag, count((row) => row.tags.includes(tag))]).sort((a, b) => Object.keys(TAGS).indexOf(a[0]) - Object.keys(TAGS).indexOf(b[0]))
const when = String(run.finished ?? run.started ?? new Date().toISOString()).replace('T', ' ').slice(0, 16)
const title = meta.title ?? `Security dashboard · ${run.repo ?? ''}`
const subtitle =
  meta.subtitle ??
  `Scan of \`${String(run.commit ?? '').slice(0, 7)}\`${run.dirty ? ' (with uncommitted changes)' : ''} · ${when}${branchText} · ${(data.findings ?? []).length} confirmed, ${(data.manual_checks ?? []).length} manual checks, ${(data.rejected ?? []).length} checked and rejected`

const DEFAULT_HOWTO = {
  deps: ['Dependencies (OSS)', 'Checks every open-source package against the GitHub Advisory Database (what `npm audit` and Dependabot use), OSV, EPSS and the US government’s known-exploited list (KEV).'],
  secrets: ['Secrets', 'Looks for passwords, keys and tokens in files, build output and the whole git history. Values are never shown.'],
  code: ['Code review (SAST)', 'Reads the source for unsafe patterns and follows each value back to where it comes from, like CodeQL or Semgrep would.'],
  ai: ['AI assistant', 'Checks what the built-in assistant can see, render and do, against the OWASP lists for AI apps.'],
  infra: ['Infra and CI', 'Reads the Dockerfile, deploy config and GitHub workflows for risky settings.'],
  web: ['How the app is served', 'Checks the security headers, CSP and cookies of a local production build.'],
  wiz: ['Wiz', 'What Wiz itself reports for the repository, read through its connector.'],
}
const howto = meta.howto ?? (run.scans ?? []).filter((scan) => DEFAULT_HOWTO[scan.id] && scan.status !== 'not-requested').map((scan) => ({ name: DEFAULT_HOWTO[scan.id][0], text: DEFAULT_HOWTO[scan.id][1] }))
const coverage = (run.scans ?? []).map((scan) => `- **${scan.name ?? scan.id}**: ${scan.status ?? 'ran'}${scan.method ? ` · ${scan.method}` : ''} · ${scan.confirmed ?? 0} confirmed, ${scan.rejected ?? 0} rejected${scan.note ? ` · ${scan.note}` : ''}`).join('\n')
const rejected = (data.rejected ?? []).map((item) => `- **${item.title ?? ''}** (${item.scan ?? ''}${item.file ? `, \`${item.file}${item.line ? `:${item.line}` : ''}\`` : ''}): ${item.reason ?? ''}${item.exclusion ? ` [${item.exclusion}]` : ''}`).join('\n')
const notAssessed = (data.coverage?.not_assessed ?? []).map((item) => `- **${item.item ?? ''}**: ${item.reason ?? ''}`).join('\n')
const extra = [
  ...(meta.sections ?? []).map((section) => [section.title, section.text]),
  ['What was checked', coverage],
  [`Checked and rejected (${(data.rejected ?? []).length})`, rejected],
  ['Not assessed', notAssessed],
  ['Limits of this review', (run.limits ?? []).map((line) => `- ${line}`).join('\n')],
].filter(([, text]) => text)

const STYLE = `
:root{--ink:#1d2330;--muted:#5d6678;--line:#d9dde5;--bg:#f6f7f9;--card:#fff;--accent:#cc0000;--crit:#7a0010;--high:#c62828;--med:#b26a00;--low:#2e6db4;--info:#5d6678}
*{box-sizing:border-box}
body{margin:0;font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:var(--ink);background:var(--bg)}
header{padding:20px 28px 8px;background:var(--card);border-bottom:1px solid var(--line)}
h1{margin:0 0 4px;font-size:22px}
.sub{color:var(--muted);margin:0 0 6px}
.warn{color:var(--muted);font-size:12px;margin:0 0 10px}
.kpis{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0 12px}
.kpi{border:1px solid var(--line);border-radius:8px;padding:6px 10px;background:#fff;min-width:84px}
.kpi b{display:block;font-size:18px}
.kpi span{color:var(--muted);font-size:12px}
.bar{position:sticky;top:0;z-index:5;display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:10px 28px;background:#fff;border-bottom:1px solid var(--line)}
.bar button,.bar select,.bar input{font:inherit;padding:6px 10px;border:1px solid var(--line);border-radius:6px;background:#fff;cursor:pointer}
.bar input{cursor:text;min-width:220px}
.bar .primary{background:var(--accent);border-color:var(--accent);color:#fff;font-weight:600}
.bar .note{color:var(--muted);font-size:12px}
main{padding:16px 28px 60px}
details.box{background:#fff;border:1px solid var(--line);border-radius:8px;padding:10px 14px;margin-bottom:14px}
details.box>summary{font-weight:600;cursor:pointer;font-size:14px;text-transform:none;letter-spacing:0;color:var(--ink)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:10px;margin-top:10px}
.grid div{border:1px solid var(--line);border-radius:6px;padding:8px 10px}
table{width:100%;border-collapse:separate;border-spacing:0;background:#fff;border:1px solid var(--line);border-radius:8px;table-layout:fixed}
th,td{border-bottom:1px solid var(--line);vertical-align:top;padding:8px;text-align:left}
th{position:sticky;top:var(--bar-h,53px);background:#eef0f4;font-size:12px;text-transform:uppercase;letter-spacing:.03em;z-index:2}
td{font-size:13px;overflow-wrap:anywhere}
col.c-num{width:56px}col.c-type{width:11%}col.c-sev{width:8%}col.c-status{width:10%}col.c-issue{width:18%}col.c-fix{width:18%}col.c-impact{width:10%}col.c-shot{width:12%}col.c-remark{width:11%}
th.c-issue,th.c-fix{background:#e4e8f0}
td.issue{border-left:2px solid #c9d1e0}td.fix{border-right:2px solid #c9d1e0}
.num{font-weight:700;font-size:15px}
.ref{font-weight:400;font-size:11px;color:var(--muted);margin-top:2px}
.title{font-weight:600;margin-bottom:4px}
td p{margin:4px 0}td ul{margin:4px 0;padding-left:18px}
details{margin:0 0 4px}
details summary{cursor:pointer;font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);user-select:none}
details.tech summary{color:#3b4a6b}
details.tech>div{background:#f4f6fa;border-left:3px solid #9aa7c2;padding:6px 8px;margin-top:4px;border-radius:0 4px 4px 0}
code{font:12px/1.4 ui-monospace,SFMono-Regular,Consolas,monospace;background:#eef0f4;padding:1px 4px;border-radius:3px}
pre{font:11.5px/1.4 ui-monospace,SFMono-Regular,Consolas,monospace;background:#1e2433;color:#e6e9ef;padding:8px;border-radius:4px;overflow:auto;white-space:pre-wrap}
.sev{display:inline-block;padding:2px 8px;border-radius:10px;color:#fff;font-weight:700;font-size:11px;text-transform:uppercase}
.s-critical{background:var(--crit)}.s-high{background:var(--high)}.s-medium{background:var(--med)}.s-low{background:var(--low)}.s-info{background:var(--info)}
.src{display:inline-block;font-size:11px;border:1px solid var(--line);border-radius:10px;padding:1px 7px;margin:2px 4px 2px 0;background:#fafbfc;color:var(--muted)}
.tags{display:flex;flex-wrap:wrap;gap:4px;margin-bottom:4px}
.tag{display:inline-block;font-size:11px;font-weight:700;padding:2px 8px;border-radius:10px;border:1px solid #d9dde5;background:#f6f7f9;color:#3b4252;cursor:help}
.t-fe{background:#e3f0ff;color:#0b4f9c;border-color:#b6d4fb}
.t-be{background:#f3e8ff;color:#5b2296;border-color:#dcc5f7}
.t-both{background:#fff1e0;color:#8a4b00;border-color:#f6d2a3}
.t-will-do{background:#0d7a3e;color:#fff;border-color:#0d7a3e}
.t-done{background:#e5f6ec;color:#0d7a3e;border-color:#9fd9b6}
.t-partial{background:#fff1e0;color:#8a4b00;border-color:#f6d2a3}
.t-not-fixed{background:#f8e5e5;color:#8b1f1f;border-color:#eab4b4}
.t-needs-your-ok{background:#fff6d6;color:#7a5a00;border-color:#f1d77a}
.t-blocker{background:#c62828;color:#fff;border-color:#c62828}
.t-dismiss{background:#eceff3;color:#3b4252;border-color:#c8ced8}
.t-your-decision{background:#fde7ef;color:#9b1747;border-color:#f3b6cc}
.t-rescan{background:#e8f4f8;color:#155e75;border-color:#b5dcea}
.t-no-fix-yet{background:#f8e5e5;color:#8b1f1f;border-color:#eab4b4}
.t-info-only{background:#f1f2f4;color:#5d6678;border-color:#d9dde5}
.thumbs{display:flex;flex-direction:column;gap:6px;margin-bottom:4px}
.thumb{padding:0;border:1px solid var(--line);border-radius:4px;background:#fff;cursor:zoom-in;display:block;width:100%}
.crop{display:block;overflow:hidden;border-radius:4px}
.crop img{display:block;width:100%;height:auto}
.remark textarea{width:100%;min-height:120px;font:inherit;font-size:13px;border:1px solid var(--line);border-radius:6px;padding:6px;resize:vertical}
.remark textarea:not(:placeholder-shown){border-color:#0d7a3e;background:#f6fcf8}
.muted{color:var(--muted)}
tr.hidden{display:none}
tr.section td{background:#1d2330;color:#fff;font-size:13px;padding:8px 10px}
tr.section .muted{color:#c9cfdb}
#lightbox{position:fixed;inset:0;background:rgba(10,14,22,.85);display:none;align-items:center;justify-content:center;z-index:50;cursor:zoom-out;padding:24px}
#lightbox.open{display:flex}
#lightbox img{max-width:96vw;max-height:94vh;border-radius:6px;background:#fff}
#toast{position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:#1d2330;color:#fff;padding:8px 14px;border-radius:6px;display:none;z-index:60}
#toast.open{display:block}
section.extra{margin-top:22px;background:#fff;border:1px solid var(--line);border-radius:8px;padding:12px 16px}
section.extra h2{font-size:16px;margin:0 0 8px}
:focus-visible{outline:3px solid #1849a9;outline-offset:2px}
@media print{.bar,.remark textarea{display:none}th{position:static}}
`

const SCRIPT = String.raw`
(function () {
  var root = document.documentElement;
  var bar = document.querySelector('.bar');
  function fitBar() { root.style.setProperty('--bar-h', bar.offsetHeight + 'px'); }
  fitBar();
  window.addEventListener('resize', fitBar);

  var imgs = {};
  try { imgs = JSON.parse(document.getElementById('imgs').textContent || '{}'); } catch (e) { imgs = {}; }
  Array.prototype.forEach.call(document.querySelectorAll('img[data-img]'), function (img) {
    var crop = (img.getAttribute('data-crop') || '').split(',').map(Number);
    if (crop.length === 4 && crop.every(isFinite) && crop[2] > 0 && crop[3] > 0) {
      img.parentElement.style.aspectRatio = crop[2] + ' / ' + crop[3];
      img.addEventListener('load', function () {
        img.style.maxWidth = 'none';
        img.style.width = (img.naturalWidth / crop[2] * 100) + '%';
        img.style.marginLeft = (-crop[0] / crop[2] * 100) + '%';
        img.style.marginTop = (-crop[1] / crop[2] * 100) + '%';
      });
    }
    img.src = imgs[img.getAttribute('data-img')] || '';
  });

  var KEY = 'security-remarks:' + document.body.getAttribute('data-run');
  var store = {};
  try { store = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { store = {}; }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(store)); } catch (e) { /* storage refused: remarks live until the tab closes */ } }
  var areas = Array.prototype.slice.call(document.querySelectorAll('.remark textarea'));
  areas.forEach(function (area) {
    var n = area.getAttribute('data-n');
    if (store[n]) area.value = store[n];
    area.addEventListener('input', function () {
      if (area.value.trim()) store[n] = area.value; else delete store[n];
      save();
    });
  });

  var toastEl = document.getElementById('toast');
  function toast(message) {
    toastEl.textContent = message;
    toastEl.classList.add('open');
    setTimeout(function () { toastEl.classList.remove('open'); }, 2200);
  }
  document.getElementById('copy').addEventListener('click', function () {
    var lines = areas.filter(function (area) { return area.value.trim(); }).map(function (area) {
      return area.getAttribute('data-n') + '. ' + area.getAttribute('data-title') + ' → ' + area.value.trim().replace(/\s*\n\s*/g, ' / ');
    });
    if (!lines.length) { toast('No remarks yet'); return; }
    var text = lines.join('\n');
    var fallback = function () {
      var ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); toast('Copied ' + lines.length + ' remark(s)'); } catch (e) { toast('Copy refused: select the text and copy it'); }
      ta.remove();
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast('Copied ' + lines.length + ' remark(s)'); }, fallback);
    } else {
      fallback();
    }
  });
  document.getElementById('clear').addEventListener('click', function () {
    if (!confirm('Clear every remark on this page?')) return;
    store = {};
    try { localStorage.removeItem(KEY); } catch (e) { /* nothing stored */ }
    areas.forEach(function (area) { area.value = ''; });
  });

  function filter() {
    var q = document.getElementById('q').value.toLowerCase();
    var sev = document.getElementById('fsev').value;
    var tag = document.getElementById('ftag').value;
    Array.prototype.forEach.call(document.querySelectorAll('tbody tr:not(.section)'), function (tr) {
      var ok = (!sev || tr.getAttribute('data-sev') === sev) &&
        (!tag || (' ' + tr.getAttribute('data-tags') + ' ').indexOf(' ' + tag + ' ') >= 0) &&
        (!q || tr.textContent.toLowerCase().indexOf(q) >= 0);
      tr.classList.toggle('hidden', !ok);
    });
  }
  ['q', 'fsev', 'ftag'].forEach(function (id) { document.getElementById(id).addEventListener('input', filter); });
  function setTech(open) { Array.prototype.forEach.call(document.querySelectorAll('details.tech'), function (d) { d.open = open; }); }
  document.getElementById('tech-open').addEventListener('click', function () { setTech(true); });
  document.getElementById('tech-close').addEventListener('click', function () { setTech(false); });

  var lightbox = document.getElementById('lightbox');
  var lightImg = lightbox.querySelector('img');
  document.addEventListener('click', function (event) {
    var thumb = event.target.closest && event.target.closest('.thumb');
    if (!thumb) return;
    var img = thumb.querySelector('img');
    lightImg.src = img.src;
    lightImg.alt = img.alt;
    lightbox.classList.add('open');
  });
  lightbox.addEventListener('click', function () { lightbox.classList.remove('open'); });
  document.addEventListener('keydown', function (event) { if (event.key === 'Escape') lightbox.classList.remove('open'); });
})();
`

const styleHash = createHash('sha256').update(STYLE).digest('base64')
const scriptHash = createHash('sha256').update(SCRIPT).digest('base64')
const csp = `default-src 'none'; img-src data:; style-src 'sha256-${styleHash}'; script-src 'sha256-${scriptHash}'; base-uri 'none'; form-action 'none'`

const body = rows
  .map((row, index) => {
    const head =
      row.section !== rows[index - 1]?.section
        ? `<tr class="section"><td colspan="9"><strong>${esc(row.section)}</strong>${row.sectionNote ? ` <span class="muted">— ${esc(row.sectionNote)}</span>` : ''}</td></tr>\n`
        : ''
    return head + rowHtml(row)
  })
  .join('\n')

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="referrer" content="no-referrer">
<title>${esc(title)}</title>
<style>${STYLE}</style>
</head>
<body data-run="${esc(run.id ?? 'security-run')}">
<header>
<h1>${esc(title)}</h1>
<p class="sub">${fmt(subtitle).replace(/^<p>|<\/p>$/g, '')}</p>
<p class="warn">This page lists open security weaknesses. Keep it on your machine or inside your team.</p>
<div class="kpis">
<div class="kpi"><b>${rows.length}</b><span>rows</span></div>
${sevCounts.map(([severity, n]) => `<div class="kpi"><b>${n}</b><span>${severity}</span></div>`).join('')}
${tagCounts.map(([tag, n]) => `<div class="kpi"><b>${n}</b><span>${esc(tag)}</span></div>`).join('')}
</div>
</header>
<div class="bar">
<button class="primary" id="copy" type="button">Copy remarks</button>
<button id="clear" type="button">Clear remarks</button>
<input id="q" type="search" placeholder="Search rows…" aria-label="Search rows">
<select id="fsev" aria-label="Filter by severity"><option value="">All severities</option>${SEVERITIES.map((severity) => `<option>${severity}</option>`).join('')}</select>
<select id="ftag" aria-label="Filter by status tag"><option value="">All status tags</option>${tagCounts.map(([tag]) => `<option>${esc(tag)}</option>`).join('')}</select>
<button id="tech-open" type="button">Open all Technical</button>
<button id="tech-close" type="button">Close all Technical</button>
<span class="note">Remarks save in this browser as you type. Copy gives “N. title → remark”, one line per row you wrote on.</span>
</div>
<main>
${meta.summary ? `<details class="box" open><summary>${esc(meta.summary_title ?? 'What was done in this run')}</summary>${fmt(meta.summary)}</details>` : ''}
<details class="box"><summary>How to read this dashboard: the scanners and the tags</summary>
<div class="grid">
${howto.map((entry) => `<div><strong>${esc(entry.name)}</strong>${fmt(entry.text)}</div>`).join('')}
${Object.entries(TAGS).map(([tag, meaning]) => `<div>${tagChip(tag)} ${esc(meaning)}</div>`).join('')}
</div>
</details>
<table>
<colgroup><col class="c-num"><col class="c-type"><col class="c-sev"><col class="c-status"><col class="c-issue"><col class="c-fix"><col class="c-impact"><col class="c-shot"><col class="c-remark"></colgroup>
<thead><tr><th scope="col">#</th><th scope="col">Type</th><th scope="col">Severity</th><th scope="col">Status</th><th scope="col" class="c-issue">What is the issue</th><th scope="col" class="c-fix">Fix</th><th scope="col">Impact</th><th scope="col">Dashboard screenshot</th><th scope="col">Remark</th></tr></thead>
<tbody>
${body || '<tr><td colspan="9"><p class="muted">No confirmed findings. See “What was checked” below for what this scan covered.</p></td></tr>'}
</tbody>
</table>
${extra.map(([heading, text]) => `<section class="extra"><h2>${esc(heading)}</h2>${fmt(text)}</section>`).join('\n')}
</main>
<div id="lightbox" role="dialog" aria-label="Screenshot"><img alt=""></div>
<div id="toast" role="status" aria-live="polite"></div>
<script type="application/json" id="imgs">${JSON.stringify(Object.fromEntries(images)).replace(/</g, '\\u003c')}</script>
<script>${SCRIPT}</script>
</body>
</html>
`

const out = join(runDir, 'dashboard.html')
writeFileSync(out, html)
mkdirSync(join(runDir, 'dashboard'), { recursive: true })
writeFileSync(join(runDir, 'dashboard', 'rows-map.json'), `${JSON.stringify(rows.map((row) => ({ n: row.n, key: row.key, id: row.id, refs: row.refs, short: row.short })), null, 2)}\n`)
console.log(`render-dashboard: ${rows.length} rows -> ${out}`)

if (process.argv.includes('--open')) {
  const [command, args] =
    process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', `"${out}"`]] : process.platform === 'darwin' ? ['open', [out]] : ['xdg-open', [out]]
  const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: process.platform === 'win32' })
  child.unref()
}
