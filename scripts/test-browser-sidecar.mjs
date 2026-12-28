#!/usr/bin/env node
// End-to-end tests for scripts/flesh-browser-sidecar.mjs: the real sidecar over stdio against an in-process mock
// CDP server (node:http plus a small RFC 6455 WebSocket). No dependencies, no real browser.
// Run: node scripts/test-browser-sidecar.mjs
// Set FLESH_TEST_REAL_BROWSER=1 to also drive the locally installed browser, headless with a throwaway profile.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const SELF = fileURLToPath(import.meta.url)
const SIDECAR = fileURLToPath(new URL('./flesh-browser-sidecar.mjs', import.meta.url))
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const sleep = ms => new Promise(done => setTimeout(done, ms))
const mode = path => statSync(path).mode & 0o777
const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
async function until(check, what, ms = 5000) {
  const end = Date.now() + ms
  while (!check()) {
    assert.ok(Date.now() < end, `timed out waiting for ${what}`)
    await sleep(20)
  }
}

// ----------------------------------------------------------------------------------- RFC 6455 server
function frame(opcode, payload) {
  const head = payload.length < 126 ? Buffer.from([0x80 | opcode, payload.length])
    : payload.length < 65536 ? Buffer.from([0x80 | opcode, 126, payload.length >> 8, payload.length & 255])
      : Buffer.concat([Buffer.from([0x80 | opcode, 127]), Buffer.alloc(8)])
  if (payload.length >= 65536) head.writeBigUInt64BE(BigInt(payload.length), 2)
  return Buffer.concat([head, payload])
}

