#!/usr/bin/env node
// deps-enrich.mjs: one normalized list of vulnerable dependencies for /security-scan's sec-deps.
// Merges `npm audit --json` with an OSV lookup of the lockfile (the method OSV-Scanner uses),
// then adds FIRST EPSS scores and CISA KEV membership. No installs: Node 18+ fetch only.
//
//   node .claude/tools/security-scan/deps-enrich.mjs --out <file>
//        [--audit <npm-audit.json>] [--lock <package-lock.json>] [--osv-queries <queries.json>]
//        [--offline] [--no-osv] [--no-epss] [--no-kev]
//
//   --audit        output of `npm audit --json` (auditReportVersion 2)
//   --lock         package-lock.json v2/v3: tags every installed path runtime/dev/optional and, unless
//                  --no-osv/--offline, asks OSV about each package resolved from the PUBLIC npm
//                  registry. Packages from any other registry, git, file or link sources are never sent.
//   --osv-queries  other ecosystems, parsed from their lockfiles by the agent:
//                  [{ "ecosystem": "PyPI", "name": "django", "version": "4.2.1", "path": "poetry.lock" }]
//   --registry-meta  also read public-registry metadata for the direct dependencies, every vulnerable
//                  package and every package with install scripts: a locked version that is gone from
//                  the registry (taken down — a malware signal), deprecation, majors behind latest, an
//                  install script or lost provenance compared with the previous version, and — only for
//                  packages changed in the last 14 days — publish age and a new publisher
//   --offline      no network at all (same as --no-osv --no-epss --no-kev, no --registry-meta)
//
// Network, when allowed: api.osv.dev (package names + versions), api.first.org (CVE ids),
// www.cisa.gov (a public catalogue download; nothing sent), registry.npmjs.org (package names, for
// --registry-meta; only packages already resolved from that registry).

import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PUBLIC_NPM = /^https:\/\/registry\.npmjs\.org\//
const OSV = 'https://api.osv.dev/v1'
const EPSS = 'https://api.first.org/data/v1/epss'
const KEV = 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json'

const argv = process.argv.slice(2)
const flag = (name) => argv.includes(name)
const value = (name) => {
  const at = argv.indexOf(name)
  return at >= 0 ? argv[at + 1] : undefined
}
const out = value('--out')
if (!out) {
  console.error('usage: node deps-enrich.mjs --out <file> [--audit f] [--lock f] [--osv-queries f] [--offline] [--no-osv] [--no-epss] [--no-kev]')
  process.exit(1)
}
const offline = flag('--offline')
const useOsv = !offline && !flag('--no-osv')
const useEpss = !offline && !flag('--no-epss')
const useKev = !offline && !flag('--no-kev')
const useRegistry = !offline && flag('--registry-meta')
const errors = []

// Corporate networks often re-sign TLS with a root only the OS trusts, and Node ignores the OS
// store unless told otherwise. Re-run once with --use-system-ca where this Node supports it.
if ((useOsv || useEpss || useKev || useRegistry) && !process.execArgv.includes('--use-system-ca') && process.allowedNodeEnvironmentFlags.has('--use-system-ca') && !process.env.DEPS_ENRICH_CHILD) {
  const child = spawnSync(process.execPath, ['--use-system-ca', fileURLToPath(import.meta.url), ...argv], { stdio: 'inherit', env: { ...process.env, DEPS_ENRICH_CHILD: '1' } })
  process.exit(child.status ?? 1)
}

const readJson = (path) => JSON.parse(readFileSync(resolve(path), 'utf8'))

async function getJson(url, init = {}) {
  let response
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(30000) })
  } catch (error) {
    // "fetch failed" alone hides the reason; the cause carries it (e.g. a TLS trust failure).
    throw new Error(`${init.method ?? 'GET'} ${url.split('?')[0]}: ${error.cause?.code ?? error.cause?.message ?? error.message}`)
  }
  if (!response.ok) throw new Error(`${init.method ?? 'GET'} ${url.split('?')[0]} -> HTTP ${response.status}`)
  return response.json()
}

async function inBatches(items, size, work) {
  const results = []
  for (let at = 0; at < items.length; at += size) results.push(...(await work(items.slice(at, at + size))))
  return results
}

async function pool(items, concurrency, work) {
  const results = new Array(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (next < items.length) {
        const index = next++
        results[index] = await work(items[index])
      }
    }),
  )
  return results
}

