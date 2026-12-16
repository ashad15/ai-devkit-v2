#!/usr/bin/env node
// appcheck.mjs: start the app locally (optional), run a passive HTTP probe, browser checks and
// screenshots against it, then stop it. Used by /security-scan (sec-web, screenshots, fix
// validation). Loopback only: it refuses any URL that is not 127.0.0.1, localhost or ::1, and the
// browser answers every request for another host with an empty 204 instead of sending it.
//
//   node .claude/tools/security-scan/appcheck.mjs --config <plan.json>
//
// The plan (written by the coordinator); every section is optional:
// {
//   "repo": "<absolute repo root>",                 // default: the current directory
//   "out":  "<absolute path of the result JSON>",    // default: appcheck.json beside the plan
//   "base": "http://127.0.0.1:5199",                // default: start.url
//   "start": { "cmd": "npm run dev -- --host 127.0.0.1 --port 5199 --strictPort",
//              "env": { "VITE_BFF_ORIGIN": "" }, "url": "http://127.0.0.1:5199/",
//              "timeoutSec": 120, "log": "<absolute log path>" },
//   "probe": { "preset": "web",                      // the standard passive request set (sec-web § Probe)
//              "deepRoute": "/some/deep/route?x=1",  // a real SPA route, for the fallback check
//              "skipPrefixes": ["/bff"],             // paths proxied to a backend: never requested
//              "requests": [ { "name": "bff-cors-evil", "method": "GET", "path": "/bff/x", "headers": {} } ],
//              "bodyBytes": 2048 },
//   "browser": { "pages": [ { "name": "home", "path": "/", "settleMs": 1000 } ],
//                "viewport": { "width": 1440, "height": 900 }, "serviceWorkers": "block" },
//   "shots":   { "dir": "<absolute dir>", "viewport": { "width": 1440, "height": 900 }, "serviceWorkers": "block",
//                "items": [ { "id": "3", "path": "/dashboard", "waitFor": "main",
//                             "actions": [ { "click": "text=Assistant" }, { "waitFor": "aside" } ],
//                             "selector": null, "fullPage": false, "settleMs": 800 } ] }
// }
//
// Exit codes: 0 the plan ran (a step can still report its own error in the result);
// 1 bad usage or config; 2 the server never answered (or something else already answered).

import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createWriteStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])
const DEFAULT_VIEWPORT = { width: 1440, height: 900 }

function die(code, message) {
  console.error(`appcheck: ${message}`)
  process.exit(code)
}

function configPathFrom(argv) {
  const at = argv.indexOf('--config')
  if (at < 0 || !argv[at + 1]) die(1, 'usage: node appcheck.mjs --config <plan.json>')
  return resolve(argv[at + 1])
}

class PlanError extends Error {}

/** The only hosts this tool will talk to: the copy of the app it started on this machine. */
function loopbackUrl(value, what) {
  let url
  try {
    url = new URL(value)
  } catch {
    throw new PlanError(`${what} is not a URL: ${value}`)
  }
  if (!['http:', 'https:'].includes(url.protocol) || !LOOPBACK.has(url.hostname)) {
    throw new PlanError(`${what} must be a loopback http(s) URL, got ${value}`)
  }
  return url
}

const isLoopback = (value) => {
  try {
    return LOOPBACK.has(new URL(value).hostname)
  } catch {
    return false
  }
}

async function answers(url) {
  try {
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(3000) })
    await response.arrayBuffer().catch(() => undefined)
    return response.status
  } catch {
    return null
  }
}