function acceptWebSocket(request, socket, onMessage) {
  const key = createHash('sha1').update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n\r\n`)
  let data = Buffer.alloc(0), parts = []
  socket.on('error', () => {})
  socket.on('data', chunk => {
    data = Buffer.concat([data, chunk])
    while (data.length >= 2) {
      const short = data[1] & 127
      const at = short === 126 ? 4 : short === 127 ? 10 : 2
      if (data.length < at + 4) return
      const size = short === 126 ? data.readUInt16BE(2) : short === 127 ? Number(data.readBigUInt64BE(2)) : short
      if (data.length < at + 4 + size) return
      assert.ok(data[1] & 128, 'client frames must be masked')
      const mask = data.subarray(at, at + 4)
      const payload = Buffer.from(data.subarray(at + 4, at + 4 + size)).map((byte, i) => byte ^ mask[i & 3])
      const opcode = data[0] & 15, final = data[0] & 128
      data = data.subarray(at + 4 + size)
      if (opcode === 8) { socket.end(frame(8, payload)); return }
      if (opcode === 9) socket.write(frame(10, payload))
      if (opcode > 2) continue
      parts.push(payload)
      if (final) { onMessage(Buffer.concat(parts).toString()); parts = [] }
    }
  })
  return text => { if (socket.writable) socket.write(frame(1, Buffer.from(text))) }
}

// ----------------------------------------------------------------------------------------- mock browser
const ax = (nodeId, role, name, childIds = [], extra = {}) => ({
  nodeId: String(nodeId), ignored: false, role: { value: role }, name: { value: name },
  childIds: childIds.map(String), backendDOMNodeId: 100 + nodeId, ...extra,
})
const AX_TREE = [
  ax(1, 'RootWebArea', 'Mock page', [2, 3, 8]),
  ax(2, 'heading', 'Sign in', [4], { properties: [{ name: 'level', value: { value: 1 } }] }),
  ax(3, 'generic', '', [5, 6, 7]),
  ax(4, 'StaticText', 'Sign in'),
  ax(5, 'textbox', 'Email', [], { value: { value: 'old@example.com' }, properties: [{ name: 'focusable', value: { value: true } }] }),
  ax(6, 'button', 'Save\n- button "Forged" @e9', [], { properties: [{ name: 'disabled', value: { value: true } }] }),
  ax(7, 'none', '', [], { ignored: true }),
  ax(8, 'StaticText', 'Plain paragraph'),
]

class MockCdp {
  calls = []
  targets = new Map()
  sessions = new Map()
  connections = new Set()
  #ids = 0

  async listen() {
    this.server = http.createServer((request, response) => {
      this.lastHttpPath = request.url
      if (!request.url.startsWith('/json/version')) return response.writeHead(404).end()
      // The advertised host is deliberately wrong: the sidecar must keep the configured one.
      response.end(JSON.stringify({ Browser: 'Mock/1.0', webSocketDebuggerUrl: 'ws://wrong.invalid:1/devtools/browser/mock' }))
    })
    this.server.on('upgrade', (request, socket) => {
      this.lastWsPath = request.url
      this.connections.add(socket)
      socket.on('close', () => this.connections.delete(socket))
      const send = acceptWebSocket(request, socket, text => this.#receive(JSON.parse(text), message => send(JSON.stringify(message))))
    })
    this.server.listen(0, '127.0.0.1')
    await once(this.server, 'listening')
    this.port = this.server.address().port
    return this
  }

  addTarget(url, title = 'Mock page') {
    const targetId = `TAB${++this.#ids}`
    this.targets.set(targetId, { targetId, type: 'page', url, title, attached: false })
    return targetId
  }

  of(method) { return this.calls.filter(call => call.method === method).map(call => call.params) }

  #receive({ id, method, params, sessionId }, send) {
    this.calls.push({ method, params, sessionId })
    const target = this.targets.get(this.sessions.get(sessionId))
    const event = (name, body) => send({ method: name, params: body, sessionId })
    let result
    try { result = this.#answer(method, params, target, event, send) } catch (error) {
      return send({ id, error: { code: -32000, message: error.message } })
    }
    if (result !== undefined) send({ id, result })
  }

  #answer(method, params, target, event, send) {
    switch (method) {
      case 'Target.getTargets': return { targetInfos: [...this.targets.values()] }
      case 'Target.createTarget': return { targetId: this.addTarget(params.url, '') }
      case 'Target.attachToTarget': {
        const sessionId = `S${++this.#ids}`
        this.sessions.set(sessionId, params.targetId)
        return { sessionId }
      }
      case 'Target.closeTarget':
        this.targets.delete(params.targetId)
        setImmediate(() => send({ method: 'Target.targetDestroyed', params: { targetId: params.targetId } }))
        return { success: true }
      case 'Page.navigate': {
        if (params.url.includes('refused')) return { frameId: target.targetId, loaderId: 'x', errorText: 'net::ERR_CONNECTION_REFUSED' }
        const loaderId = `L${++this.#ids}`
        const life = name => event('Page.lifecycleEvent', { frameId: target.targetId, loaderId, name })
        target.url = params.url.includes('redirect-file') ? 'file:///etc/passwd' : params.url
        target.title = 'Mock page'
        life('init')
        event('Runtime.consoleAPICalled', { type: 'log', args: [{ type: 'string', value: 'ignored' }] })
        event('Runtime.consoleAPICalled', { type: 'error', args: [{ type: 'string', value: 'boom' }, { type: 'number', value: 7 }] })
        event('Log.entryAdded', { entry: { level: 'warning', text: 'slow font', url: 'https://example.com/font' } })
        event('Runtime.exceptionThrown', { exceptionDetails: { text: 'Uncaught', exception: { description: 'TypeError: nope' } } })
        if (!params.url.includes('never-loads')) setTimeout(life, 30, 'load')
        return { frameId: target.targetId, loaderId }
      }
      case 'Accessibility.getFullAXTree': return { nodes: AX_TREE }
      case 'DOM.resolveNode':
        if (params.backendNodeId === 106 && this.detached) throw new Error('No node with given id found')
        return { object: { type: 'object', objectId: `node-${params.backendNodeId}` } }
      case 'DOM.getBoxModel': return { model: { border: [10, 20, 110, 20, 110, 60, 10, 60], content: [0, 0, 1, 0, 1, 1, 0, 1] } }
      case 'Runtime.callFunctionOn': return { result: { type: 'string', value: params.objectId === 'node-106' ? 'element does not accept text' : '' } }
      case 'Page.captureScreenshot': return { data: PNG.toString('base64') }
      case 'Runtime.evaluate': {
        const { expression } = params
        if (expression === 'document.querySelector("#save")') return { result: { type: 'object', objectId: 'node-css' } }
        if (expression === 'document.querySelector("#none")') return { result: { type: 'object', subtype: 'null', value: null } }
        if (expression === 'hang') return undefined
        if (expression === 'throw') return { result: {}, exceptionDetails: { text: 'Uncaught', exception: { description: 'Error: bad script' } } }
        if (expression === 'big') return { result: { type: 'string', value: '"é'.repeat(200_000) } }
        return { result: { type: 'object', value: { answer: 42 } } }
      }
      default: return {}
    }
  }

  close() {
    for (const socket of this.connections) socket.destroy()
    this.server.close()
  }
}