const normalSeverity = (raw) => {
  const text = String(raw ?? '').toLowerCase()
  if (text === 'moderate') return 'medium'
  return ['critical', 'high', 'medium', 'low'].includes(text) ? text : null
}

// CVSS v3.x base score from a vector (FIRST CVSS v3.1 specification, section 7).
function cvss3Score(vector) {
  const parts = Object.fromEntries(String(vector).split('/').slice(1).map((part) => part.split(':')))
  const scopeChanged = parts.S === 'C'
  const weights = {
    AV: { N: 0.85, A: 0.62, L: 0.55, P: 0.2 },
    AC: { L: 0.77, H: 0.44 },
    PR: scopeChanged ? { N: 0.85, L: 0.68, H: 0.5 } : { N: 0.85, L: 0.62, H: 0.27 },
    UI: { N: 0.85, R: 0.62 },
    CIA: { H: 0.56, L: 0.22, N: 0 },
  }
  const av = weights.AV[parts.AV]
  const ac = weights.AC[parts.AC]
  const pr = weights.PR[parts.PR]
  const ui = weights.UI[parts.UI]
  const [c, i, a] = [parts.C, parts.I, parts.A].map((metric) => weights.CIA[metric])
  if ([av, ac, pr, ui, c, i, a].some((weight) => weight === undefined)) return null
  const iss = 1 - (1 - c) * (1 - i) * (1 - a)
  const impact = scopeChanged ? 7.52 * (iss - 0.029) - 3.25 * (iss - 0.02) ** 15 : 6.42 * iss
  const exploitability = 8.22 * av * ac * pr * ui
  if (impact <= 0) return 0
  const roundUp = (input) => {
    const integer = Math.round(input * 100000)
    return integer % 10000 === 0 ? integer / 100000 : (Math.floor(integer / 10000) + 1) / 10
  }
  return roundUp(Math.min(scopeChanged ? 1.08 * (impact + exploitability) : impact + exploitability, 10))
}

const bandOf = (score) => (score == null ? null : score >= 9 ? 'critical' : score >= 7 ? 'high' : score >= 4 ? 'medium' : score > 0 ? 'low' : 'none')

// ---- registry metadata ------------------------------------------------------------------------
const REGISTRY = 'https://registry.npmjs.org'
const DAY = 24 * 60 * 60 * 1000
const semverParts = (version) => {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(version ?? '')
  return match ? { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), pre: match[4] ?? null } : null
}
const semverCompare = (a, b) => {
  const x = semverParts(a)
  const y = semverParts(b)
  if (!x || !y) return 0
  for (const part of ['major', 'minor', 'patch']) if (x[part] !== y[part]) return x[part] - y[part]
  if (x.pre === y.pre) return 0
  if (x.pre === null) return 1
  if (y.pre === null) return -1
  return x.pre < y.pre ? -1 : 1
}
const encodeName = (name) => (name.startsWith('@') ? `@${encodeURIComponent(name.slice(1))}` : encodeURIComponent(name))

async function registryMeta(name, versions) {
  const abbreviated = await getJson(`${REGISTRY}/${encodeName(name)}`, { headers: { accept: 'application/vnd.npm.install-v1+json' } })
  const all = Object.keys(abbreviated.versions ?? {}).sort(semverCompare)
  const stable = all.filter((version) => !semverParts(version)?.pre)
  const latest = abbreviated['dist-tags']?.latest ?? null
  const recent = abbreviated.modified ? Date.now() - Date.parse(abbreviated.modified) < 14 * DAY : false
  // Publish times and publishers live only in the full document; fetch it only when a version could be new.
  const full = recent ? await getJson(`${REGISTRY}/${encodeName(name)}`).catch((error) => ({ error: error.message })) : null
  const out = {}
  for (const version of versions) {
    const entry = abbreviated.versions?.[version]
    const previous = stable.filter((candidate) => semverCompare(candidate, version) < 0).pop() ?? null
    const prior = previous ? abbreviated.versions[previous] : null
    const meta = {
      exists: Boolean(entry),
      // The lockfile proves the version was installed; gone from the registry = unpublished or taken down.
      removedFromRegistry: !entry,
      latest,
      majorsBehind: latest && semverParts(latest) && semverParts(version) ? Math.max(0, semverParts(latest).major - semverParts(version).major) : null,
      deprecated: entry?.deprecated ?? null,
      hasInstallScript: Boolean(entry?.hasInstallScript),
      installScriptAddedSince: entry?.hasInstallScript && prior && !prior.hasInstallScript ? previous : null,
      provenance: Boolean(entry?.dist?.attestations),
      provenanceLostSince: prior?.dist?.attestations && entry && !entry.dist?.attestations ? previous : null,
      registryModified: abbreviated.modified ?? null,
    }
    if (full && !full.error) {
      const published = full.time?.[version] ?? null
      meta.publishedAt = published
      meta.ageDays = published ? Math.round(((Date.now() - Date.parse(published)) / DAY) * 10) / 10 : null
      meta.publisher = full.versions?.[version]?._npmUser?.name ?? null
      const earlier = stable.filter((candidate) => semverCompare(candidate, version) < 0).slice(-5)
      const publishers = earlier.map((candidate) => full.versions?.[candidate]?._npmUser?.name).filter(Boolean)
      meta.newPublisher = Boolean(meta.publisher && publishers.length && !publishers.includes(meta.publisher))
    } else if (full?.error) {
      meta.fullDocumentError = full.error
    }
    out[version] = meta
  }
  return out
}

