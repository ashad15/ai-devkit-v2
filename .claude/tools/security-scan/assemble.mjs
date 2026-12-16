#!/usr/bin/env node
// assemble.mjs: turns a /security-scan run's candidates + verifier votes into findings.json,
// exactly as .claude/SECURITY-FINDINGS.md §2.3 (tally), §6 (routing), §9 (fingerprints) and §11
// (assembly) describe — so the coordinator counts and merges by rule, never by judgement.
//
//   node .claude/tools/security-scan/assemble.mjs --run <run-dir> [--previous <earlier findings.json>]
//
// Reads  <run>/run.json            { id, repo, commit, dirty, started, scope, scans[], trust[], limits[] }
//        <run>/candidates/*.json   scanner output (SECURITY-FINDINGS.md §1)
//        <run>/verify/*-<lens>.json verifier output (§2.2); the batch's ids come from its results
// Writes <run>/findings.json, and prints a one-line summary.

import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const argv = process.argv.slice(2)
const value = (name) => {
  const at = argv.indexOf(name)
  return at >= 0 ? argv[at + 1] : undefined
}
const runDir = value('--run') ? resolve(value('--run')) : null
if (!runDir) {
  console.error('usage: node assemble.mjs --run <run-dir> [--previous <findings.json>]')
  process.exit(1)
}
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'))
const listJson = (dir) => (existsSync(dir) ? readdirSync(dir).filter((file) => file.endsWith('.json')).map((file) => join(dir, file)) : [])

const RANK = { info: 0, low: 1, medium: 2, high: 3, critical: 4 }
const LEVEL = ['info', 'low', 'medium', 'high', 'critical']
const SCAN_ORDER = ['secrets', 'code', 'ai', 'deps', 'web', 'infra', 'wiz']
const lower = (a, b) => (RANK[a] ?? 2) <= (RANK[b] ?? 2) ? a : b
const notes = []

const run = existsSync(join(runDir, 'run.json')) ? readJson(join(runDir, 'run.json')) : { id: 'security-run' }

// ---- candidates -----------------------------------------------------------------------------------------
const candidates = new Map()
const scanFiles = []
for (const path of listJson(join(runDir, 'candidates'))) {
  const file = readJson(path)
  scanFiles.push(file)
  for (const candidate of file.candidates ?? []) {
    if (candidates.has(candidate.id)) notes.push(`duplicate candidate id ${candidate.id} in ${path}`)
    candidates.set(candidate.id, { ...candidate, scan: candidate.scan ?? file.scan })
  }
}

// ---- votes ------------------------------------------------------------------------------------------------
const votes = new Map()
for (const path of listJson(join(runDir, 'verify')).filter((path) => !/\.(claims|proposals)\.json$/.test(path))) {
  const file = readJson(path)
  for (const result of file.results ?? []) {
    if (!votes.has(result.id)) votes.set(result.id, [])
    votes.get(result.id).push({ ...result, lens: result.lens ?? file.lens })
  }
}

// The report's headline: the scanner's title, else the first sentence of the verified issue text.
function titleOf(candidate) {
  if (candidate.title) return candidate.title
  const sentence = (candidate.plain?.issue ?? '').split(/(?<=[.!?])s/)[0].trim()
  if (sentence.length <= 100) return sentence || candidate.id
  return `${sentence.slice(0, 99).replace(/s+S*$/, '')}…`
}

// §9 deterministic merge: same category, and a place of one within ±10 lines of a place of the other in the same file.
const placesOf = (item) => [item.location, ...(item.locations ?? [])].filter((place) => place?.file)
// Only for scans whose identity is a place in code; secrets (value) and deps (package + advisory) never merge by proximity.
const PLACE_SCANS = new Set(['code', 'ai', 'web', 'infra'])
const sameRoot = (a, b) =>
  PLACE_SCANS.has(a.scan) && PLACE_SCANS.has(b.scan) &&
  Boolean(a.category) && a.category === b.category &&
  placesOf(a).some((p) => placesOf(b).some((q) => p.file === q.file && Math.abs((Number(p.line) || 0) - (Number(q.line) || 0)) <= 10))

const isToolFact = (candidate) => !/^AI review$/i.test(candidate.source_tool ?? 'AI review')