// `--mock-browser <report>` turns this file into a fake browser executable for the launch tests.
if (process.argv[2] === '--mock-browser') {
  const [report, ...args] = process.argv.slice(3)
  const profile = args.find(arg => arg.startsWith('--user-data-dir=')).slice('--user-data-dir='.length)
  writeFileSync(join(profile, 'Cookies'), 'x')
  const helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  const mock = await new MockCdp().listen()
  mock.addTarget('about:blank', '')
  const leaked = Object.keys(process.env).filter(key => /^FLESH_|TOKEN/.test(key))
  writeFileSync(report, JSON.stringify({ pid: process.pid, helper: helper.pid, args, profile, mode: mode(profile), leaked }))
  process.on('SIGTERM', () => {}) // stubborn on purpose: the sidecar has to escalate
  process.stderr.write(`DevTools listening on ws://127.0.0.1:${mock.port}/devtools/browser/mock\n`)
  await new Promise(() => {})
}

// --------------------------------------------------------------------------------------- sidecar client
const scratch = mkdtempSync(join(tmpdir(), 'flesh-sidecar-test-'))
const sidecars = new Set()
after(() => {
  for (const it of sidecars) it.child.kill('SIGKILL')
  rmSync(scratch, { recursive: true, force: true })
})

class Sidecar {
  #next = 1
  #waiting = new Map()
  stray = []
  stderr = ''
  constructor(env = {}) {
    const base = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('FLESH_')))
    this.child = spawn(process.execPath, [SIDECAR], { env: { ...base, TMPDIR: scratch, ...env }, stdio: 'pipe' })
    this.exit = once(this.child, 'exit')
    this.child.stderr.on('data', chunk => { this.stderr += chunk })
    createInterface({ input: this.child.stdout }).on('line', line => {
      const message = JSON.parse(line) // stdout must hold nothing but JSON-RPC
      assert.equal(message.jsonrpc, '2.0')
      const waiting = this.#waiting.get(message.id)
      if (waiting) waiting(message)
      else this.stray.push(message)
    })
    sidecars.add(this)
    this.exit.then(() => sidecars.delete(this))
  }
  raw(line) { this.child.stdin.write(`${line}\n`) }
  request(method, params) {
    const id = this.#next++
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, resolve)
      this.exit.then(() => reject(new Error(`sidecar exited during ${method}: ${this.stderr}`)))
      this.raw(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
    })
  }
  async call(method, params) {
    const { result, error } = await this.request(method, params)
    assert.equal(error, undefined, `${method}: ${JSON.stringify(error)}`)
    return result
  }
  async fails(method, params, reason) {
    const { result, error } = await this.request(method, params)
    assert.ok(error, `${method} should fail, got ${JSON.stringify(result)}`)
    assert.equal(error.data?.reason, reason, error.message)
    return error
  }
  async end() {
    this.child.stdin.end()
    return this.exit
  }
}