// ---- lockfile -------------------------------------------------------------------------------
function readLock(path) {
  const lock = readJson(path)
  const installs = []
  for (const [key, entry] of Object.entries(lock.packages ?? {})) {
    if (!key || entry.link) continue
    const name = entry.name ?? key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length)
    if (!entry.version) continue
    const scope = entry.dev ? 'dev' : entry.devOptional ? 'dev-or-optional' : entry.optional ? 'optional' : 'runtime'
    installs.push({ path: key, name, version: entry.version, scope, resolved: entry.resolved ?? null, hasInstallScript: Boolean(entry.hasInstallScript), license: entry.license ?? null })
  }
  return { lockfileVersion: lock.lockfileVersion, installs }
}

// ---- npm audit --------------------------------------------------------------------------------
function readAudit(path) {
  const audit = readJson(path)
  if (audit.auditReportVersion !== 2) errors.push(`npm audit report version ${audit.auditReportVersion ?? 'unknown'}; expected 2`)
  const entries = []
  for (const [name, entry] of Object.entries(audit.vulnerabilities ?? {})) {
    const advisories = (entry.via ?? []).filter((via) => typeof via === 'object')
    entries.push({
      name,
      severity: normalSeverity(entry.severity),
      isDirect: Boolean(entry.isDirect),
      range: entry.range ?? null,
      nodes: entry.nodes ?? [],
      effects: entry.effects ?? [],
      fixAvailable: entry.fixAvailable ?? null,
      viaPackages: (entry.via ?? []).filter((via) => typeof via === 'string'),
      advisories: advisories.map((via) => ({
        id: String(via.url ?? '').match(/GHSA(-[23456789cfghjmpqrvwx]{4}){3}/i)?.[0]?.toUpperCase() ?? `npm-${via.source}`,
        title: via.title ?? null,
        url: via.url ?? null,
        severity: normalSeverity(via.severity),
        cwe: via.cwe ?? [],
        cvss: via.cvss?.vectorString ? { vector: via.cvss.vectorString, score: via.cvss.score ?? cvss3Score(via.cvss.vectorString) } : null,
        range: via.range ?? null,
      })),
    })
  }
  return { metadata: audit.metadata ?? null, entries }
}

