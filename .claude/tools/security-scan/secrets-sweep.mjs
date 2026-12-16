#!/usr/bin/env node
// secrets-sweep.mjs: gitleaks-style sweep for hardcoded secrets, with nothing to install.
// Rules: secret-patterns.mjs beside this file (adapted from gitleaks, betterleaks, GitLab, Microsoft —
// MIT — and detect-secrets / Kingfisher — Apache-2.0; see that file).
//
//   node .claude/tools/security-scan/secrets-sweep.mjs --repo <root> --out <file>
//        [--patterns <file.mjs>] [--no-history] [--max-commits 20000] [--include-local-secrets]
//        [--build-dirs dist,build,storybook-static,…] [--paths <file: one repo-relative path per line>]
//
// Where it looks: tracked and untracked-but-not-ignored files; ignored-but-present build, report and
// other local files; every added line on every ref and the reflog, merges diffed against their first
// parent; commit messages; the names of sensitive files ever committed. Ignored local CREDENTIAL
// files (.env.local, keys, auth storage state …) are listed by name only — their contents are read
// only with --include-local-secrets, an access the scan gate must name (many organisations forbid
// agents to read local credential stores). What it writes: rule, place, a MASKED value, a 12-char
// hash, offline checks (GitHub checksum, JWT claims, PEM type). Never a secret value. No network.
//
// Name the output something that does not look like a credential store (e.g. secret-sweep.json):
// endpoint policies block agents from touching files called secrets.json.

import { spawn, spawnSync } from 'node:child_process'
import { createHash, createPrivateKey } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { crc32 } from 'node:zlib'

const argv = process.argv.slice(2)
const value = (name, fallback) => {
  const at = argv.indexOf(name)
  return at >= 0 ? argv[at + 1] : fallback
}
const repo = resolve(value('--repo', process.cwd()))
const out = value('--out')
if (!out) {
  console.error('usage: node secrets-sweep.mjs --repo <root> --out <file> [--patterns f.mjs] [--no-history] [--max-commits n] [--build-dirs a,b] [--paths f]')
  process.exit(1)
}
const here = dirname(fileURLToPath(import.meta.url))
const patternsPath = resolve(value('--patterns', join(here, 'secret-patterns.mjs')))
const withHistory = !argv.includes('--no-history')
const includeLocalSecrets = argv.includes('--include-local-secrets')
const maxCommits = Number(value('--max-commits', 20000))
const buildDirs = value('--build-dirs', 'dist,build,out,storybook-static,playwright-report,test-results,coverage,.vite,.next,.nuxt,.output,.svelte-kit').split(',').map((dir) => dir.trim()).filter(Boolean)
const onlyPaths = value('--paths') ? readFileSync(resolve(value('--paths')), 'utf8').split(/\r?\n/).map((line) => line.trim().replace(/\\/g, '/')).filter(Boolean) : null

const MAX_FILE_BYTES = 5 * 1024 * 1024
// Bundles and source maps run large, and they are exactly where a build leaks a secret.
const MAX_BUILD_FILE_BYTES = 40 * 1024 * 1024
const CHUNK = 4000
const OVERLAP = 300
const MAX_WALK_FILES = 20000
const LOCKFILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|poetry\.lock|Pipfile\.lock|Cargo\.lock|go\.sum|composer\.lock|Gemfile\.lock|packages\.lock\.json|uv\.lock)$/
const SKIP_PATH = /(^|\/)(node_modules|\.git|\.ai-devkit|\.yarn\/cache|\.pnpm-store|\.turbo|\.cache|\.next\/cache)(\/|$)|\.(png|jpe?g|gif|webp|avif|ico|bmp|tiff?|woff2?|ttf|eot|otf|mp[34]|webm|mov|avi|pdf|zip|gz|tgz|bz2|7z|rar|exe|dll|so|dylib|wasm|class|jar|pyc|psd|sketch|fig)$/i
const MINIFIED = /\.min\.(js|css)$/
const errors = []
const skipped = []
const stats = { trackedFiles: 0, ignoredFiles: 0, buildFiles: 0, commits: 0, historyLines: 0, messages: 0 }