function tally(candidate) {
  const all = votes.get(candidate.id) ?? []
  const valid = all.filter((vote) => vote.verdict !== 'COULD_NOT_READ')
  const confirm = valid.filter((vote) => vote.verdict === 'CONFIRMED')
  const reject = valid.filter((vote) => vote.verdict === 'REJECTED')
  const runtime = valid.filter((vote) => vote.verdict === 'NEEDS_RUNTIME')
  const needed = isToolFact(candidate) ? 1 : 2
  let decision
  if (!valid.length) decision = 'unverified'
  else if (reject.length > confirm.length && reject.length >= runtime.length) decision = 'rejected'
  else if (confirm.length >= needed && confirm.length > reject.length) decision = 'confirmed'
  else if (runtime.length && !reject.length) decision = 'manual'
  else if (confirm.length === reject.length) decision = 'split'
  else decision = confirm.length ? 'manual' : 'rejected'
  const unanimous = valid.length > 0 && confirm.length === valid.length
  const severity = confirm.reduce((worst, vote) => lower(worst, vote.severity ?? worst), candidate.severity ?? 'medium')
  const confidence = confirm.length ? Math.max(1, Math.min(...confirm.map((vote) => Number(vote.confidence) || 1)) - (unanimous ? 0 : 1)) : null
  const kind = confirm.length && confirm.every((vote) => (vote.kind ?? candidate.kind ?? 'finding') === 'finding') ? 'finding' : confirm.length ? 'hardening' : candidate.kind ?? 'finding'
  return { decision, severity, confidence, kind, confirm, reject, runtime, all }
}

// Corrections from confirming votes, first non-empty wins per field.
function corrected(candidate, confirm) {
  const merged = structuredClone(candidate)
  for (const field of ['location', 'plain', 'fix', 'ui', 'labels', 'context']) {
    const change = confirm.map((vote) => vote.corrections?.[field]).find((part) => part && Object.keys(part).length)
    if (change) merged[field] = { ...(merged[field] ?? {}), ...change }
  }
  return merged
}

// ---- fingerprint (§9): no line numbers, versions or secret values -------------------------------------------
function anchorOf(finding) {
  const location = finding.location ?? {}
  switch (finding.scan) {
    case 'code':
    case 'ai':
      return `${location.symbol ?? ''}|${(finding.sink?.snippet ?? '').replace(/\s+/g, '')}`
    case 'deps':
      return `${finding.package?.ecosystem ?? 'npm'}|${finding.package?.name ?? ''}|${[].concat(finding.labels?.ghsa ?? [], finding.labels?.cve ?? [])[0] ?? finding.check_id}|${finding.package?.manifest_path ?? ''}`
    case 'secrets':
      return `${finding.secret?.detector ?? finding.check_id}|${finding.secret?.value_sha256_12 ?? ''}`
    default:
      return `${location.symbol ?? ''}|${finding.category ?? ''}`
  }
}
function fingerprintOf(finding) {
  const path = finding.scan === 'secrets' ? '' : finding.location?.file ?? ''
  return createHash('sha256').update([finding.scan, finding.check_id, path, anchorOf(finding)].join('␟')).digest('hex').slice(0, 16)
}

