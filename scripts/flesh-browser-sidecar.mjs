#!/usr/bin/env node
// FLESH browser sidecar: shared browser automation over raw CDP. Node 24 built-ins only, no bundled browser.
//
// The daemon spawns this lazily and speaks newline-delimited JSON-RPC 2.0 over stdin/stdout (stderr is
// diagnostics only). Methods: preview/{status,open,navigate,snapshot,click,type,evaluate,screenshot,close}.
//
// Operator configuration comes from the environment and can never be set through an RPC:
//   FLESH_BROWSER_CDP_URL        attach to this browser (http://host:port or ws://host:port/devtools/browser/<id>)
//   FLESH_BROWSER_BIN            browser to launch when no CDP URL is set (default: detect Chrome/Chromium/Brave/Edge)
//   FLESH_BROWSER_ALLOW_SCHEMES  extra URL schemes, comma separated, e.g. "file" (default: http and https only)
//   FLESH_BROWSER_TIMEOUT_MS     default per-call deadline (15000)
//   FLESH_SCREENSHOT_DIR         where screenshots go (default: a private temp directory, kept after exit)
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { accessSync, constants, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { isIP } from 'node:net'
import { homedir, tmpdir, userInfo } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'

const WINDOWS = process.platform === 'win32'
const LAUNCH_MS = 20_000
const MAX_TIMEOUT_MS = 60_000
const MAX_LINE = 1024 * 1024
const MAX_INPUT = 64 * 1024
const MAX_URL = 8192
const MAX_EVAL_BYTES = 32 * 1024
const MAX_SNAPSHOT_BYTES = 32 * 1024
const MAX_PNG_BYTES = 32 * 1024 * 1024
const MAX_CONSOLE = 50
const MAX_TABS = 32

// ------------------------------------------------------------------------------------------- helpers
class RpcError extends Error {
  constructor(code, reason, message) {
    super(message)
    this.code = code
    this.reason = reason
  }
}
const invalid = message => new RpcError(-32602, 'invalid_params', message)
const failed = (reason, message) => new RpcError(-32000, reason, message)

const sleep = ms => new Promise(done => setTimeout(done, ms))
const log = message => { try { process.stderr.write(`flesh-browser-sidecar: ${message}\n`) } catch {} }
const clip = (value, max) => {
  const text = String(value ?? '')
  return text.length > max ? `${text.slice(0, max - 1).toWellFormed()}…` : text
}
const oneLine = (value, max) => clip(String(value ?? '').slice(0, max * 4).replace(/[\s\p{Cc}\u2028\u2029]+/gu, ' ').trim(), max)
const jsonBytes = value => Buffer.byteLength(JSON.stringify(value))

/** Longest prefix of `text` whose JSON encoding fits in `max` bytes. */
function fitJson(text, max) {
  let lo = 0, hi = Math.min(text.length, max)
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (jsonBytes(text.slice(0, mid).toWellFormed()) <= max) lo = mid
    else hi = mid - 1
  }
  return text.slice(0, lo).toWellFormed()
}

async function within(promise, ms, what) {
  let timer
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(failed('timeout', `${what} timed out`)), Math.max(0, ms))
    })])
  } finally { clearTimeout(timer) }
}

/** One request's deadline. Late work must call `left()`, so a call that was reported as timed out never acts. */
class Deadline {
  constructor(ms) { this.at = Date.now() + ms }
  left(cap = Infinity) {
    const ms = this.at - Date.now()
    if (ms <= 0) throw failed('timeout', 'call timed out')
    return Math.min(ms, cap)
  }
}

// ------------------------------------------------------------------------------------- configuration
function readConfig(env) {
  const schemes = new Set(['http:', 'https:'])
  for (const raw of (env.FLESH_BROWSER_ALLOW_SCHEMES ?? '').split(',')) {
    const name = raw.trim().toLowerCase().replace(/:.*$/, '')
    // javascript: stays blocked: preview/evaluate is the supported way to run script.
    if (/^[a-z][a-z0-9+.-]*$/.test(name) && name !== 'javascript') schemes.add(`${name}:`)
  }
  const timeout = Number(env.FLESH_BROWSER_TIMEOUT_MS)
  return {
    schemes,
    cdpUrl: env.FLESH_BROWSER_CDP_URL?.trim() || null,
    bin: env.FLESH_BROWSER_BIN?.trim() || null,
    timeout: timeout >= 100 ? Math.min(timeout, MAX_TIMEOUT_MS) : 15_000,
    shots: env.FLESH_SCREENSHOT_DIR?.trim() || null,
  }
}
const config = readConfig(process.env)

function parseCdpUrl(raw) {
  const url = URL.parse(raw)
  // Messages never echo the value: hosted endpoints carry tokens in it.
  if (!url || !['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) {
    throw failed('bad_config', 'FLESH_BROWSER_CDP_URL must be an http(s):// or ws(s):// URL')
  }
  if (url.username || url.password) throw failed('bad_config', 'FLESH_BROWSER_CDP_URL must not contain credentials')
  if (url.pathname.startsWith('/devtools/page/')) {
    throw failed('bad_config', 'FLESH_BROWSER_CDP_URL must be a browser endpoint, not a page endpoint')
  }
  return url
}

const isExecutable = path => {
  try {
    if (!statSync(path).isFile()) return false
    accessSync(path, constants.X_OK)
    return true
  } catch { return false }
}

function searchPath(names) {
  // Relative PATH entries are skipped: they would run a binary planted in the working directory.
  const dirs = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)
  for (const name of names) for (const dir of dirs) if (isExecutable(join(dir, name))) return join(dir, name)
  return null
}