// ---- OSV --------------------------------------------------------------------------------------
async function osvQuery(queries) {
  const hits = []
  await inBatches(queries, 500, async (batch) => {
    let pending = batch.map((query) => ({ query, token: undefined }))
    while (pending.length) {
      const body = { queries: pending.map(({ query, token }) => ({ package: { name: query.name, ecosystem: query.ecosystem }, version: query.version, ...(token ? { page_token: token } : {}) })) }
      const response = await getJson(`${OSV}/querybatch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      const again = []
      response.results.forEach((result, index) => {
        for (const vuln of result.vulns ?? []) hits.push({ ...pending[index].query, id: vuln.id })
        if (result.next_page_token) again.push({ query: pending[index].query, token: result.next_page_token })
      })
      pending = again
    }
    return []
  })
  return hits
}

function fixedVersions(osvVuln, name) {
  const fixed = new Set()
  for (const affected of osvVuln.affected ?? []) {
    if (affected.package?.name !== name) continue
    for (const range of affected.ranges ?? []) for (const event of range.events ?? []) if (event.fixed) fixed.add(event.fixed)
  }
  return [...fixed]
}

function fromOsv(vuln, name) {
  const v3 = (vuln.severity ?? []).find((entry) => entry.type === 'CVSS_V3')
  const v4 = (vuln.severity ?? []).find((entry) => entry.type === 'CVSS_V4')
  const score = v3 ? cvss3Score(v3.score) : null
  return {
    id: vuln.id,
    aliases: vuln.aliases ?? [],
    title: vuln.summary ?? null,
    url: vuln.id.startsWith('GHSA-') ? `https://github.com/advisories/${vuln.id}` : `https://osv.dev/vulnerability/${vuln.id}`,
    // Malware entries carry no CVSS; a malicious package installed is Critical by definition.
    severity: vuln.id.startsWith('MAL-') ? 'critical' : normalSeverity(vuln.database_specific?.severity) ?? bandOf(score),
    cvss: v3 ? { vector: v3.score, score, version: '3' } : v4 ? { vector: v4.score, score: null, version: '4' } : null,
    cwe: vuln.database_specific?.cwe_ids ?? [],
    malicious: vuln.id.startsWith('MAL-'),
    fixed: fixedVersions(vuln, name),
    published: vuln.published ?? null,
    withdrawn: vuln.withdrawn ?? null,
  }
}

// ---- main ------------------------------------------------------------------------------------
const auditPath = value('--audit')
const lockPath = value('--lock')
const queriesPath = value('--osv-queries')
const audit = auditPath ? readAudit(auditPath) : null
const lock = lockPath ? readLock(lockPath) : null

const packages = new Map() // key name@version
const keyOf = (name, version) => `${name}@${version ?? '?'}`
function packageEntry(name, version, extra = {}) {
  const key = keyOf(name, version)
  if (!packages.has(key)) packages.set(key, { name, version: version ?? null, paths: [], scopes: new Set(), isDirect: null, fixAvailable: null, advisories: new Map(), ...extra })
  return packages.get(key)
}
const installsByName = new Map()
for (const install of lock?.installs ?? []) {
  if (!installsByName.has(install.name)) installsByName.set(install.name, [])
  installsByName.get(install.name).push(install)
}

for (const entry of audit?.entries ?? []) {
  if (!entry.advisories.length) continue // only affected through another package: reported under that one
  // npm audit's `nodes` are the install paths that are actually vulnerable; a package installed at
  // several versions must not have its safe copies reported. Fall back to every copy only without them.
  const allInstalls = installsByName.get(entry.name) ?? []
  const vulnerablePaths = new Set((entry.nodes ?? []).map((node) => node.replace(/\\/g, '/')))
  const installs = vulnerablePaths.size ? allInstalls.filter((install) => vulnerablePaths.has(install.path)) : allInstalls
  const versions = installs.length ? [...new Set(installs.map((install) => install.version))] : [null]
  for (const version of versions) {
    const target = packageEntry(entry.name, version)
    target.isDirect = entry.isDirect
    target.fixAvailable = entry.fixAvailable
    for (const install of installs.filter((item) => item.version === version)) {
      target.paths.push(install.path)
      target.scopes.add(install.scope)
    }
    for (const advisory of entry.advisories) target.advisories.set(advisory.id, { ...advisory, aliases: [], malicious: false, fixed: [], found_by: ['npm-audit'] })
  }
}

const queries = []
let skippedPrivate = 0
if (lock) {
  const seen = new Set()
  for (const install of lock.installs) {
    if (!install.resolved || !PUBLIC_NPM.test(install.resolved)) {
      skippedPrivate += 1
      continue
    }
    const key = keyOf(install.name, install.version)
    if (seen.has(key)) continue
    seen.add(key)
    queries.push({ ecosystem: 'npm', name: install.name, version: install.version })
  }
}
if (queriesPath) for (const query of readJson(queriesPath)) queries.push(query)

let osvStatus = useOsv ? 'not needed' : 'disabled'
if (useOsv && queries.length) {
  try {
    const hits = await osvQuery(queries)
    const ids = [...new Set(hits.map((hit) => hit.id))]
    const details = new Map()
    await pool(ids, 8, async (id) => {
      try {
        details.set(id, await getJson(`${OSV}/vulns/${encodeURIComponent(id)}`))
      } catch (error) {
        errors.push(`OSV details ${id}: ${error.message}`)
      }
    })
    for (const hit of hits) {
      const vuln = details.get(hit.id)
      if (!vuln) continue
      const target = packageEntry(hit.name, hit.version, hit.ecosystem !== 'npm' ? { ecosystem: hit.ecosystem, manifest: hit.path ?? null } : {})
      for (const install of (installsByName.get(hit.name) ?? []).filter((item) => item.version === hit.version)) {
        if (!target.paths.includes(install.path)) target.paths.push(install.path)
        target.scopes.add(install.scope)
      }
      const advisory = fromOsv(vuln, hit.name)
      // One flaw is often published under several ids (GHSA, PYSEC, CVE): same id or any shared alias = same advisory.
      const idsOf = (entry) => new Set([entry.id, ...(entry.aliases ?? [])])
      const mine = idsOf(advisory)
      const known = [...target.advisories.values()].find((existing) => [...idsOf(existing)].some((id) => mine.has(id)))
      if (known) {
        // Prefer the GitHub advisory as the primary id: it carries the reviewed severity and a readable page.
        if (advisory.id.startsWith('GHSA-') && !known.id.startsWith('GHSA-')) {
          known.aliases = [known.id, ...known.aliases]
          known.id = advisory.id
          known.url = advisory.url
          known.title = advisory.title ?? known.title
          known.severity = advisory.severity ?? known.severity
        }
        known.aliases = [...new Set([...known.aliases, ...advisory.aliases])].filter((id) => id !== known.id)
        known.fixed = advisory.fixed
        known.malicious ||= advisory.malicious
        known.cwe = known.cwe?.length ? known.cwe : advisory.cwe
        known.cvss ??= advisory.cvss
        known.published ??= advisory.published
        known.found_by = [...new Set([...known.found_by, 'osv'])]
      } else {
        target.advisories.set(advisory.id, { ...advisory, found_by: ['osv'] })
      }
    }
    osvStatus = `queried ${queries.length} public packages, ${ids.length} advisories matched`
  } catch (error) {
    osvStatus = `error: ${error.message}`
    errors.push(`OSV: ${error.message}`)
  }
}

const cves = new Set()
for (const target of packages.values())
  for (const advisory of target.advisories.values()) for (const id of [advisory.id, ...(advisory.aliases ?? [])]) if (/^CVE-\d{4}-\d+$/.test(id)) cves.add(id)

const epss = new Map()
let epssStatus = useEpss ? 'not needed' : 'disabled'
if (useEpss && cves.size) {
  try {
    await inBatches([...cves], 50, async (batch) => {
      const response = await getJson(`${EPSS}?cve=${batch.join(',')}`)
      for (const row of response.data ?? []) epss.set(row.cve, { score: Number(row.epss), percentile: Number(row.percentile), date: row.date })
      return []
    })
    epssStatus = `scored ${epss.size} of ${cves.size} CVEs`
  } catch (error) {
    epssStatus = `error: ${error.message}`
    errors.push(`EPSS: ${error.message}`)
  }
}

const kev = new Map()
let kevStatus = useKev ? 'not needed' : 'disabled'
if (useKev && cves.size) {
  try {
    const catalogue = await getJson(KEV)
    for (const item of catalogue.vulnerabilities ?? []) kev.set(item.cveID, { dateAdded: item.dateAdded, ransomware: item.knownRansomwareCampaignUse ?? null, dueDate: item.dueDate ?? null })
    kevStatus = `catalogue ${catalogue.catalogVersion ?? ''} (${catalogue.dateReleased ?? ''}), ${[...cves].filter((cve) => kev.has(cve)).length} of ${cves.size} CVEs listed`
  } catch (error) {
    kevStatus = `error: ${error.message}`
    errors.push(`KEV: ${error.message}`)
  }
}

// Registry metadata for the packages that matter most: direct dependencies, anything with an
// advisory, anything that runs install scripts. Only packages resolved from the public registry.
const registry = {}
let registryStatus = useRegistry ? 'not needed' : 'disabled'
if (useRegistry && lock) {
  const lockJson = readJson(lockPath)
  const root = lockJson.packages?.[''] ?? {}
  const direct = new Set(Object.keys({ ...root.dependencies, ...root.devDependencies, ...root.optionalDependencies, ...root.peerDependencies }))
  const wanted = new Map()
  const want = (install) => {
    if (!install.resolved || !PUBLIC_NPM.test(install.resolved)) return
    if (!wanted.has(install.name)) wanted.set(install.name, new Set())
    wanted.get(install.name).add(install.version)
  }
  for (const install of lock.installs) {
    const isDirect = direct.has(install.name) && install.path === `node_modules/${install.name}`
    if (isDirect || install.hasInstallScript || packages.has(keyOf(install.name, install.version))) want(install)
  }
  const names = [...wanted.keys()]
  await pool(names, 8, async (name) => {
    try {
      const meta = await registryMeta(name, [...wanted.get(name)])
      for (const [version, value] of Object.entries(meta)) registry[keyOf(name, version)] = { direct: direct.has(name), ...value }
    } catch (error) {
      errors.push(`registry ${name}: ${error.message}`)
    }
  })
  registryStatus = `read metadata for ${names.length} packages`
}
const registryFlags = Object.entries(registry)
  .filter(([, meta]) => meta.removedFromRegistry || meta.installScriptAddedSince || meta.provenanceLostSince || meta.newPublisher || (meta.ageDays != null && meta.ageDays < 7) || meta.deprecated)
  .map(([key, meta]) => ({ package: key, ...meta }))

const severityRank = { critical: 4, high: 3, medium: 2, low: 1 }
const result = [...packages.values()]
  .map((target) => {
    const advisories = [...target.advisories.values()].map((advisory) => {
      const ids = [advisory.id, ...(advisory.aliases ?? [])].filter((id) => /^CVE-/.test(id))
      const best = ids.map((id) => epss.get(id)).filter(Boolean).sort((a, b) => b.score - a.score)[0] ?? null
      const listed = ids.map((id) => kev.get(id)).find(Boolean) ?? null
      return { ...advisory, cves: ids, epss: best, kev: listed }
    })
    const scopes = [...target.scopes]
    return {
      name: target.name,
      version: target.version,
      ecosystem: target.ecosystem ?? 'npm',
      manifest: target.manifest ?? null,
      scope: scopes.includes('runtime') ? 'runtime' : scopes[0] ?? 'unknown',
      scopes,
      paths: target.paths.slice(0, 20),
      pathCount: target.paths.length,
      isDirect: target.isDirect,
      fixAvailable: target.fixAvailable,
      hasInstallScript: (installsByName.get(target.name) ?? []).some((install) => install.version === target.version && install.hasInstallScript),
      registry: registry[keyOf(target.name, target.version)] ?? null,
      worst: advisories.reduce((worst, advisory) => (severityRank[advisory.severity] ?? 0) > (severityRank[worst] ?? 0) ? advisory.severity : worst, null),
      malicious: advisories.some((advisory) => advisory.malicious),
      advisories,
    }
  })
  .filter((target) => target.advisories.length)
  .sort((a, b) => Number(b.malicious) - Number(a.malicious) || (severityRank[b.worst] ?? 0) - (severityRank[a.worst] ?? 0) || a.name.localeCompare(b.name))

const summary = {
  generated: new Date().toISOString(),
  sources: {
    npm_audit: auditPath ? { file: auditPath, metadata: audit?.metadata ?? null } : null,
    lockfile: lockPath ? { file: lockPath, lockfileVersion: lock?.lockfileVersion ?? null, installs: lock?.installs.length ?? 0, notSentToOsv: skippedPrivate } : null,
    osv: osvStatus,
    epss: epssStatus,
    kev: kevStatus,
    registry: registryStatus,
  },
  registryFlags,
  counts: {
    vulnerablePackages: result.length,
    advisories: result.reduce((sum, target) => sum + target.advisories.length, 0),
    malicious: result.filter((target) => target.malicious).length,
    runtime: result.filter((target) => target.scope === 'runtime').length,
    kev: result.filter((target) => target.advisories.some((advisory) => advisory.kev)).length,
  },
  installScripts: (lock?.installs ?? []).filter((install) => install.hasInstallScript).map((install) => `${install.name}@${install.version} (${install.scope})`),
  nonPublicSources: (lock?.installs ?? [])
    .filter((install) => install.resolved && !PUBLIC_NPM.test(install.resolved))
    .map((install) => `${install.name}@${install.version} <- ${install.resolved.replace(/\/\/[^@/]*@/, '//***@')}`)
    .slice(0, 200),
  packages: result,
  errors,
}
writeFileSync(resolve(out), JSON.stringify(summary, null, 2))
console.log(
  `deps-enrich: ${summary.counts.vulnerablePackages} vulnerable packages, ${summary.counts.advisories} advisories (${summary.counts.malicious} malicious, ${summary.counts.kev} in KEV) | osv: ${osvStatus} | epss: ${epssStatus} | kev: ${kevStatus} | registry: ${registryStatus}, ${registryFlags.length} flags${errors.length ? ` | ${errors.length} errors` : ''} -> ${resolve(out)}`,
)