function startServer(start, repo, logPath) {
  mkdirSync(dirname(logPath), { recursive: true })
  const log = createWriteStream(logPath)
  const child = spawn(start.cmd, {
    cwd: start.cwd ? resolve(repo, start.cwd) : repo,
    // An empty string must reach the child as an empty variable: a blank origin is how some
    // repos select their mock mode, and it has to win over a value in a local .env file.
    env: { ...process.env, ...(start.env ?? {}) },
    shell: true,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  child.stdout.pipe(log)
  child.stderr.pipe(log)
  return child
}

/** Kills the whole tree: `npm run dev` leaves its real server as a grandchild. */
function stopServer(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  } else {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {
      // already gone
    }
  }
}

async function waitUntilUp(url, timeoutMs, child) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (child.exitCode !== null) return { ok: false, reason: `the start command exited with code ${child.exitCode}` }
    const status = await answers(url)
    if (status !== null) return { ok: true, status }
    await delay(500)
  }
  return { ok: false, reason: `no answer from ${url} within ${Math.round(timeoutMs / 1000)}s` }
}

// ---- probe ---------------------------------------------------------------------------------------
/**
 * One raw HTTP exchange. node:http rather than fetch: fetch merges duplicate headers and refuses
 * TRACE, and both matter here. Never follows redirects.
 */