function findBrowser() {
  if (config.bin) {
    if (isAbsolute(config.bin)) return isExecutable(config.bin) ? config.bin : null
    return /[\\/]/.test(config.bin) ? null : searchPath([config.bin])
  }
  if (WINDOWS) {
    const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean)
    const apps = ['Google\\Chrome\\Application\\chrome.exe', 'Chromium\\Application\\chrome.exe',
      'BraveSoftware\\Brave-Browser\\Application\\brave.exe', 'Microsoft\\Edge\\Application\\msedge.exe']
    return apps.flatMap(app => roots.map(root => join(root, app))).find(isExecutable) ?? null
  }
  if (process.platform === 'darwin') {
    const apps = ['Google Chrome', 'Chromium', 'Brave Browser', 'Microsoft Edge'].map(n => `${n}.app/Contents/MacOS/${n}`)
    const found = apps.flatMap(app => ['/Applications', join(homedir(), 'Applications')].map(d => join(d, app))).find(isExecutable)
    if (found) return found
  }
  const names = ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser', 'brave', 'brave-browser',
    'microsoft-edge-stable', 'microsoft-edge']
  const onPath = searchPath(names)
  if (onPath) return onPath
  // A systemd user unit often has a minimal PATH, so look where distributions install browsers too.
  let user = ''
  try { user = userInfo().username } catch {}
  const dirs = ['/usr/bin', '/usr/local/bin', '/run/current-system/sw/bin', `/etc/profiles/per-user/${user}/bin`,
    join(homedir(), '.nix-profile/bin'), '/opt/homebrew/bin', '/snap/bin']
  return ['/opt/google/chrome/chrome', '/opt/brave.com/brave/brave', '/opt/microsoft/msedge/msedge',
    ...dirs.flatMap(dir => names.map(name => join(dir, name)))].find(isExecutable) ?? null
}

// ------------------------------------------------------------------------------------- CDP connection
class Cdp {
  #next = 1
  #pending = new Map()
  constructor(socket, onEvent, onClose) {
    this.socket = socket
    this.open = true
    socket.addEventListener('message', event => {
      let message
      try { message = JSON.parse(event.data) } catch { return }
      if (message.id === undefined) return onEvent(message.method, message.params ?? {}, message.sessionId)
      const call = this.#pending.get(message.id)
      if (!call) return
      this.#pending.delete(message.id)
      if (message.error) call.reject(failed('cdp_error', `${call.method}: ${clip(message.error.message, 300)}`))
      else call.resolve(message.result ?? {})
    })
    socket.addEventListener('close', () => {
      this.open = false
      this.rejectAll(failed('disconnected', 'browser connection closed'))
      onClose()
    })
  }