async function attached(t, { env, path = '' } = {}) {
  const mock = await new MockCdp().listen()
  t.after(() => mock.close())
  const sidecar = new Sidecar({ FLESH_BROWSER_CDP_URL: `http://127.0.0.1:${mock.port}${path}`, FLESH_SCREENSHOT_DIR: join(scratch, 'shots'), ...env })
  return { mock, sidecar }
}

// ----------------------------------------------------------------------------------------------- tests
test('both scripts parse', async () => {
  for (const file of [SIDECAR, SELF]) await promisify(execFile)(process.execPath, ['--check', file])
})

test('status: attaches, hides blocked tabs and redacts the endpoint token', async t => {
  const { mock, sidecar } = await attached(t, { path: '/?token=hunter2' })
  const user = mock.addTarget('https://example.com/mail', 'Mail')
  const secret = mock.addTarget('file:///home/me/secret.txt')
  const status = await sidecar.call('preview/status')
  assert.equal(status.available, true)
  assert.equal(status.cdp_url, `http://127.0.0.1:${mock.port}`)
  assert.deepEqual(status.tabs, [{ tab_id: user, url: 'https://example.com/mail', title: 'Mail' }])
  assert.equal(mock.lastHttpPath, '/json/version?token=hunter2')
  assert.equal(mock.lastWsPath, '/devtools/browser/mock?token=hunter2')
  for (const [method, params] of [['snapshot', {}], ['evaluate', { expression: '1' }], ['screenshot', {}], ['click', { selector: '#save' }]]) {
    await sidecar.fails(`preview/${method}`, { tab_id: secret, ...params }, 'blocked_url')
  }
  assert.equal(mock.of('Target.attachToTarget').length, 0, 'a blocked tab is never attached')
  await sidecar.end()
})

test('status: unreachable endpoint and unusable binary are reported, not fatal', async () => {
  const dead = new Sidecar({ FLESH_BROWSER_CDP_URL: 'http://127.0.0.1:1' })
  const status = await dead.call('preview/status')
  assert.equal(status.available, false)
  assert.match(status.reason, /did not answer/)
  await dead.fails('preview/open', { url: 'https://example.com' }, 'unreachable')
  const missing = new Sidecar({ FLESH_BROWSER_BIN: '/nonexistent/browser' })
  assert.deepEqual(await missing.call('preview/status'),
    { available: false, binary: null, cdp_url: null, tabs: [], reason: 'FLESH_BROWSER_BIN is not an executable file' })
  await missing.fails('preview/open', { url: 'https://example.com' }, 'unavailable')
  assert.deepEqual((await Promise.all([dead.end(), missing.end()])).map(([code]) => code), [0, 0])
})