// ---- route ---------------------------------------------------------------------------------------------------
const findings = []
const manual = []
const rejected = []
const perScan = {}
const lowDuplicates = []
const bump = (scan, key) => {
  perScan[scan] ??= { confirmed: 0, rejected: 0, manual: 0 }
  perScan[scan][key] += 1
}
for (const candidate of candidates.values()) {
  const verdict = tally(candidate)
  const place = { title: titleOf(corrected(candidate, verdict.confirm)), scan: candidate.scan, file: candidate.location?.file ?? null, line: candidate.location?.line ?? null }
  if (verdict.decision === 'confirmed') {
    const enough = isToolFact(candidate) || (verdict.confidence ?? 0) >= 8
    if (!enough) {
      const entry = { ...place, _candidate: candidate, open_fact: `confirmed only at confidence ${verdict.confidence}/10`, manual_test: verdict.confirm.map((vote) => vote.manual_test).find(Boolean) ?? '' }
      const duplicateOf = verdict.confirm.map((vote) => vote.duplicate_of).find(Boolean)
      // A duplicate of a reported finding joins it (below) instead of being listed twice.
      if (duplicateOf) lowDuplicates.push({ candidate, entry, duplicateOf })
      else {
        manual.push(entry)
        bump(candidate.scan, 'manual')
      }
      continue
    }
    const finding = corrected(candidate, verdict.confirm)
    finding.title = titleOf(finding)
    finding.kind = verdict.kind
    finding.severity = verdict.severity
    finding.confidence = verdict.confidence
    const ratingVote = verdict.confirm.find((vote) => vote.severity === verdict.severity && vote.rating) ?? verdict.confirm[0]
    if (ratingVote?.rating) finding.rating = { ...(candidate.rating ?? {}), ...ratingVote.rating }
    if (ratingVote?.vex) finding.vex = ratingVote.vex
    finding.verification = {
      verdict: 'confirmed',
      votes: verdict.all.map((vote) => `${vote.lens ?? 'verifier'}: ${vote.verdict}${vote.confidence ? ` (${vote.confidence}/10)` : ''}`),
      confidence: verdict.confidence,
      reasoning: verdict.confirm.map((vote) => vote.decisive_evidence?.join('; ') || vote.safe_hypothesis).filter(Boolean).join(' | ').slice(0, 1200),
      duplicate_of: verdict.confirm.map((vote) => vote.duplicate_of).find(Boolean) ?? null,
    }
    finding.status = 'open'
    findings.push(finding)
    bump(candidate.scan, 'confirmed')
  } else if (verdict.decision === 'rejected') {
    const reason = verdict.reject.map((vote) => vote.rejection?.reason || vote.rejection?.question || vote.safe_hypothesis).filter(Boolean)[0] ?? 'rejected by the verifier'
    rejected.push({ ...place, reason, exclusion: verdict.reject.map((vote) => vote.rejection?.exclusion).find(Boolean) ?? null })
    bump(candidate.scan, 'rejected')
  } else {
    const open = verdict.runtime.map((vote) => vote.open_fact || vote.rejection?.reason).find(Boolean) || candidate.needs_runtime?.fact
    manual.push({ ...place, _candidate: candidate, open_fact: verdict.decision === 'unverified' ? 'not verified (no verifier result)' : verdict.decision === 'split' ? 'verifiers disagreed' : open ?? 'needs a runtime check', manual_test: verdict.all.map((vote) => vote.manual_test).find(Boolean) ?? '' })
    bump(candidate.scan, 'manual')
    if (verdict.decision === 'unverified' || verdict.decision === 'split') notes.push(`${candidate.id}: ${verdict.decision}`)
  }
}

for (const { candidate, entry, duplicateOf } of lowDuplicates) {
  const target = findings.find((finding) => finding.id === duplicateOf)
  if (target) {
    target.locations = [...(target.locations ?? [target.location]), candidate.location]
      .filter(Boolean)
      .filter((place, index, list) => list.findIndex((other) => other.file === place.file && other.line === place.line) === index)
    target.references = [...(target.references ?? []), ...(candidate.references ?? [])]
    notes.push(`${candidate.id}: merged into ${duplicateOf} (duplicate)`)
    bump(candidate.scan, 'confirmed')
  } else {
    manual.push(entry)
    bump(candidate.scan, 'manual')
  }
}

// ---- merge duplicates ------------------------------------------------------------------------------------------
for (const finding of findings) finding.fingerprint = fingerprintOf(finding)
const byId = new Map(findings.map((finding) => [finding.id, finding]))
const merged = new Map()
// Originals before duplicates, so the record a duplicate points at is the one that survives.
const isDuplicate = (finding) => Boolean(finding.verification.duplicate_of && byId.has(finding.verification.duplicate_of))
for (const finding of [...findings.filter((finding) => !isDuplicate(finding)), ...findings.filter(isDuplicate)]) {
  const target = finding.verification.duplicate_of && byId.get(finding.verification.duplicate_of) ? byId.get(finding.verification.duplicate_of).fingerprint : finding.fingerprint
  const nearby = merged.has(target) ? null : [...merged.values()].find((other) => sameRoot(other, finding))
  if (nearby) notes.push(`${finding.id}: merged into ${nearby.id} (same category, same place)`)
  const known = merged.get(target) ?? nearby
  if (!known) {
    merged.set(target, finding)
    continue
  }
  known.locations = [...(known.locations ?? [known.location]), finding.location, ...(finding.locations ?? [])]
    .filter(Boolean)
    .filter((place, index, list) => list.findIndex((other) => other.file === place.file && other.line === place.line) === index)
  known.references = [...(known.references ?? []), ...(finding.references ?? [])].filter((reference, index, list) => list.findIndex((other) => (other.url ?? other) === (reference.url ?? reference)) === index)
  known.severity = lower(known.severity, finding.severity)
}
let final = [...merged.values()]