function exchange(url, method, headers, bodyBytes) {
  return new Promise((done) => {
    const started = Date.now()
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest
    const req = send(url, { method, headers, timeout: 15000, rejectUnauthorized: false }, (res) => {
      const chunks = []
      let length = 0
      const hash = createHash('sha256')
      res.on('data', (chunk) => {
        hash.update(chunk)
        length += chunk.length
        if (Buffer.concat(chunks).length < bodyBytes) chunks.push(chunk)
      })
      res.on('end', () => {
        const names = []
        for (let at = 0; at < res.rawHeaders.length; at += 2) names.push(res.rawHeaders[at].toLowerCase())
        const merged = {}
        for (const [name, value] of Object.entries(res.headers)) if (name !== 'set-cookie') merged[name] = Array.isArray(value) ? value.join(', ') : value
        const body = Buffer.concat(chunks)
        const text = /^(text\/|application\/(json|javascript|xml|manifest))/i.test(String(res.headers['content-type'] ?? 'text/')) ? body.toString('utf8').slice(0, bodyBytes) : `[${res.headers['content-type']}: ${length} bytes]`
        done({
          status: res.statusCode,
          headers: merged,
          duplicateHeaders: [...new Set(names.filter((name, index) => names.indexOf(name) !== index && name !== 'set-cookie'))],
          setCookie: res.headers['set-cookie'] ?? [],
          bodyLength: length,
          sha256: hash.digest('hex'),
          bodyStart: text,
          ms: Date.now() - started,
        })
      })
      res.on('error', (error) => done({ error: String(error) }))
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', (error) => done({ error: String(error) }))
    req.end()
  })
}

/** What a real file at these paths would contain: a 200 without it is the SPA fallback. */
const SIGNATURES = [
  { test: /\/\.git\/HEAD$/, name: 'git HEAD', re: /^ref: refs\//m },
  { test: /\/\.git\/config$/, name: 'git config', re: /^\[core\]/m },
  { test: /\/\.env(\.[\w.-]+)?$/, name: 'env file', re: /^[A-Z_][A-Z0-9_]*=/m },
  { test: /\/\.npmrc$/, name: 'npmrc', re: /(_authToken|registry\s*=|always-auth)/ },
  { test: /\.map$/, name: 'source map', re: /"version"\s*:\s*3[\s\S]*"mappings"|"mappings"[\s\S]*"version"\s*:\s*3/ },
  { test: /\/package\.json$/, name: 'package.json', re: /"(name|dependencies|scripts)"\s*:/ },
  { test: /\/manifest\.json$/, name: 'build manifest', re: /"file"\s*:\s*"/ },
  { test: /\/\.DS_Store$/, name: 'DS_Store', re: /Bud1/ },
  { test: /\/assets\/$/, name: 'directory listing', re: /Index of|<title>[^<]*listing|<a href="[^"]+\.(js|css)">/i },
  { test: /\/\.well-known\/security\.txt$/, name: 'security.txt', re: /^Contact:/im },
]

function assetPaths(html, base) {
  const found = { js: [], css: [] }
  for (const match of html.matchAll(/<(script|link)\b[^>]*?(?:src|href)=["']([^"']+)["'][^>]*>/gi)) {
    const [, tag, ref] = match
    let url
    try {
      url = new URL(ref, base)
    } catch {
      continue
    }
    if (!isLoopback(url.href)) continue
    if (tag.toLowerCase() === 'script' && /\.m?js(\?|$)/.test(url.pathname)) found.js.push(url.pathname)
    if (tag.toLowerCase() === 'link' && /\.css(\?|$)/.test(url.pathname)) found.css.push(url.pathname)
  }
  return found
}

function webPreset(probe, rootHtml, base) {
  const rand = randomBytes(4).toString('hex')
  const hostile = 'https://evil.example'
  const assets = assetPaths(rootHtml, base)
  const list = [
    { name: 'root-again', path: '/', headers: { Accept: 'text/html' }, purpose: 'nonce must change per response' },
    { name: 'head-root', method: 'HEAD', path: '/' },
    { name: 'index-html', path: '/index.html' },
    { name: 'deep-route', path: probe.deepRoute ?? `/deep/route-${rand}?x=1`, headers: { Accept: 'text/html' } },
    ...assets.js.slice(0, 1).map((path) => ({ name: 'js-asset', path })),
    ...assets.css.slice(0, 1).map((path) => ({ name: 'css-asset', path })),
    ...assets.js.slice(0, 1).map((path) => ({ name: 'js-source-map', path: `${path}.map` })),
    { name: 'missing-page', path: `/no-such-${rand}`, headers: { Accept: 'text/html' } },
    { name: 'missing-js', path: `/assets/no-such-${rand}.js` },
    { name: 'missing-css', path: `/${rand}.css` },
    { name: 'git-head', path: '/.git/HEAD' },
    { name: 'git-config', path: '/.git/config' },
    { name: 'env', path: '/.env' },
    { name: 'env-local', path: '/.env.local' },
    { name: 'npmrc', path: '/.npmrc' },
    { name: 'ds-store', path: '/.DS_Store' },
    { name: 'vite-manifest', path: '/.vite/manifest.json' },
    { name: 'package-json', path: '/package.json' },
    { name: 'backup-index', path: '/index.html.bak' },
    { name: 'build-zip', path: '/dist.zip' },
    { name: 'assets-listing', path: '/assets/' },
    { name: 'robots', path: '/robots.txt' },
    { name: 'security-txt', path: '/.well-known/security.txt' },
    { name: 'cors-preflight-hostile', method: 'OPTIONS', path: '/', headers: { Origin: hostile, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } },
    { name: 'cors-get-hostile', path: '/', headers: { Origin: hostile, Accept: 'text/html' } },
    { name: 'cors-get-null', path: '/', headers: { Origin: 'null', Accept: 'text/html' } },
    { name: 'bad-encoding-1', path: '/%' },
    { name: 'bad-encoding-2', path: '/%E0%A4%A' },
    { name: 'trace', method: 'TRACE', path: '/' },
  ]
  return list
}

async function runProbe(probe, base) {
  const bodyBytes = probe.bodyBytes ?? 2048
  const skip = (path) => (probe.skipPrefixes ?? []).some((prefix) => path.startsWith(prefix))
  const one = async (request) => {
    const method = (request.method ?? 'GET').toUpperCase()
    const path = request.path ?? '/'
    if (skip(path)) return { name: request.name, method, path, skipped: 'proxied to a backend (skipPrefixes)' }
    try {
      const url = loopbackUrl(new URL(path, base).href, `probe request ${request.name}`)
      const result = await exchange(url, method, request.headers ?? {}, bodyBytes)
      return { name: request.name, method, path, requestHeaders: request.headers ?? {}, purpose: request.purpose, ...result }
    } catch (error) {
      return { name: request.name, method, path, error: String(error.message ?? error) }
    }
  }
  const results = []
  let shell = null
  if (probe.preset === 'web') {
    const root = await one({ name: 'root', path: '/', headers: { Accept: 'text/html' } })
    results.push(root)
    shell = root.sha256 ?? null
    for (const request of webPreset(probe, root.bodyStart ?? '', base)) results.push(await one(request))
  }
  for (const request of probe.requests ?? []) results.push(await one(request))
  for (const result of results) {
    if (!result.sha256) continue
    result.sameAsShell = shell !== null && result.name !== 'root' && result.sha256 === shell
    const signature = SIGNATURES.find((entry) => entry.test.test(result.path.split('?')[0]))
    if (signature) result.signature = { name: signature.name, matched: result.status === 200 && !result.sameAsShell && signature.re.test(result.bodyStart ?? '') }
  }
  const nonce = (text) => /nonce-([A-Za-z0-9+/=_-]+)/.exec(text ?? '')?.[1] ?? null
  const first = results.find((result) => result.name === 'root')
  const second = results.find((result) => result.name === 'root-again')
  return {
    shellSha256: shell,
    nonceRepeats: first && second && nonce(first.headers?.['content-security-policy']) ? nonce(first.headers['content-security-policy']) === nonce(second.headers?.['content-security-policy']) : null,
    exposures: results.filter((result) => result.signature?.matched).map((result) => `${result.path} (${result.signature.name})`),
    results,
  }
}

// ---- browser --------------------------------------------------------------------------------------
function loadPlaywright(repo) {
  const requireFromRepo = createRequire(join(repo, 'package.json'))
  for (const name of ['playwright', '@playwright/test', 'playwright-core']) {
    try {
      const module = requireFromRepo(name)
      if (module?.chromium) return { chromium: module.chromium, package: name }
    } catch {
      // try the next package name
    }
  }
  return null
}

function launchError(error) {
  const text = String(error)
  return /Executable doesn't exist|browserType\.launch/i.test(text)
    ? "Playwright's browser is not installed for this repo's Playwright version (installing it is a download, so it was not done)"
    : text.slice(0, 300)
}

/** Every request for another host is answered locally with an empty 204 and written down. */
async function confine(context, blocked) {
  await context.route('**/*', (route) => {
    const request = route.request()
    if (isLoopback(request.url()) || /^(data|blob):/.test(request.url())) return route.continue()
    blocked.push({ url: request.url().split('?')[0], type: request.resourceType(), method: request.method(), hasBody: Boolean(request.postData()) })
    return route.fulfill({ status: 204, body: '' })
  })
}

async function runBrowser(chromium, config, base) {
  const browser = await chromium.launch({ headless: true })
  try {
    const context = await browser.newContext({ viewport: config.viewport ?? DEFAULT_VIEWPORT, ignoreHTTPSErrors: true, serviceWorkers: config.serviceWorkers ?? 'block' })
    const blocked = []
    await confine(context, blocked)
    await context.addInitScript(() => {
      window.__securityViolations = []
      document.addEventListener('securitypolicyviolation', (event) => {
        window.__securityViolations.push({ directive: event.effectiveDirective || event.violatedDirective, blocked: event.blockedURI, source: event.sourceFile, line: event.lineNumber, disposition: event.disposition })
      })
    })
    const pages = []
    for (const target of config.pages ?? []) {
      const page = await context.newPage()
      const consoleMessages = []
      const failed = []
      page.on('console', (message) => {
        if (['error', 'warning'].includes(message.type())) consoleMessages.push({ type: message.type(), text: message.text().slice(0, 500) })
      })
      page.on('requestfailed', (request) => failed.push({ url: request.url().split('?')[0], error: request.failure()?.errorText ?? '' }))
      let status = null
      let error = null
      let documentHeaders = null
      try {
        const url = loopbackUrl(new URL(target.path ?? '/', base).href, `browser page ${target.name}`)
        const response = await page.goto(url.href, { waitUntil: 'networkidle', timeout: 45000 })
        status = response?.status() ?? null
        documentHeaders = response ? await response.allHeaders() : null
      } catch (caught) {
        error = String(caught).slice(0, 300)
      }
      await page.waitForTimeout(target.settleMs ?? 1000)
      // Key names and sizes only: values could be user data, and the report must not carry it.
      const state = await page
        .evaluate(() => {
          const listing = (store) =>
            Object.keys(store).map((key) => {
              const value = store.getItem(key) ?? ''
              return { key, length: value.length, looksLikeJwt: /^ey[\w-]+\.[\w-]+\./.test(value), looksLikeToken: /(token|bearer|secret|session)/i.test(key) }
            })
          const frame = document.body.appendChild(document.createElement('iframe'))
          const clean = new Set(Object.keys(frame.contentWindow))
          frame.remove()
          return {
            localStorage: listing(localStorage),
            sessionStorage: listing(sessionStorage),
            readableCookieNames: document.cookie ? document.cookie.split(';').map((pair) => pair.split('=')[0].trim()) : [],
            appGlobals: Object.keys(window).filter((key) => !clean.has(key) && !key.startsWith('__security')).slice(0, 100),
            scripts: [...document.scripts].map((script) => ({ src: script.src ? script.src.split('?')[0] : '(inline)', integrity: script.integrity || null, crossOrigin: script.crossOrigin || null, nonce: Boolean(script.nonce) })).slice(0, 100),
            iframes: [...document.querySelectorAll('iframe')].map((iframe) => ({ src: iframe.src.split('?')[0], sandbox: iframe.getAttribute('sandbox'), srcdoc: iframe.hasAttribute('srcdoc') })),
            blankTargetRels: [...document.querySelectorAll('a[target=_blank]')].map((anchor) => anchor.rel || '(none)').slice(0, 50),
            metaCsp: document.querySelector('meta[http-equiv="Content-Security-Policy" i]')?.content ?? null,
            violations: window.__securityViolations ?? [],
          }
        })
        .catch((caught) => ({ error: String(caught).slice(0, 300) }))
      pages.push({ name: target.name, path: target.path ?? '/', status, error, documentHeaders, console: consoleMessages.slice(0, 50), failedRequests: failed.slice(0, 50), ...state })
      await page.close()
    }
    const cookies = (await context.cookies()).map((cookie) => ({ name: cookie.name, domain: cookie.domain, path: cookie.path, secure: cookie.secure, httpOnly: cookie.httpOnly, sameSite: cookie.sameSite, expires: cookie.expires, valueLength: cookie.value.length }))
    return { pages, cookies, blockedOffHost: [...new Map(blocked.map((entry) => [`${entry.method} ${entry.url}`, entry])).values()].slice(0, 200) }
  } finally {
    await browser.close()
  }
}

async function runShots(chromium, config, base) {
  mkdirSync(config.dir, { recursive: true })
  const browser = await chromium.launch({ headless: true })
  const results = []
  try {
    const context = await browser.newContext({ viewport: config.viewport ?? DEFAULT_VIEWPORT, deviceScaleFactor: 1, serviceWorkers: config.serviceWorkers ?? 'block' })
    await confine(context, [])
    for (const item of config.items ?? []) {
      const page = await context.newPage()
      const file = join(config.dir, `${String(item.id).replace(/[^\w.-]/g, '_')}.jpg`)
      try {
        const url = loopbackUrl(new URL(item.path ?? '/', base).href, `shot ${item.id}`)
        await page.goto(url.href, { waitUntil: 'networkidle', timeout: 45000 })
        for (const action of item.actions ?? []) {
          if (action.click) await page.locator(action.click).first().click({ timeout: 10000 })
          if (action.waitFor) await page.locator(action.waitFor).first().waitFor({ timeout: 15000 })
          if (action.wait) await page.waitForTimeout(Math.min(Number(action.wait) || 0, 5000))
        }
        if (item.waitFor) await page.locator(item.waitFor).first().waitFor({ timeout: 15000 })
        await page.waitForTimeout(item.settleMs ?? 800)
        const options = { path: file, type: 'jpeg', quality: 72 }
        if (item.selector) await page.locator(item.selector).first().screenshot(options)
        else await page.screenshot({ ...options, fullPage: Boolean(item.fullPage) })
        results.push({ id: String(item.id), ok: true, file })
      } catch (error) {
        results.push({ id: String(item.id), ok: false, error: String(error).slice(0, 300) })
      } finally {
        await page.close()
      }
    }
  } finally {
    await browser.close()
  }
  return results
}

// ---- main -----------------------------------------------------------------------------------------
const configPath = configPathFrom(process.argv.slice(2))
let plan
try {
  plan = JSON.parse(readFileSync(configPath, 'utf8'))
} catch (error) {
  die(1, `cannot read ${configPath}: ${error.message}`)
}
const repo = resolve(plan.repo ?? process.cwd())
const outPath = plan.out ? resolve(plan.out) : join(dirname(configPath), 'appcheck.json')
let base
try {
  base = loopbackUrl(plan.base ?? plan.start?.url ?? '', 'base').href
  if (plan.start) loopbackUrl(plan.start.url, 'start.url')
} catch (error) {
  die(1, error.message)
}
const result = { started: new Date().toISOString(), repo, base, node: process.version, steps: {} }

let child = null
const stop = () => stopServer(child)
// Whatever ends this process, the server it started must not outlive it.
process.on('exit', stop)
process.on('SIGINT', () => {
  stop()
  process.exit(130)
})
process.on('SIGTERM', () => {
  stop()
  process.exit(143)
})

let exitCode = 0
try {
  if (plan.start) {
    const url = loopbackUrl(plan.start.url, 'start.url').href
    // Something already answering here would be measured instead of the copy we start.
    if ((await answers(url)) !== null) {
      result.steps.start = { ok: false, reason: `${url} already answers before starting; free the port or pick another` }
      exitCode = 2
    } else {
      child = startServer(plan.start, repo, plan.start.log ? resolve(plan.start.log) : join(dirname(outPath), 'server.log'))
      result.steps.start = { cmd: plan.start.cmd, url, ...(await waitUntilUp(url, (plan.start.timeoutSec ?? 120) * 1000, child)) }
      if (!result.steps.start.ok) exitCode = 2
    }
  }
  if (exitCode === 0 && plan.probe) result.steps.probe = { ok: true, ...(await runProbe(plan.probe, base)) }
  if (exitCode === 0 && (plan.browser || plan.shots)) {
    const playwright = loadPlaywright(repo)
    if (!playwright) {
      const reason = 'Playwright is not installed in this repo, so browser checks and screenshots were skipped'
      if (plan.browser) result.steps.browser = { ok: false, reason }
      if (plan.shots) result.steps.shots = { ok: false, reason }
    } else {
      if (plan.browser) {
        try {
          result.steps.browser = { ok: true, ...(await runBrowser(playwright.chromium, plan.browser, base)) }
        } catch (error) {
          result.steps.browser = { ok: false, reason: launchError(error) }
        }
      }
      if (plan.shots) {
        try {
          result.steps.shots = { ok: true, items: await runShots(playwright.chromium, plan.shots, base) }
        } catch (error) {
          result.steps.shots = { ok: false, reason: launchError(error) }
        }
      }
    }
  }
} finally {
  stop()
}

result.finished = new Date().toISOString()
mkdirSync(dirname(outPath), { recursive: true })
writeFileSync(outPath, JSON.stringify(result, null, 2))
const line = Object.entries(result.steps)
  .map(([name, step]) => `${name}: ${step.ok === false ? `FAILED (${step.reason})` : name === 'probe' ? `${step.results.length} responses, ${step.exposures.length} exposures` : 'ok'}`)
  .join(' | ')
console.log(`appcheck: ${line || 'nothing to do'} -> ${outPath}`)
process.exit(exitCode)