// ---- rules ----------------------------------------------------------------------------------------
const pack = (await import(pathToFileURL(patternsPath).href)).default
const rules = pack.rules.map((rule) => ({ ...rule, keywords: (rule.keywords ?? []).map((word) => word.toLowerCase()), re: new RegExp(rule.re.source, rule.re.flags.replace('g', '') + 'g') }))
const allow = pack.allowlist ?? { regexes: [], stopwords: [], sequences: [] }

function entropy(text) {
  const counts = new Map()
  for (const char of text) counts.set(char, (counts.get(char) ?? 0) + 1)
  let bits = 0
  for (const count of counts.values()) {
    const p = count / text.length
    bits -= p * Math.log2(p)
  }
  return bits
}

/** Length-aware floors: short and hex strings can't reach the 4.0 a long random token does. */
function entropyFloor(secret) {
  if (/^[0-9a-f]+$/i.test(secret)) return 3.0
  if (secret.length < 16) return 3.0
  if (secret.length < 32) return 3.5
  return 4.0
}

/** A stand-in for betterleaks' token-efficiency filter: mostly real words → probably not a secret. */
function wordy(secret) {
  const segments = secret.split(/[^A-Za-z]+|(?<=[a-z])(?=[A-Z])/).filter(Boolean)
  const wordish = segments.filter((part) => part.length >= 4 && /[aeiouy]/i.test(part) && !/[^aeiouy]{4,}/i.test(part) && new Set(part.toLowerCase()).size > 2)
  const covered = wordish.reduce((sum, part) => sum + part.length, 0)
  return covered / secret.length >= 0.6
}

function placeholder(secret) {
  const lower = secret.toLowerCase()
  if (allow.stopwords.some((word) => lower.includes(word))) return true
  if (allow.sequences.some((run) => lower.includes(run))) return true
  return allow.regexes.some((regex) => regex.test(secret))
}

// ---- offline confidence checks ----------------------------------------------------------------------
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
function githubChecksumValid(token) {
  const match = /^gh[pousr]_([A-Za-z0-9]{30})([A-Za-z0-9]{6})$/.exec(token)
  if (!match) return null
  let number = crc32(Buffer.from(match[1]))
  let text = ''
  do {
    text = BASE62[number % 62] + text
    number = Math.floor(number / 62)
  } while (number > 0)
  return text.padStart(6, '0') === match[2]
}

