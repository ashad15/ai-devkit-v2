#!/usr/bin/env node
// make-batches.mjs: /security-scan Step 4 prep. Splits every candidate into a blind CLAIM (what the
// verifier may see) and the scanner's PROPOSAL (what it may only open after its verdict), grouped into
// verifier batches, as .claude/SECURITY-FINDINGS.md §2 requires.
//
//   node .claude/tools/security-scan/make-batches.mjs --run <run-dir> [--ai-size 8] [--fact-size 15]
//
// Writes  <run>/verify/<batch>.claims.json      { batch, kind, ids, candidates: [claims] }
//         <run>/verify/<batch>.proposals.json   { batch, proposals: { <id>: { rating, severity, confidence, plain, fix, ui } } }
//         <run>/verify/batches.json             [{ batch, scan, kind, ids, lenses }]
// Prints the batch list. Batches never mix AI-judged candidates with tool facts, or two scans.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const argv = process.argv.slice(2)
const value = (name, fallback) => {
  const at = argv.indexOf(name)
  return at >= 0 ? argv[at + 1] : fallback
}
const runDir = value('--run') ? resolve(value('--run')) : null
if (!runDir) {
  console.error('usage: node make-batches.mjs --run <run-dir> [--ai-size 8] [--fact-size 15]')
  process.exit(1)
}
const aiSize = Number(value('--ai-size', 8))
const factSize = Number(value('--fact-size', 15))
const OPINION = ['rating', 'severity', 'confidence', 'plain', 'fix', 'ui', 'kind', 'title_plain']

const candidatesDir = join(runDir, 'candidates')
const verifyDir = join(runDir, 'verify')
mkdirSync(verifyDir, { recursive: true })
const groups = new Map()
for (const file of existsSync(candidatesDir) ? readdirSync(candidatesDir).filter((name) => name.endsWith('.json')) : []) {
  const doc = JSON.parse(readFileSync(join(candidatesDir, file), 'utf8'))
  const source = `${doc.scan}${doc.slice ? `-${doc.slice}` : ''}`
  for (const candidate of doc.candidates ?? []) {
    const kind = /^AI review$/i.test(candidate.source_tool ?? 'AI review') ? 'ai' : 'fact'
    const key = `${source}|${kind}`
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(candidate)
  }
}

const batches = []
for (const [key, list] of groups) {
  const [source, kind] = key.split('|')
  // Related files side by side, so one verifier reads one area.
  list.sort((a, b) => String(a.location?.file ?? '').localeCompare(String(b.location?.file ?? '')))
  const size = kind === 'ai' ? aiSize : factSize
  for (let at = 0, index = 1; at < list.length; at += size, index += 1) {
    const chunk = list.slice(at, at + size)
    const batch = `${source}-${kind}-b${index}`
    const claims = chunk.map((candidate) => Object.fromEntries(Object.entries(candidate).filter(([field]) => !OPINION.includes(field))))
    const proposals = Object.fromEntries(chunk.map((candidate) => [candidate.id, Object.fromEntries(OPINION.filter((field) => field in candidate).map((field) => [field, candidate[field]]))]))
    writeFileSync(join(verifyDir, `${batch}.claims.json`), JSON.stringify({ batch, kind, ids: chunk.map((candidate) => candidate.id), candidates: claims }, null, 2))
    writeFileSync(join(verifyDir, `${batch}.proposals.json`), JSON.stringify({ batch, proposals }, null, 2))
    batches.push({ batch, scan: source, kind, ids: chunk.map((candidate) => candidate.id), lenses: kind === 'ai' ? ['reachability', 'defenses'] : ['defenses'] })
  }
}
writeFileSync(join(verifyDir, 'batches.json'), JSON.stringify(batches, null, 2))
const verifiers = batches.reduce((sum, batch) => sum + batch.lenses.length, 0)
console.log(`make-batches: ${batches.length} batches, ${batches.reduce((sum, batch) => sum + batch.ids.length, 0)} candidates, ${verifiers} verifier runs`)
for (const batch of batches) console.log(`  ${batch.batch.padEnd(28)} ${String(batch.ids.length).padStart(3)} candidates  lenses: ${batch.lenses.join(', ')}`)