  static async connect(url, onEvent, onClose, ms) {
    const socket = new WebSocket(url)
    try {
      await within(new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true })
        // The listener stays: later errors are always followed by `close`, which does the cleanup.
        socket.addEventListener('error', () => reject(failed('unreachable', 'cannot connect to the browser CDP endpoint')))
      }), ms, 'connecting to the browser')
    } catch (error) {
      socket.close()
      throw error
    }
    return new Cdp(socket, onEvent, onClose)
  }

  async send(method, params, session, ms) {
    if (!this.open) throw failed('disconnected', 'browser connection closed')
    const id = this.#next++
    const reply = new Promise((resolve, reject) => this.#pending.set(id, { resolve, reject, method, session }))
    try {
      this.socket.send(JSON.stringify({ id, method, params, ...(session && { sessionId: session }) }))
      return await within(reply, ms, method)
    } finally { this.#pending.delete(id) }
  }

  rejectAll(error, session) {
    for (const [id, call] of this.#pending) {
      if (session && call.session !== session) continue
      this.#pending.delete(id)
      call.reject(error)
    }
  }

  close() { this.socket.close() }
}

// ------------------------------------------------------------------------------------------- browser
class Tab {
  session = null // promise of the CDP session id, null when detached
  sessionId = null
  queue = Promise.resolve()
  constructor(id) {
    this.id = id
    this.reset()
  }
  reset() {
    this.session = this.sessionId = null
    this.refs = new Map()
    this.console = []
    this.loader = null
    this.loaded = false
    this.seen = new Set()
  }
  note(level, text, where) {
    this.console.push({ level, text: oneLine(text, 500), ...(where && { source: clip(where, 300) }) })
    if (this.console.length > MAX_CONSOLE) this.console.shift()
  }
  /** Runs `job` after earlier jobs on this tab; every job has a deadline, so the queue always drains. */
  run(job) {
    const result = this.queue.then(job)
    this.queue = result.catch(() => {})
    return result
  }
}

class Browser {
  tabs = new Map()
  owned = new Set() // tabs opened here, and popups those tabs opened
  sessions = new Map()
  opening = 0
  conn = null
  dead = false
  #connecting = null
  #endpoint = null // where the DevTools server listens; pages there could drive the browser, so it is off limits
  #child = null
  #exited = null
  #root = null
  #disposing = null

  constructor() {
    this.local = !config.cdpUrl
    live.add(this)
  }

  async start() {
    if (this.local) this.wsUrl = await this.#launch()
    await this.connection()
    // Agent-driven pages must not drop files into the user's Downloads. An attached browser keeps its own setting.
    if (this.local) await this.conn.send('Browser.setDownloadBehavior', { behavior: 'deny' }, null, 5000).catch(() => {})
  }

  #launch() {
    const binary = findBrowser()
    if (!binary) throw failed('unavailable', config.bin ? 'FLESH_BROWSER_BIN is not an executable file' : 'no local Chrome, Chromium, Brave or Edge found')
    this.#root = mkdtempSync(join(tmpdir(), 'flesh-browser-')) // mkdtemp creates it 0700
    const profile = join(this.#root, 'profile'), temp = join(this.#root, 'tmp')
    for (const dir of [profile, temp]) mkdirSync(dir, { mode: 0o700 })
    const env = Object.fromEntries(Object.entries(process.env)
      .filter(([key]) => !/^FLESH_|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_?KEY/i.test(key)))
    // Socket paths on macOS would exceed their length limit inside the nested directory.
    if (process.platform === 'linux') env.TMPDIR = temp
    const child = this.#child = spawn(binary, [
      '--headless=new', '--remote-debugging-port=0', '--no-first-run', `--user-data-dir=${profile}`,
      '--no-default-browser-check', '--disable-background-networking', '--disable-component-update', '--disable-sync',
      '--disable-breakpad', '--mute-audio', '--password-store=basic', '--use-mock-keychain', '--window-size=1280,800',
      // The pipe carries no traffic. Chromium quits when it closes, so even a SIGKILLed sidecar leaves no browser.
      ...(WINDOWS ? [] : ['--remote-debugging-pipe']),
      'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe', ...(WINDOWS ? [] : ['pipe', 'pipe'])], detached: !WINDOWS, windowsHide: true, env })
    for (const stream of child.stdio) stream?.on('error', () => {})
    let tail = ''
    const listening = new Promise((resolve, reject) => {
      child.stderr.setEncoding('utf8').on('data', chunk => {
        tail = (tail + chunk).slice(-4096)
        const match = /DevTools listening on (ws:\/\/\S+)\s/.exec(tail)
        if (match) resolve(match[1])
      })
      child.once('error', error => reject(failed('launch_failed', `cannot start browser: ${error.message}`)))
      child.once('exit', code => reject(failed('launch_failed', `browser exited (${code}): ${oneLine(tail.slice(-600), 500)}`)))
    })
    this.#exited = new Promise(done => { child.once('exit', done).once('error', done) })
    this.#exited.then(() => this.dispose())
    log(`launched ${binary} (pid ${child.pid})`)
    return within(listening, LAUNCH_MS, 'starting the browser')
  }

  async #resolveEndpoint() {
    if (this.local) return new URL(this.wsUrl)
    const base = parseCdpUrl(config.cdpUrl)
    if (base.protocol.startsWith('ws')) return base
    let info
    try {
      const response = await fetch(new URL(`/json/version${base.search}`, base), { signal: AbortSignal.timeout(5000), redirect: 'error' })
      info = await response.json()
    } catch { throw failed('unreachable', 'the configured CDP endpoint did not answer') }
    const url = URL.parse(info?.webSocketDebuggerUrl)
    if (!url) throw failed('unreachable', 'the configured CDP endpoint is not a browser')
    // Keep the configured host: through a tunnel or container the advertised one is often wrong.
    const target = new URL(url.pathname + (url.search || base.search), base)
    target.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:'
    return target
  }

  /** The live connection. A dropped socket reconnects; tabs and ownership survive because the browser does. */
  connection() {
    if (this.dead) return Promise.reject(failed('disconnected', 'browser closed'))
    if (this.conn?.open) return Promise.resolve(this.conn)
    return this.#connecting ??= (async () => {
      const url = this.#endpoint = await this.#resolveEndpoint()
      const conn = await Cdp.connect(url, (...event) => this.#onEvent(...event), () => {
        this.sessions.clear()
        for (const tab of this.tabs.values()) tab.reset()
      }, 5000)
      if (this.dead) {
        conn.close()
        throw failed('disconnected', 'browser closed')
      }
      this.conn = conn
      await conn.send('Target.setDiscoverTargets', { discover: true }, null, 5000)
      return conn
    })().finally(() => { this.#connecting = null })
  }

  async send(deadline, method, params = {}, session = null) {
    const conn = await within(this.connection(), deadline.left(), 'connecting to the browser')
    return conn.send(method, params, session, deadline.left())
  }

  #onEvent(method, params, sessionId) {
    if (method === 'Target.targetCreated') {
      const { targetId, openerId } = params.targetInfo
      if (openerId && this.owned.has(openerId)) this.owned.add(targetId)
    } else if (method === 'Target.targetDestroyed') {
      this.owned.delete(params.targetId)
      this.tabs.delete(params.targetId)
    } else if (method === 'Target.detachedFromTarget') {
      this.conn?.rejectAll(failed('tab_closed', 'tab closed or detached'), params.sessionId)
      this.sessions.get(params.sessionId)?.reset()
      this.sessions.delete(params.sessionId)
    }
    const tab = this.sessions.get(sessionId)
    if (!tab) return
    if (method === 'Page.lifecycleEvent') {
      if (params.frameId !== tab.id) return // a page's main frame shares its target id
      if (!tab.seen.has(params.loaderId)) {
        if (tab.loader) { // a new document: its refs and messages replace the old ones
          tab.refs = new Map()
          tab.console = []
        }
        tab.seen.add(tab.loader = params.loaderId)
        tab.loaded = false
      }
      if (params.name === 'load' && params.loaderId === tab.loader) tab.loaded = true
    } else if (method === 'Page.javascriptDialogOpening') {
      // An open dialog blocks the whole page, so answer it: leave on beforeunload, cancel anything else.
      const leave = params.type === 'beforeunload'
      if (!leave) tab.note('warning', `dismissed ${params.type} dialog: ${params.message}`)
      this.conn?.send('Page.handleJavaScriptDialog', { accept: leave }, sessionId, 5000).catch(() => {})
    } else if (method === 'Runtime.consoleAPICalled') {
      if (!['error', 'warning', 'assert'].includes(params.type)) return
      const text = (params.args ?? []).slice(0, 20).map(a => clip(a.value ?? a.unserializableValue ?? a.description ?? a.type, 500)).join(' ')
      const frame = params.stackTrace?.callFrames?.[0]
      tab.note(params.type === 'warning' ? 'warning' : 'error', text, frame?.url && `${frame.url}:${frame.lineNumber + 1}`)
    } else if (method === 'Runtime.exceptionThrown') {
      const d = params.exceptionDetails
      tab.note('error', d.exception?.description ?? d.text, d.url && `${d.url}:${d.lineNumber + 1}`)
    } else if (method === 'Log.entryAdded') {
      const { level, text, url } = params.entry
      if (level === 'error' || level === 'warning') tab.note(level, text, url)
    } else if (method === 'Inspector.targetCrashed') {
      this.conn?.rejectAll(failed('tab_crashed', 'tab crashed; navigate it again or close it'), sessionId)
    }
  }

  /** Throws unless agents may see or drive a page at `raw`. */
  check(raw) {
    if (raw === '' || raw === 'about:blank') return
    const url = URL.parse(raw)
    if (!url || !config.schemes.has(url.protocol)) throw failed('blocked_url', `tab is on a blocked page (${url?.protocol ?? 'invalid URL'})`)
    const port = u => u.port || (/^(https|wss):$/.test(u.protocol) ? '443' : '80')
    const end = this.#endpoint
    if (end && port(url) === port(end)) {
      const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
      // DevTools only answers to its own name, localhost, or an IP address.
      if (url.hostname === end.hostname || isIP(host) || /(^|\.)localhost$/.test(host)) {
        throw failed('blocked_url', 'the browser debugging endpoint is off limits')
      }
    }
  }

  #permitted(url) {
    try { this.check(url); return true } catch { return false }
  }

  async list(deadline) {
    const { targetInfos } = await this.send(deadline, 'Target.getTargets')
    return targetInfos
      .filter(t => t.type === 'page' && this.#permitted(t.url) && (this.owned.has(t.targetId) || !this.local || t.url !== 'about:blank'))
      .map(t => ({ tab_id: t.targetId, url: clip(t.url, MAX_URL), title: oneLine(t.title, 300) }))
  }

  async info(deadline, id) {
    const { targetInfos } = await this.send(deadline, 'Target.getTargets')
    const info = targetInfos.find(t => t.targetId === id && t.type === 'page')
    if (!info) throw failed('unknown_tab', 'no such tab; call preview/status for open tabs')
    return info
  }

  async describe(deadline, tab) {
    const { url, title } = await this.info(deadline, tab.id)
    this.check(url)
    return { tab_id: tab.id, url: clip(url, MAX_URL), title: oneLine(title, 300) }
  }

  attach(tab) {
    return tab.session ??= (async () => {
      const limit = new Deadline(config.timeout)
      const { sessionId } = await this.send(limit, 'Target.attachToTarget', { targetId: tab.id, flatten: true })
      this.sessions.set(sessionId, tab)
      tab.sessionId = sessionId
      try {
        // Page first: Runtime and Log replay earlier messages, which must land after the loader is known.
        await this.send(limit, 'Page.enable', {}, sessionId)
        await this.send(limit, 'Page.setLifecycleEventsEnabled', { enabled: true }, sessionId)
        await this.send(limit, 'Runtime.enable', {}, sessionId)
        await this.send(limit, 'Log.enable', {}, sessionId)
      } catch (error) {
        this.sessions.delete(sessionId)
        this.conn?.send('Target.detachFromTarget', { sessionId }, null, 1000).catch(() => {})
        throw error
      }
      return sessionId
    })().catch(error => { tab.reset(); throw error })
  }

  /** Runs `job(tab, send)` alone on the tab, once the tab is attached and (by default) on a permitted page. */
  withTab(deadline, id, job, { anyPage = false } = {}) {
    let tab = this.tabs.get(id)
    if (!tab) this.tabs.set(id, tab = new Tab(id))
    return tab.run(async () => {
      deadline.left()
      let info
      try { info = await this.info(deadline, id) } catch (error) {
        if (error.reason === 'unknown_tab') this.tabs.delete(id)
        throw error
      }
      if (!anyPage) this.check(info.url)
      const session = await within(this.attach(tab), deadline.left(), 'attaching to the tab')
      return job(tab, (method, params) => this.send(deadline, method, params, session))
    })
  }

  async navigate(deadline, tab, send, url) {
    const { loaderId, errorText } = await send('Page.navigate', { url })
    if (errorText) throw failed('navigation_failed', `cannot load page: ${clip(errorText, 200)}`)
    // Without a loader id only the fragment changed. A redirect by script loads under a later loader.
    const complete = !loaderId || await this.#loaded(deadline, tab, () => tab.seen.has(loaderId))
    return { ...await this.describe(deadline, tab), load_state: complete ? 'complete' : 'loading' }
  }

  /** Waits for the current document's load event, keeping enough of the deadline to report the outcome. */
  async #loaded(deadline, tab, started = () => true) {
    const end = Date.now() + deadline.left() * 0.8
    while (Date.now() < end) {
      if (!tab.sessionId) throw failed('tab_closed', 'tab closed while loading')
      if (started() && tab.loaded) return true
      await sleep(20)
    }
    return false
  }

  /** After input: gives a navigation time to start, then waits for it, then reports where the tab is. */
  async settle(deadline, tab, loaderBefore) {
    await sleep(Math.min(150, deadline.left()))
    if (tab.sessionId && tab.loader !== loaderBefore) await this.#loaded(deadline, tab)
    return this.describe(deadline, tab)
  }

  async open(deadline, url) {
    if (this.owned.size + this.opening >= MAX_TABS) throw failed('too_many_tabs', `at most ${MAX_TABS} tabs; close one first`)
    this.opening++
    let id
    try {
      // Blank first, so the page's earliest console messages and load event are seen.
      id = (await this.send(deadline, 'Target.createTarget', { url: 'about:blank' })).targetId
      this.owned.add(id)
      return await this.withTab(deadline, id, (tab, send) => this.navigate(deadline, tab, send, url))
    } catch (error) {
      if (id) await this.closeTab(new Deadline(2000), id).catch(() => {})
      throw error
    } finally { this.opening-- }
  }

  async closeTab(deadline, id) {
    await this.info(deadline, id)
    await this.send(deadline, 'Target.closeTarget', { targetId: id })
    // Closing is asynchronous; wait so the next status does not list the tab.
    while (await this.info(deadline, id).then(() => true, error => { if (error.reason !== 'unknown_tab') throw error })) await sleep(20)
    this.owned.delete(id)
    this.tabs.delete(id)
  }

  /** Stops a launched browser and deletes its profile. An attached browser only loses the tabs opened here. */
  dispose() {
    return this.#disposing ??= (async () => {
      if (!this.local && this.conn?.open) {
        await Promise.allSettled([...this.owned].map(targetId => this.conn.send('Target.closeTarget', { targetId }, null, 1000)))
      }
      this.dead = true
      this.conn?.close()
      if (this.#child?.pid) {
        this.#signal('SIGTERM')
        await within(this.#exited, 2000, 'browser exit').catch(() => {})
      }
      this.kill()
    })()
  }

  /** Synchronous last resort, also run from the process exit hook. */
  kill() {
    this.dead = true
    if (this.#child?.pid) this.#signal('SIGKILL')
    live.delete(this)
    if (!this.#root) return
    try {
      rmSync(this.#root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
      this.#root = null
    } catch (error) { log(`cannot remove browser profile: ${error.message}`) }
  }

  #signal(signal) {
    // The browser leads its own process group, so helpers and wrapper scripts go with it.
    if (WINDOWS) {
      if (this.#child.exitCode === null) spawnSync('taskkill', ['/pid', String(this.#child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
      return
    }
    try { process.kill(-this.#child.pid, signal) } catch {}
  }
}

let current = null
let stopping = false
const live = new Set() // every browser not yet cleaned up, for the exit hook

/** The shared browser, started on first use. */
async function browser(deadline) {
  if (stopping) throw failed('shutting_down', 'sidecar is shutting down')
  if (!current || current.dead) {
    const next = current = new Browser()
    next.ready = next.start().catch(async error => {
      if (current === next) current = null
      await next.dispose()
      throw error
    })
    next.ready.catch(() => {})
  }
  const it = current
  await within(it.ready, deadline.left(), 'starting the browser')
  return it
}

async function stopBrowser() {
  const it = current
  current = null
  await it?.dispose()
}

// ----------------------------------------------------------------------------- accessibility snapshot
const INTERACTIVE = new Set(['button', 'checkbox', 'combobox', 'link', 'listbox', 'menuitem', 'menuitemcheckbox',
  'menuitemradio', 'option', 'radio', 'searchbox', 'slider', 'spinbutton', 'switch', 'tab', 'textbox', 'treeitem'])
const NOISE = new Set(['none', 'generic', 'presentation', 'InlineTextBox', 'LineBreak', 'ListMarker', 'RootWebArea'])
const STATES = ['disabled', 'checked', 'pressed', 'selected', 'expanded', 'required', 'readonly', 'invalid', 'level']

/** Indented outline of the page. Numbers controls @e1, @e2, … in document order and maps them to DOM nodes. */
function outline(nodes) {
  const byId = new Map(nodes.map(node => [node.nodeId, node]))
  const refs = new Map(), lines = [], visited = new Set()
  let bytes = 0, truncated = false
  const stack = nodes.filter(n => !n.parentId || !byId.has(n.parentId)).reverse().map(node => ({ node, depth: 0, parent: '' }))
  while (stack.length) {
    const { node, depth, parent } = stack.pop()
    if (visited.has(node.nodeId)) continue
    visited.add(node.nodeId)
    const role = String(node.role?.value ?? '')
    const name = oneLine(node.name?.value, 200)
    const props = new Map((node.properties ?? []).map(p => [p.name, p.value?.value]))
    const control = INTERACTIVE.has(role) || (props.get('focusable') === true && role !== 'RootWebArea')
    const repeated = role === 'StaticText' && (!name || parent.includes(name))
    let inner = depth, label = parent
    if (!node.ignored && !repeated && role && (control || !NOISE.has(role))) {
      const ref = control && node.backendDOMNodeId ? `@e${refs.size + 1}` : null
      const value = oneLine(node.value?.value, 200)
      let line = `${'  '.repeat(Math.min(depth, 20))}- ${role === 'StaticText' ? 'text' : oneLine(role, 40)}`
      if (name) line += ` ${JSON.stringify(name)}`
      if (ref) line += ` ${ref}`
      if (value && value !== name) line += ` value=${JSON.stringify(value)}`
      for (const state of STATES) {
        const v = props.get(state)
        if (v === undefined || v === '' || ((v === false || v === 'false') && !['checked', 'pressed', 'expanded'].includes(state))) continue
        line += v === true || v === 'true' ? ` [${state}]` : ` [${state}=${oneLine(v, 20)}]`
      }
      bytes += jsonBytes(line)
      if (bytes > MAX_SNAPSHOT_BYTES) { truncated = true; break }
      lines.push(line)
      if (ref) refs.set(ref, node.backendDOMNodeId)
      inner = depth + 1
      label = `${name} ${value}`
    }
    const kids = node.childIds ?? []
    for (let i = kids.length - 1; i >= 0; i--) {
      const kid = byId.get(kids[i])
      if (kid) stack.push({ node: kid, depth: inner, parent: label })
    }
  }
  return { text: lines.join('\n'), refs, truncated }
}

// ------------------------------------------------------------------------------------ element actions
/** Resolves the `ref` or `selector` parameter to a remote object id. */
async function findElement(tab, send, { ref, selector }) {
  if (ref !== undefined) {
    const backendNodeId = tab.refs.get(`@${ref.replace(/^@/, '')}`)
    if (!backendNodeId) throw failed('stale_ref', `${ref} is not in this page's latest snapshot; call preview/snapshot`)
    try { return (await send('DOM.resolveNode', { backendNodeId })).object.objectId } catch (error) {
      if (error.reason !== 'cdp_error') throw error
      throw failed('stale_ref', `${ref} is no longer on the page; call preview/snapshot`)
    }
  }
  const { result, exceptionDetails } = await send('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(selector)})` })
  if (exceptionDetails) throw invalid('selector is not valid CSS')
  if (!result.objectId) throw failed('not_found', 'no element matches the selector')
  return result.objectId
}

/** Centre of the element in viewport pixels, after scrolling it into view. */
async function centre(send, objectId) {
  let quad
  try {
    await send('DOM.scrollIntoViewIfNeeded', { objectId })
    quad = (await send('DOM.getBoxModel', { objectId })).model.border
  } catch (error) {
    if (error.reason !== 'cdp_error') throw error
    throw failed('not_visible', 'element has no visible box')
  }
  const xs = [quad[0], quad[2], quad[4], quad[6]], ys = [quad[1], quad[3], quad[5], quad[7]]
  if (Math.max(...xs) - Math.min(...xs) < 1 || Math.max(...ys) - Math.min(...ys) < 1) throw failed('not_visible', 'element has no visible box')
  const mean = list => list.reduce((sum, n) => sum + n, 0) / 4
  return { x: mean(xs), y: mean(ys) }
}

// Runs in the page on the focused element: '' when the selection is ready for typing, else the problem.
const PREPARE_TYPING = `function (clear) {
  const kinds = ['text', 'search', 'url', 'tel', 'email', 'password', 'number']
  const field = this.localName === 'textarea' || (this.localName === 'input' && kinds.includes(this.type))
  if (!field && !this.isContentEditable) return 'element does not accept text'
  if (field && (this.disabled || this.readOnly)) return 'element is disabled or read-only'
  if (!clear) getSelection().modify('move', 'forward', 'documentboundary')
  else if (field) this.select()
  else document.execCommand('selectAll')
  return ''
}`

const pressKey = async (send, key, code, text) => {
  const event = { key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code }
  await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...event, ...(text && { text, unmodifiedText: text }) })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...event })
}

let shotDir = null
function saveScreenshot(png) {
  if (config.shots) {
    if (!isAbsolute(config.shots)) throw failed('bad_config', 'FLESH_SCREENSHOT_DIR must be an absolute path')
    mkdirSync(shotDir = config.shots, { recursive: true, mode: 0o700 })
  } else {
    shotDir ??= mkdtempSync(join(tmpdir(), 'flesh-screenshots-'))
    mkdirSync(shotDir, { recursive: true, mode: 0o700 })
  }
  const name = `preview-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(6).toString('hex')}.png`
  const path = join(shotDir, name), partial = join(shotDir, `.${name}.part`)
  try {
    writeFileSync(partial, png, { mode: 0o600, flag: 'wx' })
    renameSync(partial, path)
  } catch (error) {
    rmSync(partial, { force: true })
    throw failed('write_failed', `cannot save screenshot: ${error.code ?? error.message}`)
  }
  return path
}

// ---------------------------------------------------------------------------------------- parameters
const text = (params, key, max = MAX_INPUT) => {
  const value = params[key]
  if (typeof value !== 'string') throw invalid(`${key} must be a string`)
  if (value.length > max) throw invalid(`${key} is longer than ${max} characters`)
  return value
}
const flag = (params, key) => {
  const value = params[key] ?? false
  if (typeof value !== 'boolean') throw invalid(`${key} must be true or false`)
  return value
}
const tabId = params => {
  const value = text(params, 'tab_id', 64)
  if (!/^[\w-]+$/.test(value)) throw invalid('tab_id is malformed')
  return value
}
const pageUrl = params => {
  const url = URL.parse(text(params, 'url', MAX_URL).trim())
  if (!url) throw invalid('url must be an absolute http:// or https:// URL')
  if (!config.schemes.has(url.protocol)) throw new RpcError(-32602, 'blocked_url', `${clip(url.protocol, 40)} URLs are blocked; use http:// or https://`)
  return url.href
}
const element = params => {
  if ((params.ref === undefined) === (params.selector === undefined)) throw invalid('give either ref (from preview/snapshot) or selector')
  if (params.selector !== undefined) return { selector: text(params, 'selector', 2000) }
  const ref = text(params, 'ref', 16)
  if (!/^@?e[1-9]\d*$/.test(ref)) throw invalid('ref must look like @e1')
  return { ref }
}

/** The already running browser: acting on a tab must never start one. */
async function running(deadline) {
  if (!current && !config.cdpUrl) throw failed('unknown_tab', 'no browser is running; call preview/open first')
  return browser(deadline)
}

// ------------------------------------------------------------------------------------------- methods
const methods = {
  async 'preview/status'(params, deadline) {
    const binary = findBrowser()
    let cdpUrl = null, tabs = [], reason = null
    try {
      if (config.cdpUrl) {
        const { protocol, host } = parseCdpUrl(config.cdpUrl)
        cdpUrl = `${protocol}//${host}` // the path and query can hold access tokens
        const limit = new Deadline(deadline.left(5000))
        tabs = await (await browser(limit)).list(limit)
      } else if (!binary) reason = config.bin ? 'FLESH_BROWSER_BIN is not an executable file' : 'no local Chrome, Chromium, Brave or Edge found'
      else if (current) tabs = await (await browser(deadline)).list(deadline)
    } catch (error) { reason = error instanceof RpcError ? error.message : 'browser is not responding' }
    return { available: reason === null, binary, cdp_url: cdpUrl, tabs: tabs.slice(0, 100), ...(reason && { reason }) }
  },

  async 'preview/open'(params, deadline) {
    const url = pageUrl(params)
    const it = await browser(deadline)
    it.check(url)
    return it.open(deadline, url)
  },

  async 'preview/navigate'(params, deadline) {
    const id = tabId(params), url = pageUrl(params)
    const it = await running(deadline)
    it.check(url)
    return it.withTab(deadline, id, (tab, send) => it.navigate(deadline, tab, send, url), { anyPage: true })
  },

  async 'preview/snapshot'(params, deadline) {
    const id = tabId(params), it = await running(deadline)
    return it.withTab(deadline, id, async (tab, send) => {
      const { loader } = tab
      const { nodes } = await send('Accessibility.getFullAXTree')
      const page = await it.describe(deadline, tab)
      const { text, refs, truncated } = outline(nodes ?? [])
      if (tab.loader !== loader) throw failed('navigated', 'the page navigated during the snapshot; try again')
      tab.refs = refs
      return { ...page, snapshot: text, ref_count: refs.size, console: [...tab.console].slice(-20), truncated }
    })
  },

  async 'preview/click'(params, deadline) {
    const id = tabId(params), target = element(params), it = await running(deadline)
    return it.withTab(deadline, id, async (tab, send) => {
      const { loader } = tab
      const objectId = await findElement(tab, send, target)
      await send('Page.bringToFront')
      const point = await centre(send, objectId)
      const mouse = { ...point, button: 'left', clickCount: 1 }
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...mouse, buttons: 1 })
      // Focus while the button is down: later it could steal focus from a dialog the click opened.
      await send('DOM.focus', { objectId }).catch(error => { if (error.reason !== 'cdp_error') throw error })
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...mouse, buttons: 0 })
      return { ...await it.settle(deadline, tab, loader), clicked: true }
    })
  },

  async 'preview/type'(params, deadline) {
    const id = tabId(params), target = element(params), value = text(params, 'text')
    const clear = flag(params, 'clear'), submit = flag(params, 'submit')
    const it = await running(deadline)
    return it.withTab(deadline, id, async (tab, send) => {
      const { loader } = tab
      const objectId = await findElement(tab, send, target)
      await send('Page.bringToFront')
      try { await send('DOM.focus', { objectId }) } catch (error) {
        if (error.reason !== 'cdp_error') throw error
        throw failed('not_editable', 'element cannot be focused')
      }
      const ready = await send('Runtime.callFunctionOn', {
        objectId, functionDeclaration: PREPARE_TYPING, arguments: [{ value: clear }], returnByValue: true,
      })
      const problem = ready.exceptionDetails ? 'element does not accept text' : ready.result.value
      if (problem) throw failed('not_editable', problem)
      if (value) await send('Input.insertText', { text: value })
      else if (clear) await pressKey(send, 'Delete', 46)
      if (submit) await pressKey(send, 'Enter', 13, '\r')
      // The text is not echoed back: it may be a password.
      return { ...await it.settle(deadline, tab, loader), typed: value.length, submitted: submit }
    })
  },

  async 'preview/evaluate'(params, deadline) {
    const id = tabId(params), expression = text(params, 'expression'), it = await running(deadline)
    return it.withTab(deadline, id, async (tab, send) => {
      const { result, exceptionDetails: thrown } = await send('Runtime.evaluate', {
        expression, awaitPromise: true, returnByValue: true,
        timeout: Math.max(1, deadline.left() - 250), // stops a runaway loop inside the page as well
      }).catch(error => {
        // Chromium reports a script it stopped as an internal error.
        throw error.reason === 'cdp_error' && deadline.at - Date.now() < 300 ? failed('timeout', 'script timed out') : error
      })
      if (thrown) throw failed('script_error', clip(thrown.exception?.description ?? thrown.exception?.value ?? thrown.text, 1000))
      const { url } = await it.info(deadline, id)
      it.check(url)
      const type = result.subtype ?? result.type
      const value = result.unserializableValue ?? result.value ?? null
      if (jsonBytes(value) <= MAX_EVAL_BYTES) return { tab_id: id, type, value, truncated: false }
      return { tab_id: id, type, value: fitJson(typeof value === 'string' ? value : JSON.stringify(value), MAX_EVAL_BYTES), truncated: true }
    })
  },

  async 'preview/screenshot'(params, deadline) {
    const id = tabId(params), it = await running(deadline)
    return it.withTab(deadline, id, async (tab, send) => {
      await send('Page.bringToFront')
      const { data } = await send('Page.captureScreenshot', { format: 'png' })
      it.check((await it.info(deadline, id)).url)
      const png = Buffer.from(data ?? '', 'base64')
      if (png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw failed('bad_screenshot', 'browser did not return a PNG')
      if (png.length > MAX_PNG_BYTES) throw failed('bad_screenshot', 'screenshot is too large')
      return { path: saveScreenshot(png), bytes: png.length, mime: 'image/png' }
    })
  },

  // Not queued behind other calls on the tab, so a hung tab can always be closed.
  async 'preview/close'(params, deadline) {
    if (params.tab_id === undefined) {
      const closed = current?.owned.size ?? 0, stopped = Boolean(current?.local)
      await stopBrowser()
      return { closed, browser_stopped: stopped }
    }
    const id = tabId(params), it = await running(deadline)
    await it.closeTab(deadline, id)
    const last = it.local && it.owned.size === 0 && it.opening === 0
    if (last && current === it) await stopBrowser()
    return { closed: 1, browser_stopped: last }
  },
}