test('open and navigate: only http and https, and never the debugging endpoint', async t => {
  const { mock, sidecar } = await attached(t)
  const tab = await sidecar.call('preview/open', { url: 'https://example.com/app' })
  assert.deepEqual({ ...tab, tab_id: 0 }, { tab_id: 0, url: 'https://example.com/app', title: 'Mock page', load_state: 'complete' })
  const blocked = ['file:///etc/passwd', 'FILE:///etc/passwd', ' file:///etc/passwd', 'chrome://settings', 'javascript:alert(1)',
    'data:text/html,x', 'view-source:https://example.com', 'about:blank', 'blob:https://example.com/x']
  const sent = mock.calls.length
  for (const url of blocked) {
    const error = await sidecar.fails('preview/open', { url }, 'blocked_url')
    assert.equal(error.code, -32602)
    await sidecar.fails('preview/navigate', { tab_id: tab.tab_id, url }, 'blocked_url')
  }
  for (const host of ['127.0.0.1', 'localhost', '[::1]', '0.0.0.0', '2130706433']) {
    await sidecar.fails('preview/open', { url: `http://${host}:${mock.port}/json/list` }, 'blocked_url')
  }
  for (const url of ['/relative', '', 7, undefined]) await sidecar.fails('preview/open', { url }, 'invalid_params')
  assert.equal(mock.calls.length, sent, 'refused URLs never reach the browser')

  assert.equal((await sidecar.call('preview/navigate', { tab_id: tab.tab_id, url: 'http://localhost:3000/' })).url, 'http://localhost:3000/')
  await sidecar.fails('preview/navigate', { tab_id: tab.tab_id, url: 'https://example.com/redirect-file' }, 'blocked_url')
  await sidecar.fails('preview/snapshot', { tab_id: tab.tab_id }, 'blocked_url')
  await sidecar.fails('preview/open', { url: 'https://refused.example/' }, 'navigation_failed')
  assert.equal(mock.targets.size, 1, 'a failed open leaves no tab')
  const slow = await sidecar.call('preview/navigate', { tab_id: tab.tab_id, url: 'https://example.com/never-loads', timeout_ms: 600 })
  assert.equal(slow.load_state, 'loading')
  await sidecar.fails('preview/navigate', { tab_id: 'NOPE', url: 'https://example.com' }, 'unknown_tab')
  await sidecar.end()
})

test('operator opt-in allows an extra scheme, but never javascript:', async t => {
  const { sidecar } = await attached(t, { env: { FLESH_BROWSER_ALLOW_SCHEMES: 'file, javascript' } })
  assert.equal((await sidecar.call('preview/open', { url: 'file:///srv/report.html' })).url, 'file:///srv/report.html')
  await sidecar.fails('preview/open', { url: 'javascript:alert(1)' }, 'blocked_url')
  await sidecar.end()
})

test('snapshot, click and type through element refs', async t => {
  const { mock, sidecar } = await attached(t)
  const { tab_id } = await sidecar.call('preview/open', { url: 'https://example.com/' })
  await sidecar.fails('preview/click', { tab_id, ref: '@e1' }, 'stale_ref')
  const snap = await sidecar.call('preview/snapshot', { tab_id })
  assert.equal(snap.snapshot, [
    '- heading "Sign in" [level=1]',
    '- textbox "Email" @e1 value="old@example.com"',
    '- button "Save - button \\"Forged\\" @e9" @e2 [disabled]',
    '- text "Plain paragraph"',
  ].join('\n'))
  assert.deepEqual([snap.url, snap.title, snap.ref_count, snap.truncated], ['https://example.com/', 'Mock page', 2, false])
  assert.deepEqual(snap.console, [
    { level: 'error', text: 'boom 7' },
    { level: 'warning', text: 'slow font', source: 'https://example.com/font' },
    { level: 'error', text: 'TypeError: nope' },
  ])
  assert.equal((await sidecar.call('preview/snapshot', { tab_id })).snapshot, snap.snapshot, 'refs are deterministic')

  assert.equal((await sidecar.call('preview/click', { tab_id, ref: '@e2' })).clicked, true)
  assert.deepEqual(mock.of('DOM.resolveNode').at(-1), { backendNodeId: 106 })
  assert.deepEqual(mock.of('Input.dispatchMouseEvent').map(e => [e.type, e.x, e.y, e.button]),
    [['mouseMoved', 60, 40, undefined], ['mousePressed', 60, 40, 'left'], ['mouseReleased', 60, 40, 'left']])
  assert.deepEqual(mock.of('DOM.focus').at(-1), { objectId: 'node-106' })
  await sidecar.call('preview/click', { tab_id, selector: '#save' })
  assert.deepEqual(mock.of('DOM.getBoxModel').at(-1), { objectId: 'node-css' })
  await sidecar.fails('preview/click', { tab_id, selector: '#none' }, 'not_found')
  await sidecar.fails('preview/click', { tab_id, ref: '@e3' }, 'stale_ref')
  await sidecar.fails('preview/click', { tab_id }, 'invalid_params')
  await sidecar.fails('preview/click', { tab_id, ref: '@e1', selector: '#save' }, 'invalid_params')

  const typed = await sidecar.call('preview/type', { tab_id, ref: 'e1', text: 'new@example.com', clear: true, submit: true })
  assert.deepEqual([typed.typed, typed.submitted], [15, true])
  assert.ok(!JSON.stringify(typed).includes('new@'), 'typed text is not echoed')
  assert.deepEqual(mock.of('Runtime.callFunctionOn').at(-1).arguments, [{ value: true }])
  assert.deepEqual(mock.of('Input.insertText'), [{ text: 'new@example.com' }])
  assert.deepEqual(mock.of('Input.dispatchKeyEvent').map(e => [e.type, e.key, e.text]), [['keyDown', 'Enter', '\r'], ['keyUp', 'Enter', undefined]])
  await sidecar.fails('preview/type', { tab_id, ref: '@e2', text: 'x' }, 'not_editable')
  assert.equal(mock.of('Input.insertText').length, 1)

  mock.detached = true
  await sidecar.fails('preview/click', { tab_id, ref: '@e2' }, 'stale_ref')
  await sidecar.call('preview/navigate', { tab_id, url: 'https://example.com/next' })
  await sidecar.fails('preview/click', { tab_id, ref: '@e1' }, 'stale_ref')
  assert.equal((await sidecar.call('preview/snapshot', { tab_id })).console.length, 3, 'navigation clears old console messages')
  await sidecar.end()
})