function jwtClaims(token) {
  try {
    const [head, body] = token.split('.')
    const decode = (part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
    const header = decode(head)
    const payload = decode(body)
    return { alg: header.alg ?? null, iss: payload.iss ?? null, aud: payload.aud ?? null, role: payload.role ?? payload.roles ?? payload.scope ?? null, exp: payload.exp ?? null, expired: typeof payload.exp === 'number' ? payload.exp * 1000 < Date.now() : null }
  } catch {
    return { decodable: false }
  }
}

/** Given the full text and where the PEM header starts: the key's type, or that it is encrypted. */
function pemFacts(text, index) {
  const end = text.indexOf('-----END', index)
  if (end < 0) return { complete: false }
  const block = text.slice(index, text.indexOf('-----', end + 8) + 5).replace(/\\n/g, '\n')
  if (/ENCRYPTED/.test(block)) return { complete: true, encrypted: true }
  try {
    const key = createPrivateKey(block)
    return { complete: true, encrypted: false, type: key.asymmetricKeyType ?? 'unknown', curve: key.asymmetricKeyDetails?.namedCurve ?? null }
  } catch (error) {
    return { complete: true, parsable: false, note: String(error.message).slice(0, 80) }
  }
}

// ---- masking ----------------------------------------------------------------------------------------
function mask(rule, secret, match) {
  if (rule.mask === 'config') return match.length > 120 ? `${match.slice(0, 120)}…` : match
  if (rule.mask === 'pem') return `${match.replace(/\s+/g, ' ').slice(0, 60)} (key body not shown)`
  if (rule.mask === 'jwt') return `JWT (${secret.length} chars)`
  if (rule.mask === 'uri') return match.replace(/(:\/\/[^:/@\s]*:)[^@\s]+@/, '$1****@').slice(0, 160)
  if (rule.mask === 'prefix') {
    const prefix = /^[A-Za-z0-9]{2,12}?[_\-.~]/.exec(secret)?.[0] ?? secret.slice(0, 4)
    return `${prefix}…${secret.slice(-4)} (${secret.length})`
  }
  if (secret.length >= 32) return `${secret.slice(0, 4)}…${secret.slice(-4)} (${secret.length})`
  if (secret.length >= 16) return `${secret.slice(0, 2)}…${secret.slice(-2)} (${secret.length})`
  return `[redacted, ${secret.length} chars]`
}
const fingerprint = (secret) => createHash('sha256').update(secret).digest('hex').slice(0, 12)

// ---- matching ----------------------------------------------------------------------------------------
const stripDataUris = (line) => line.replace(/data:[\w/+.-]+;base64,[A-Za-z0-9+/=]{40,}/g, 'data:…')

function windowsOf(line) {
  if (line.length <= CHUNK) return [[0, line]]
  const parts = []
  for (let at = 0; at < line.length; at += CHUNK) parts.push([at, line.slice(at, at + CHUNK + OVERLAP)])
  return parts
}

/**
 * Every rule hit on one line. `lines` + `index` give the ±window context for `near` rules (absent
 * for history, where a near rule must match on the same line).
 */
function scanLine(rawLine, path, kind, lines, index, fullText, lineOffset) {
  if (!rawLine) return []
  const line = stripDataUris(rawLine)
  const lower = line.toLowerCase()
  const isLock = LOCKFILE.test(path)
  const found = []
  for (const rule of rules) {
    if (rule.keywords.length && !rule.keywords.some((word) => lower.includes(word))) continue
    if (isLock && !rule.lockfiles) continue
    if (rule.paths && !rule.paths.test(path)) continue
    if (rule.scope === 'tree' && (kind === 'history' || kind === 'commit-message' || kind === 'build-output' || MINIFIED.test(path))) continue
    for (const [offset, piece] of windowsOf(line)) {
      rule.re.lastIndex = 0
      let match
      while ((match = rule.re.exec(piece)) !== null) {
        if (match[0] === '') {
          rule.re.lastIndex += 1
          continue
        }
        const secret = (rule.group != null ? match[rule.group] : match[1] ?? match[0]) ?? match[0]
        if (!rule.config) {
          if (rule.entropy === 'auto' ? entropy(secret) < entropyFloor(secret) : rule.entropy && entropy(secret) < rule.entropy) continue
          if (placeholder(secret)) continue
          if (rule.wordy && wordy(secret)) continue
        }
        if ((rule.allow ?? []).some((regex) => regex.test(secret))) continue
        if (rule.near) {
          const around = lines ? lines.slice(Math.max(0, index - rule.near.window), index + rule.near.window + 1).join('\n') : line
          if (!rule.near.re.test(around)) continue
        }
        let severity = rule.severity
        if (rule.lowIf?.test(match[0])) severity = 'low'
        else if (rule.demoteIf?.test(match[0])) severity = 'medium'
        const hit = {
          rule: rule.id,
          description: rule.description,
          severity,
          confidence: rule.confidence ?? 'medium',
          kind,
          file: path,
          column: offset + match.index + 1,
          masked: mask(rule, secret, match[0]),
          fingerprint: fingerprint(secret),
          entropy: Number(entropy(secret).toFixed(2)),
          context: rule.config ? undefined : line.slice(Math.max(0, offset + match.index - 60), offset + match.index + match[0].length + 40).split(secret).join(mask(rule, secret, match[0])).replace(/\s+/g, ' ').trim().slice(0, 220),
        }
        if (rule.validate === 'github-crc32') {
          hit.checksumValid = githubChecksumValid(secret)
          if (hit.checksumValid === false) {
            hit.severity = 'low'
            hit.confidence = 'low'
            hit.note = 'GitHub checksum fails: probably a sample or fake token'
          }
        }
        if (rule.validate === 'jwt') hit.jwt = jwtClaims(secret)
        if (rule.validate === 'pem' && fullText != null) hit.pem = pemFacts(fullText, lineOffset + offset + match.index)
        found.push(hit)
      }
    }
  }
  return found
}

function scanText(text, path, kind) {
  const hits = []
  const lines = text.split(/\r?\n/)
  let offset = 0
  lines.forEach((line, index) => {
    for (const hit of scanLine(line, path, kind, lines, index, text, offset)) hits.push({ ...hit, line: index + 1 })
    offset += line.length + 1
  })
  return hits
}

function readText(path, limit = MAX_FILE_BYTES) {
  let stats
  try {
    stats = statSync(path)
  } catch {
    return null
  }
  if (!stats.isFile()) return null
  if (stats.size > limit) {
    skipped.push({ file: relative(repo, path).replace(/\\/g, '/'), reason: `larger than ${limit / 1024 / 1024} MB` })
    return null
  }
  const buffer = readFileSync(path)
  if (buffer.subarray(0, 8000).includes(0)) return null
  return buffer.toString('utf8')
}

// ---- git helpers -------------------------------------------------------------------------------------
const git = (args) => spawnSync('git', ['-C', repo, '-c', 'core.quotepath=off', ...args], { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, windowsHide: true })
const gitList = (args) => {
  const result = git(args)
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${(result.stderr ?? '').trim().slice(0, 200)}`)
  return result.stdout.split('\0').filter(Boolean)
}
const inScope = (path) => !onlyPaths || onlyPaths.some((scope) => path === scope || path.startsWith(scope.endsWith('/') ? scope : `${scope}/`))

const hits = []
const coverage = { git: null, shallow: null, commitsTotal: null, historyTruncated: false }
let isRepo = true
try {
  coverage.git = git(['--version']).stdout.trim()
  coverage.shallow = git(['rev-parse', '--is-shallow-repository']).stdout.trim() === 'true'
  coverage.commitsTotal = Number(git(['rev-list', '--all', '--count']).stdout.trim()) || null
  if (git(['rev-parse', '--git-dir']).status !== 0) throw new Error('not a git repository')
} catch (error) {
  isRepo = false
  errors.push(`git unavailable or not a repository: ${error.message}`)
}

// ---- working tree: tracked + untracked (not ignored) ------------------------------------------------------
const tracked = new Set()
if (isRepo) {
  for (const path of gitList(['ls-files', '-z', '--cached', '--others', '--exclude-standard'])) {
    if (!inScope(path) || SKIP_PATH.test(path)) continue
    tracked.add(path)
    const text = readText(join(repo, path))
    if (text === null) continue
    stats.trackedFiles += 1
    hits.push(...scanText(text, path, 'working-tree'))
  }
  // A sensitive file being tracked at all is worth reporting, even when it is binary or keyed.
  for (const path of tracked) {
    if (pack.sensitivePaths.test(path) && !pack.templatePaths.test(path)) hits.push({ rule: 'sensitive-file-tracked', description: 'A file that normally holds secrets is committed', severity: 'high', confidence: 'medium', kind: 'working-tree', file: path, line: null, masked: basename(path), fingerprint: fingerprint(`file:${path}`) })
  }
}

// ---- ignored but present: local env/key files, auth state, build and report output -------------------------
function walk(dir, files) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (files.length >= MAX_WALK_FILES) return
    const full = join(dir, entry.name)
    const path = relative(repo, full).replace(/\\/g, '/')
    if (SKIP_PATH.test(path) || SKIP_PATH.test(`${path}/`)) continue
    if (entry.isDirectory()) walk(full, files)
    else if (entry.isFile()) files.push(path)
  }
}
const seen = new Set(tracked)
const localCredentialFiles = []
const scanLocal = (path, kind) => {
  if (seen.has(path) || SKIP_PATH.test(path)) return
  seen.add(path)
  // A local credential store is noted by name; its contents are read only when explicitly approved.
  if (!includeLocalSecrets && pack.sensitivePaths.test(path) && !pack.templatePaths.test(path)) {
    localCredentialFiles.push(path)
    return
  }
  const text = readText(join(repo, path), kind === 'build-output' ? MAX_BUILD_FILE_BYTES : MAX_FILE_BYTES)
  if (text === null) return
  if (kind === 'build-output') stats.buildFiles += 1
  else stats.ignoredFiles += 1
  hits.push(...scanText(text, path, kind))
}
// Named build folders, plus look-alikes such as dist-e2e/ or build-storybook/.
const BUILD_LIKE = new RegExp(`(^|/)(${buildDirs.map((dir) => dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')}|dist[-_.\\w]*|build[-_.\\w]*|storybook[-_.\\w]*|\\.vercel|\\.netlify)/$`)
if (isRepo && !onlyPaths) {
  let ignored = []
  try {
    ignored = gitList(['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'])
  } catch (error) {
    errors.push(error.message)
  }
  for (const entry of ignored) {
    if (SKIP_PATH.test(entry)) continue
    if (entry.endsWith('/')) {
      const files = []
      walk(join(repo, entry), files)
      if (files.length >= MAX_WALK_FILES) errors.push(`stopped walking ${entry} after ${MAX_WALK_FILES} files`)
      for (const path of files) scanLocal(path, BUILD_LIKE.test(entry) ? 'build-output' : 'local-ignored')
    } else {
      scanLocal(entry, 'local-ignored')
    }
  }
}
// Build folders that are not ignored (rare) still get scanned as build output.
for (const dir of buildDirs) {
  if (onlyPaths || !existsSync(join(repo, dir))) continue
  const files = []
  walk(join(repo, dir), files)
  for (const path of files) scanLocal(path, 'build-output')
}

// ---- git history -----------------------------------------------------------------------------------------
async function streamLog(args, onLine) {
  const child = spawn('git', ['-C', repo, '-c', 'core.quotepath=off', ...args], { windowsHide: true })
  let stderr = ''
  child.stderr.on('data', (chunk) => {
    stderr += chunk
  })
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  let stop = false
  for await (const line of lines) {
    if (stop) continue
    if (onLine(line) === false) {
      stop = true
      child.kill()
    }
  }
  const code = await new Promise((done) => (child.exitCode !== null ? done(child.exitCode) : child.on('close', done)))
  return { code, stderr, stopped: stop }
}

const EXCLUDE_LOCKFILES = ['--', '.', ':(exclude)*package-lock.json', ':(exclude)*npm-shrinkwrap.json', ':(exclude)*yarn.lock', ':(exclude)*pnpm-lock.yaml', ':(exclude)*.min.js', ':(exclude)*.min.css']

async function sweepHistory(mergeMode) {
  let commit = null
  let date = null
  let file = null
  let line = 0
  const result = await streamLog(['log', '--all', '--reflog', '--reverse', '--full-history', ...mergeMode, '-p', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', '--format=%x00C %H %cI', ...EXCLUDE_LOCKFILES], (raw) => {
    if (raw.startsWith('\0C ')) {
      stats.commits += 1
      if (stats.commits > maxCommits) {
        coverage.historyTruncated = true
        return false
      }
      ;[, commit, date] = raw.slice(1).split(' ')
      file = null
      return true
    }
    if (raw.startsWith('+++ ')) {
      file = raw === '+++ /dev/null' ? null : raw.slice(4).replace(/^"?b\//, '').replace(/"$/, '')
      return true
    }
    if (raw.startsWith('@@')) {
      const at = /\+(\d+)/.exec(raw)
      line = at ? Number(at[1]) - 1 : 0
      return true
    }
    if (!file || !raw.startsWith('+') || raw.startsWith('+++')) return true
    line += 1
    if (SKIP_PATH.test(file)) return true
    stats.historyLines += 1
    for (const hit of scanLine(raw.slice(1), file, 'history', null, 0, null, 0)) hits.push({ ...hit, line, commit, date })
    return true
  })
  return result
}

if (withHistory && isRepo && !onlyPaths) {
  try {
    // Merges diffed against their first parent: a secret added while resolving a conflict exists
    // only there. Older git without --diff-merges falls back to skipping merges.
    let result = await sweepHistory(['--diff-merges=first-parent'])
    if (result.code !== 0 && !result.stopped && /diff-merges|unrecognized|unknown/i.test(result.stderr)) {
      errors.push('git has no --diff-merges; merge commits were not diffed')
      stats.commits = 0
      result = await sweepHistory(['--no-merges'])
    }
    if (result.code !== 0 && !result.stopped) errors.push(`git log exited ${result.code}: ${result.stderr.trim().slice(0, 200)}`)
    // Commit messages and tag annotations of every reachable and reflogged commit.
    let commit = null
    let date = null
    let lineNo = 0
    await streamLog(['log', '--all', '--reflog', '--format=%x00M %H %cI%n%B'], (raw) => {
      if (raw.startsWith('\0M ')) {
        ;[, commit, date] = raw.slice(1).split(' ')
        lineNo = 0
        stats.messages += 1
        return true
      }
      lineNo += 1
      for (const hit of scanLine(raw, '[commit message]', 'commit-message', null, 0, null, 0)) hits.push({ ...hit, line: lineNo, commit, date })
      return true
    })
    // Sensitive files that were ever committed (deleted ones included).
    let current = null
    await streamLog(['log', '--all', '--reflog', '--reverse', '--diff-filter=A', '--name-only', '--format=%x00A %H %cI'], (raw) => {
      if (raw.startsWith('\0A ')) {
        current = raw.slice(3).split(' ')
        return true
      }
      const path = raw.trim()
      if (path && pack.sensitivePaths.test(path) && !pack.templatePaths.test(path)) hits.push({ rule: 'sensitive-file-in-history', description: 'A file that normally holds secrets was committed at some point', severity: 'high', confidence: 'medium', kind: 'history', file: path, line: null, commit: current?.[0], date: current?.[1], masked: basename(path), fingerprint: fingerprint(`file:${path}`), stillAtHead: tracked.has(path) })
      return true
    })
  } catch (error) {
    errors.push(`history: ${error.message}`)
  }
}

// ---- merge, then where each history secret stands now -------------------------------------------------------
// A value a specific rule recognised is reported once, under that rule: drop the generic duplicate.
const GENERIC = new Set(['generic-api-key', 'generic-password'])
const specific = new Set(hits.filter((hit) => !GENERIC.has(hit.rule)).map((hit) => `${hit.kind}|${hit.file}|${hit.line}|${hit.commit ?? ''}|${hit.fingerprint}`))
const deduped = hits.filter((hit) => !GENERIC.has(hit.rule) || !specific.has(`${hit.kind}|${hit.file}|${hit.line}|${hit.commit ?? ''}|${hit.fingerprint}`))
const atHead = new Set(deduped.filter((hit) => hit.kind === 'working-tree').map((hit) => hit.fingerprint))
const grouped = new Map()
for (const hit of deduped) {
  const key = hit.kind === 'history' || hit.kind === 'commit-message' ? `${hit.kind}|${hit.rule}|${hit.fingerprint}|${hit.file}` : `${hit.kind}|${hit.rule}|${hit.fingerprint}|${hit.file}:${hit.line}:${hit.column ?? ''}`
  const known = grouped.get(key)
  if (known) known.occurrences += 1
  else grouped.set(key, { ...hit, occurrences: 1 }) // history runs oldest first: the first one kept is where it entered
}
const findings = [...grouped.values()]
const commitsToCheck = [...new Set(findings.filter((hit) => hit.commit).map((hit) => hit.commit))].slice(0, 100)
const pushed = new Map()
for (const sha of commitsToCheck) {
  const result = git(['branch', '-r', '--contains', sha])
  pushed.set(sha, result.status === 0 ? result.stdout.trim().length > 0 : null)
}
for (const hit of findings) {
  if (hit.kind === 'history' && hit.stillAtHead === undefined) hit.stillAtHead = atHead.has(hit.fingerprint)
  if (hit.commit) hit.pushed = pushed.has(hit.commit) ? pushed.get(hit.commit) : null
}

const kinds = ['working-tree', 'local-ignored', 'build-output', 'history', 'commit-message']
const result = {
  generated: new Date().toISOString(),
  repo: basename(repo),
  patterns: { file: patternsPath, version: pack.version ?? null, source: pack.source ?? null, rules: rules.length },
  coverage: {
    ...coverage,
    commitsScanned: Math.min(stats.commits, maxCommits),
    scope: onlyPaths ? 'named paths (working tree only)' : 'whole repository',
    localCredentialFiles: includeLocalSecrets ? 'read (approved)' : `${localCredentialFiles.length} ignored local credential files listed by name, not read`,
  },
  localCredentialFiles: localCredentialFiles.slice(0, 200),
  stats,
  counts: Object.fromEntries(kinds.map((kind) => [kind, findings.filter((hit) => hit.kind === kind).length])),
  findings,
  skipped: skipped.slice(0, 200),
  errors,
}
writeFileSync(resolve(out), JSON.stringify(result, null, 2))
console.log(`secrets-sweep: ${findings.length} hits (${kinds.map((kind) => `${kind} ${result.counts[kind]}`).join(', ')}) | ${stats.trackedFiles} tracked, ${stats.ignoredFiles} ignored, ${stats.buildFiles} build files, ${result.coverage.commitsScanned}/${coverage.commitsTotal ?? '?'} commits${coverage.shallow ? ' (SHALLOW clone)' : ''} | ${rules.length} rules${errors.length ? ` | ${errors.length} notes` : ''} -> ${resolve(out)}`)
