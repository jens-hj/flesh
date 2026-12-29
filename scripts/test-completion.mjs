// Firefox WebDriver BiDi. Usage: node scripts/test-completion.mjs <daemon> <web-root>
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { guard, onlyMadeUp } from './guard.mjs'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'

const home = mkdtempSync(join(tmpdir(), 'flesh-completion-')), stop = guard(home)
const port = 24000 + process.pid % 8000, url = 'http://127.0.0.1:' + port
const owner = crypto.randomUUID().replaceAll('-', '').repeat(2)
try {
  for (const dir of ['profile', '.config/flesh/mesh', 'alpha/.agents/skills/first', 'alpha/.agents/skills/second']) {
    mkdirSync(join(home, dir), { recursive: true })
    if (dir.includes('skills')) writeFileSync(join(home, dir, 'SKILL.md'), 'Fixture')
  }
  writeFileSync(home + '/.config/flesh/mesh/owner.header', 'Authorization: Bearer ' + owner + '\n', { mode: 0o600 })
  onlyMadeUp(home)
  const daemon = spawn(resolve(process.argv[2]), ['--port', String(port), '--web-root', resolve(process.argv[3]), '--endpoint', url, home + '/alpha'],
    { cwd: home, env: { HOME: home, PATH: process.env.PATH, XDG_RUNTIME_DIR: home }, stdio: 'ignore' })
  for (let i = 0; i < 150 && daemon.exitCode === null; i++) {
    if (await fetch(url + '/api/health').then(r => r.ok, () => false)) break
    await sleep(100)
  }
  assert.equal(daemon.exitCode, null)
  // Two simultaneous loads can race the PWA worker claiming the first page.
  writeFileSync(home + '/profile/user.js', 'user_pref("dom.serviceWorkers.enabled", false);')
  const BP = port + 1
  spawn('firefox', ['--headless', '--no-remote', '--profile', home + '/profile', '--remote-debugging-port', String(BP), 'about:blank'], { stdio: 'ignore' })
  let ws
  for (let i = 0; i < 100 && !ws; i++) {
    try {
      ws = await new Promise((ok, no) => {
        const w = new WebSocket(`ws://127.0.0.1:${BP}/session`)
        w.onopen = () => ok(w)
        w.onerror = no
      })
    } catch { await sleep(150) }
  }
  assert.ok(ws, 'Firefox did not start')
  let id = 0
  const wait = new Map()
  ws.onmessage = m => {
    const d = JSON.parse(m.data)
    if (d.method === 'log.entryAdded' && d.params.level === 'error') {
      console.error('Browser error', d.params.type, d.params.stackTrace?.callFrames?.[0]?.lineNumber)
      process.exitCode = 1
    }
    if (!wait.has(d.id)) return
    const [ok, no] = wait.get(d.id)
    wait.delete(d.id)
    if (d.type === 'error') no(Error(d.message))
    else ok(d.result)
  }
  const call = (method, params) => new Promise((ok, no) => {
    wait.set(++id, [ok, no])
    ws.send(JSON.stringify({ id, method, params }))
  })
  await call('session.new', { capabilities: {} })
  await call('session.subscribe', { events: ['log.entryAdded'] })
  const context = (await call('browsingContext.getTree', {})).contexts[0].context
  const js = async expression => {
    const r = await call('script.evaluate', { expression, target: { context }, awaitPromise: true })
    if (r.exceptionDetails) throw Error(r.exceptionDetails.text)
    return r.result?.value
  }
  function preload(secret) {
    window.__fleshOwner = secret
    window.sent = []
    const request = window.fetch
    window.fetch = (u, o) => {
      if (/\/api\/(agent\/prompt|agents\/message)/.test(u)) {
        sent.push(JSON.parse(o.body))
        return Promise.resolve(new Response('{}'))
      }
      return request(u, o)
    }
  }
  await call('script.addPreloadScript', { functionDeclaration: '(' + preload + ').bind(null,' + JSON.stringify(owner) + ')' })
  await call('browsingContext.setViewport', { context, viewport: { width: 1400, height: 980 } })
  await call('browsingContext.navigate', { context, url, wait: 'complete' })
  await sleep(1800)
  assert.equal(await js("window.ta=document.querySelector('.flesh-md-area');ta.focus();window.__fleshSetUiScale(150);!!ta"), true)
  const down = '\ue015', up = '\ue013', tab = '\ue004', enter = '\ue007', esc = '\ue00c', ctrl = '\ue009', shift = '\ue008'
  const key = async (...keys) => {
    const actions = []
    for (const k of keys) {
      const chord = [k].flat()
      for (const value of chord) actions.push({ type: 'keyDown', value })
      for (const value of chord.reverse()) actions.push({ type: 'keyUp', value })
    }
    await call('input.performActions', { context, actions: [{ type: 'key', id: 'k', actions }] })
    await sleep(180)
  }
  const value = () => js('ta.value')
  const open = () => js('__fleshWasm.exports.flesh_has_autocomplete(__fleshWasm.handle)')
  const set = (text = '', pos = text.length) => js('ta.focus();ta.value=' + JSON.stringify(text) + ';ta.setSelectionRange(' + pos + ',' + pos + ');ta.dispatchEvent(new Event("input",{bubbles:true}))')
  const shot = async name => {
    if (process.env.SHOTS) writeFileSync(join(process.env.SHOTS, name + '.png'), Buffer.from((await call('browsingContext.captureScreenshot', { context })).data, 'base64'))
  }
  const other = (await call('browsingContext.create', { type: 'tab', background: true })).context
  await call('browsingContext.navigate', { context: other, url, wait: 'complete' })
  await sleep(1700)
  assert.equal((await call('script.evaluate', { expression: '!!window.__fleshWasm', target: { context: other }, awaitPromise: true })).result.value, true)
  await call('browsingContext.activate', { context })
  await js('ta.focus()')
  await key('/')
  assert.equal(await open(), 1)
  await sleep(1600)
  assert.equal(await open(), 1)
  await key(down)
  await shot('selected')
  assert.equal(await js('ta.selectionStart'), 1)
  await key(tab)
  assert.equal(await value(), '/goal ')
  await set()
  await key('/', up)
  await sleep(500)
  await shot('wrapped')
  await key(enter)
  assert.equal(await value(), '/adapt')
  await set()
  await key('/', up, down, enter)
  assert.equal(await value(), '/model ')
  assert.equal(await open(), 1)
  await key(enter)
  assert.match(await value(), /^\/model .+/)
  assert.equal(await open(), 0)
  await set()
  await key('/', down, 'c', 'l', 'e', 'a', 'r', enter)
  assert.equal(await value(), '/clear')
  assert.equal(await open(), 0)
  for (const before of [' ', '\n', '[IMG #1] ', '[QTE #1] [FILE #2] ']) {
    await set(before)
    await key('/', down, tab)
    assert.equal(await value(), before + '/goal ')
  }
  for (const before of ['words ', 'and', '12', '/tmp']) {
    await set(before)
    await key('/')
    assert.equal(await open(), 0)
  }
  for (const trigger of ['$', '@']) {
    await set()
    await key(trigger, enter)
    assert.ok((await value()).length > 1)
    const prefix = 'before [QTE #1] ', suffix = ' after [IMG #2]'
    await set(prefix + suffix, prefix.length)
    await key(trigger, down, tab)
    const result = await value()
    assert.ok(result.startsWith(prefix + trigger) && result.endsWith(suffix) && result.length > prefix.length + suffix.length + 1, result)
    assert.equal(await js('document.activeElement===ta'), true)
    assert.equal(await js('ta.selectionStart'), result.indexOf('after'))
    await key([ctrl, 'z'])
    assert.equal(await value(), prefix + trigger + suffix)
  }
  await set()
  await key('/', esc)
  assert.equal(await open(), 0)
  await key([shift, enter])
  assert.equal(await value(), '/\n')
  await set('- plain')
  await key(tab)
  assert.equal(await value(), '  - plain')
  await key([shift, tab])
  assert.equal(await value(), '- plain')
  assert.equal(await js('sent.length'), 0)
  await set()
  await key('/', down, enter, enter)
  await sleep(500)
  assert.equal(await js('sent.length'), 1)
  assert.equal(await js('sent[0].prompt'), '/goal')
  await key('/')
  assert.equal(await open(), 1)
  await key([ctrl, enter])
  await sleep(500)
  assert.equal(await js('sent.at(-1).mode'), 'queue')
  await set()
  await js(`(async () => {
    const s = await (await window.__fleshApiFetch('/api/workspace')).json()
    s.is_running = true
    s.is_thinking = true
    s.active_prompt = 'Testing'
    const {exports:e, handle} = __fleshWasm
    const bytes = new TextEncoder().encode(JSON.stringify(s)), ptr = e.blood_alloc(bytes.length, 16)
    new Uint8Array(e.memory.buffer, ptr, bytes.length).set(bytes)
    e.flesh_apply_snapshot(handle, ptr, bytes.length)
    e.blood_free(ptr, bytes.length)
    window.__fleshRedraw()
  })()`)
  await sleep(250)
  assert.match(await js('ta.placeholder'), /^Steer/)
  const count = await js('sent.length')
  await key('/', down, enter)
  assert.equal(await js('sent.length'), count)
  assert.equal(await value(), '/goal ')
  await key(enter)
  await sleep(400)
  assert.equal(await js('sent.length'), count + 1)
  assert.equal(await js('sent.at(-1).mode'), 'steer')
  await set()
  await key([ctrl, 'k'])
  await sleep(400)
  const palette = "document.querySelector('input[placeholder^=Jump],textarea[placeholder^=Jump]')"
  assert.equal(await js(palette + '?.focus();!!' + palette), true)
  await key(up)
  await shot('palette')
  await key(down, esc)
  await sleep(300)
  console.log('ok: real Firefox completion keys')
  ws.close()
} finally { await stop() }