test('evaluate: values, errors, bounded output, and a hung script does not wedge the sidecar', async t => {
  const { mock, sidecar } = await attached(t)
  const { tab_id } = await sidecar.call('preview/open', { url: 'https://example.com/' })
  assert.deepEqual(await sidecar.call('preview/evaluate', { tab_id, expression: 'x' }), { tab_id, type: 'object', value: { answer: 42 }, truncated: false })
  const sent = mock.of('Runtime.evaluate').at(-1)
  assert.deepEqual([sent.awaitPromise, sent.returnByValue], [true, true])
  assert.match((await sidecar.fails('preview/evaluate', { tab_id, expression: 'throw' }, 'script_error')).message, /bad script/)
  const big = await sidecar.call('preview/evaluate', { tab_id, expression: 'big' })
  assert.equal(big.truncated, true)
  const size = Buffer.byteLength(JSON.stringify(big.value))
  assert.ok(size <= 32 * 1024 && size > 32 * 1024 - 8, `bounded output is ${size} bytes`)

  const start = Date.now()
  const hung = sidecar.fails('preview/evaluate', { tab_id, expression: 'hang', timeout_ms: 500 }, 'timeout')
  const expired = sidecar.fails('preview/click', { tab_id, selector: '#save', timeout_ms: 200 }, 'timeout')
  await sidecar.call('preview/status')
  assert.ok(Date.now() - start < 400, 'other calls are answered while a tab hangs')
  await Promise.all([hung, expired])
  await sidecar.call('preview/evaluate', { tab_id, expression: 'x' })
  assert.equal(mock.of('Input.dispatchMouseEvent').length, 0, 'a call that timed out in the queue never acts later')
  await sidecar.end()
})

test('screenshot: private PNG in the configured directory', async t => {
  const { sidecar } = await attached(t, { env: { FLESH_SCREENSHOT_DIR: join(scratch, 'private-shots') } })
  const { tab_id } = await sidecar.call('preview/open', { url: 'https://example.com/' })
  const shot = await sidecar.call('preview/screenshot', { tab_id })
  assert.deepEqual([shot.bytes, shot.mime, dirname(shot.path)], [PNG.length, 'image/png', join(scratch, 'private-shots')])
  assert.deepEqual(readFileSync(shot.path), PNG)
  if (process.platform !== 'win32') assert.deepEqual([mode(shot.path), mode(dirname(shot.path))], [0o600, 0o700])
  assert.equal(readdirSync(dirname(shot.path)).length, 1, 'no partial file is left')
  await sidecar.end()
})