// ------------------------------------------------------------------------------------ JSON-RPC stdio
const inflight = new Set()
const reply = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
const replyError = (id, code, message, reason) => reply({ id, error: { code, message, ...(reason && { data: { reason } }) } })

async function handle(line) {
  let request
  try { request = JSON.parse(line) } catch { return replyError(null, -32700, 'parse error') }
  const id = request?.id
  const idOk = id === undefined || id === null || typeof id === 'string' || typeof id === 'number'
  if (request?.jsonrpc !== '2.0' || typeof request.method !== 'string' || !idOk) {
    return replyError(idOk ? id ?? null : null, -32600, 'invalid request')
  }
  const answer = id !== undefined // a notification gets no reply
  try {
    if (!Object.hasOwn(methods, request.method)) throw new RpcError(-32601, 'unknown_method', 'method not found')
    const params = request.params ?? {}
    if (typeof params !== 'object' || Array.isArray(params)) throw invalid('params must be an object')
    const ms = params.timeout_ms ?? config.timeout
    if (!Number.isFinite(ms) || ms < 100 || ms > MAX_TIMEOUT_MS) throw invalid(`timeout_ms must be between 100 and ${MAX_TIMEOUT_MS}`)
    // Each step enforces the deadline itself; the margin lets it clean up and give a more precise error.
    const result = await within(methods[request.method](params, new Deadline(ms)), ms + 2500, request.method)
    if (answer) reply({ id, result })
  } catch (error) {
    if (!(error instanceof RpcError)) log(error?.stack ?? error)
    if (!answer) return
    if (error instanceof RpcError) replyError(id, error.code, clip(error.message, 1200), error.reason)
    else replyError(id, -32603, 'internal error')
  }
}