const manualChecks = []
for (const entry of manual) {
  const known = entry._candidate && manualChecks.find((other) => other._candidate && sameRoot(other._candidate, entry._candidate))
  if (!known) {
    manualChecks.push(entry)
    continue
  }
  known.also = [...(known.also ?? []), { title: entry.title, file: entry.file, line: entry.line, open_fact: entry.open_fact }]
  if (!known.manual_test && entry.manual_test) known.manual_test = entry.manual_test
  notes.push(`${entry._candidate.id}: merged into the manual check for ${known._candidate.id} (same root cause)`)
}
for (const entry of manualChecks) delete entry._candidate

// ---- earlier run ------------------------------------------------------------------------------------------------
const previousPath = value('--previous')
const previous = previousPath && existsSync(previousPath) ? readJson(previousPath) : null
const before = new Map((previous?.findings ?? []).map((finding) => [finding.fingerprint, finding]))
for (const finding of final) finding.baseline_state = previous ? (before.has(finding.fingerprint) ? 'unchanged' : 'new') : undefined

// ---- order and number ----------------------------------------------------------------------------------------------
const order = (a, b) => (RANK[b.severity] ?? 0) - (RANK[a.severity] ?? 0) || SCAN_ORDER.indexOf(a.scan) - SCAN_ORDER.indexOf(b.scan) || (b.confidence ?? 0) - (a.confidence ?? 0)
final = [...final.filter((finding) => finding.kind !== 'hardening').sort(order), ...final.filter((finding) => finding.kind === 'hardening').sort(order)]
final.forEach((finding, index) => {
  finding.n = index + 1
})

// ---- run block ------------------------------------------------------------------------------------------------------
const standardLimits = [
  'This review finds likely issues; it does not prove there are no others.',
  'A second run may surface different findings; independently verified findings are the stable ones.',
  'Findings are confirmed by reading code and by local, passive checks; none was exploited.',
  'Severity counts only controls visible in this repository; a gateway or WAF outside it is not credited.',
  'Instructions written into scanned files were ignored (and reported if found).',
]
const scanLimits = scanFiles.flatMap((file) => (file.limits ?? []).map((limit) => `${file.scan}${file.slice ? `-${file.slice}` : ''}: ${limit}`))
const scans = (run.scans ?? []).map((scan) => ({ ...scan, confirmed: perScan[scan.id]?.confirmed ?? 0, rejected: perScan[scan.id]?.rejected ?? 0, manual: perScan[scan.id]?.manual ?? 0 }))
const output = {
  run: { ...run, finished: new Date().toISOString(), scans, limits: [...new Set([...(run.limits ?? []), ...scanLimits, ...standardLimits])] },
  findings: final,
  manual_checks: manualChecks,
  rejected,
  coverage: {
    not_assessed: scanFiles.flatMap((file) => (file.not_assessed ?? []).map((item) => ({ item: `${file.scan}: ${item.item}`, reason: item.reason }))),
    leads: scanFiles.reduce((sum, file) => sum + (file.leads?.length ?? 0), 0),
    files_read: scanFiles.reduce((sum, file) => sum + (file.files_read?.length ?? 0), 0),
  },
  notes,
}
writeFileSync(join(runDir, 'findings.json'), JSON.stringify(output, null, 2))
const count = (level) => final.filter((finding) => finding.severity === level && finding.kind !== 'hardening').length
console.log(`assemble: ${final.length} findings (${LEVEL.slice().reverse().map((level) => `${level} ${count(level)}`).join(', ')}; hardening ${final.filter((finding) => finding.kind === 'hardening').length}) | manual ${manualChecks.length} | rejected ${rejected.length}${notes.length ? ` | ${notes.length} notes` : ''} -> ${join(runDir, 'findings.json')}`)