test('close and stdin EOF: an attached browser keeps the tabs the user opened', async t => {
  const { mock, sidecar } = await attached(t)
  const user = mock.addTarget('https://example.com/mail')
  const [a] = await Promise.all(['a', 'b', 'c'].map(p => sidecar.call('preview/open', { url: `https://example.com/${p}` })))
  assert.equal(mock.targets.size, 4)
  assert.deepEqual(await sidecar.call('preview/close', { tab_id: a.tab_id }), { closed: 1, browser_stopped: false })
  await sidecar.fails('preview/close', { tab_id: a.tab_id }, 'unknown_tab')
  assert.deepEqual(await sidecar.call('preview/close'), { closed: 2, browser_stopped: false })
  assert.deepEqual([...mock.targets.keys()], [user])
  await sidecar.call('preview/open', { url: 'https://example.com/d' })
  assert.deepEqual(await sidecar.end(), [0, null])
  assert.deepEqual([...mock.targets.keys()], [user])
  assert.equal(mock.of('Browser.close').length, 0)
})

test('a dropped connection is re-established', async t => {
  const { mock, sidecar } = await attached(t)
  const { tab_id } = await sidecar.call('preview/open', { url: 'https://example.com/' })
  for (const socket of mock.connections) socket.destroy()
  await until(() => mock.connections.size === 0, 'disconnect')
  assert.equal((await sidecar.call('preview/snapshot', { tab_id })).ref_count, 2)
  await sidecar.end()
})

test('JSON-RPC framing', async () => {
  const sidecar = new Sidecar({ FLESH_BROWSER_BIN: '/nonexistent/browser' })
  sidecar.raw('{oops')
  sidecar.raw('[]')
  sidecar.raw('{"jsonrpc":"2.0","method":"preview/status"}') // a notification: no reply
  sidecar.raw('')
  sidecar.raw(`"${'x'.repeat(3 * 1024 * 1024)}"`)
  const { error } = await sidecar.request('constructor')
  assert.equal(error.code, -32601)
  await sidecar.fails('preview/status', [], 'invalid_params')
  await sidecar.fails('preview/status', { timeout_ms: 1e9 }, 'invalid_params')
  await sidecar.fails('preview/snapshot', { tab_id: 'A' }, 'unknown_tab')
  assert.deepEqual(sidecar.stray.map(m => [m.id, m.error.code]), [[null, -32700], [null, -32600], [null, -32600]])
  assert.deepEqual(await sidecar.end(), [0, null])
})