function accept(line) {
  if (!line.trim() || stopping) return
  const job = handle(line).catch(error => log(error?.stack ?? error)).finally(() => inflight.delete(job))
  inflight.add(job)
}

async function shutdown(code, drain = 0) {
  if (stopping) return
  if (drain && inflight.size) await within(Promise.allSettled(inflight), drain, 'drain').catch(() => {})
  if (stopping) return
  stopping = true
  await within(stopBrowser(), 5000, 'browser shutdown').catch(error => log(error.message))
  process.exit(code)
}

let buffer = '', skipping = false
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  const parts = (buffer + chunk).split('\n')
  buffer = parts.pop()
  for (const part of parts) {
    if (skipping) skipping = false // the tail of a line that was already refused
    else if (part.length > MAX_LINE) replyError(null, -32600, 'request is too large')
    else accept(part)
  }
  if (buffer.length > MAX_LINE) {
    if (!skipping) replyError(null, -32600, 'request is too large')
    skipping = true
    buffer = ''
  }
})
// A request already in flight gets a moment to answer, then everything is torn down.
process.stdin.on('end', () => {
  if (!skipping) accept(buffer)
  shutdown(0, 1000)
})
process.stdin.on('error', () => shutdown(0))
process.stdout.on('error', () => shutdown(0))
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => shutdown(0))
process.on('uncaughtException', error => { log(error?.stack ?? error); shutdown(1) })
process.on('unhandledRejection', error => { log(error?.stack ?? error); shutdown(1) })
process.on('exit', () => { for (const it of live) it.kill() })