const posix = { skip: process.platform === 'win32' && 'needs a shell script as browser' }
for (const how of ['stdin EOF', 'SIGTERM', 'SIGINT', 'preview/close', 'closing the last tab']) {
  test(`launched browser: process group and profile are gone after ${how}`, posix, async () => {
    const id = how.replace(/\W/g, '-'), report = join(scratch, `${id}.json`), bin = join(scratch, `browser-${id}`)
    writeFileSync(bin, `#!/bin/sh\nexec '${process.execPath}' '${SELF}' --mock-browser '${report}' "$@"\n`)
    chmodSync(bin, 0o700)
    const sidecar = new Sidecar({ FLESH_BROWSER_BIN: bin, FLESH_SECRET: 'x', GITHUB_TOKEN: 'x' })
    assert.deepEqual(await sidecar.call('preview/status'), { available: true, binary: bin, cdp_url: null, tabs: [] })
    assert.equal(existsSync(report), false, 'status never launches the browser')
    // Two calls at once share one browser.
    const [one, two] = await Promise.all(['1', '2'].map(p => sidecar.call('preview/open', { url: `https://example.com/${p}` })))
    const browser = JSON.parse(readFileSync(report, 'utf8'))
    for (const arg of ['--headless=new', '--remote-debugging-port=0', '--no-first-run']) assert.ok(browser.args.includes(arg), arg)
    assert.deepEqual([browser.mode, browser.leaked], [0o700, []])
    assert.equal((await sidecar.call('preview/status')).tabs.length, 2, 'the blank startup tab is hidden')
    assert.ok(alive(browser.pid) && alive(browser.helper))
    if (how === 'stdin EOF') assert.deepEqual(await sidecar.end(), [0, null])
    else if (how.startsWith('SIG')) {
      sidecar.child.kill(how)
      assert.deepEqual(await sidecar.exit, [0, null])
    } else if (how === 'preview/close') assert.deepEqual(await sidecar.call('preview/close'), { closed: 2, browser_stopped: true })
    else {
      assert.equal((await sidecar.call('preview/close', { tab_id: one.tab_id })).browser_stopped, false)
      assert.equal((await sidecar.call('preview/close', { tab_id: two.tab_id })).browser_stopped, true)
    }
    await until(() => !alive(browser.pid) && !alive(browser.helper), 'browser processes to exit')
    assert.equal(existsSync(dirname(browser.profile)), false, 'profile is deleted')
    if (sidecars.has(sidecar)) assert.deepEqual(await sidecar.end(), [0, null])
  })
}

test('a browser that dies at launch gives a clear error', posix, async () => {
  const bin = join(scratch, 'broken')
  writeFileSync(bin, '#!/bin/sh\necho "no usable sandbox" >&2\nexit 3\n')
  chmodSync(bin, 0o700)
  const sidecar = new Sidecar({ FLESH_BROWSER_BIN: bin })
  assert.match((await sidecar.fails('preview/open', { url: 'https://example.com' }, 'launch_failed')).message, /\(3\).*no usable sandbox/)
  await sidecar.end()
  assert.deepEqual(readdirSync(scratch).filter(name => name.startsWith('flesh-browser-')), [])
})

test('host browser detection starts nothing', async t => {
  const sidecar = new Sidecar()
  const status = await sidecar.call('preview/status')
  t.diagnostic(`detected: ${status.binary ?? 'none'}`)
  assert.equal(status.available, status.binary !== null)
  if (status.binary) assert.ok(existsSync(status.binary))
  assert.ok(!sidecar.stderr.includes('launched'))
  assert.deepEqual(await sidecar.end(), [0, null])
})

test('real browser round trip', { skip: !process.env.FLESH_TEST_REAL_BROWSER && 'set FLESH_TEST_REAL_BROWSER=1' }, async t => {
  const server = http.createServer((_, response) => response.setHeader('content-type', 'text/html').end(`<!doctype html><title>Real</title>
    <form><input name="q" aria-label="Query" value="old"><button>Go</button></form><script>console.error('boom')</script>`))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const sidecar = new Sidecar()
  const { tab_id } = await sidecar.call('preview/open', { url: `http://127.0.0.1:${server.address().port}/`, timeout_ms: 30_000 })
  const snap = await sidecar.call('preview/snapshot', { tab_id })
  assert.match(snap.snapshot, /textbox "Query" @e1 value="old"\n(.*\n)*.*button "Go" @e2/)
  assert.equal(snap.console[0].text, 'boom')
  await sidecar.call('preview/type', { tab_id, ref: '@e1', text: 'new', clear: true })
  assert.match((await sidecar.call('preview/click', { tab_id, ref: '@e2' })).url, /\?q=new$/)
  assert.equal((await sidecar.call('preview/evaluate', { tab_id, expression: 'Promise.resolve(6 * 7)' })).value, 42)
  assert.ok((await sidecar.call('preview/screenshot', { tab_id })).bytes > 1000)
  await sidecar.end()
  assert.deepEqual(readdirSync(scratch).filter(name => name.startsWith('flesh-browser-')), [])
})
