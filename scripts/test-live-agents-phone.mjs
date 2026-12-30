#!/usr/bin/env node
// Real touch events and Chromium's computed button names. No daemon.
// node scripts/test-live-agents-phone.mjs [surface.wasm]
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { guard } from './guard.mjs'

const root = new URL('../apps/web/', import.meta.url), wasm = readFileSync(process.argv[2] ?? new URL('surface.wasm', root))
const fixture = JSON.parse(readFileSync(new URL('fixtures/corners.json', import.meta.url), 'utf8'))
const sleep = ms => new Promise(r => setTimeout(r, ms))

async function setUp(fixture) {
  await import('/ui-web/host.js')
  while (!window.__fleshRedraw) {
    if (document.querySelector('#error').textContent) throw Error(document.querySelector('#error').textContent)
    await new Promise(r => setTimeout(r, 20))
  }
  const { exports: e, handle: h } = window.__fleshWasm
  const send = (name, data) => {
    const bytes = new TextEncoder().encode(JSON.stringify(data)), p = e.blood_alloc(bytes.length, 16) >>> 0
    new Uint8Array(e.memory.buffer, p, bytes.length).set(bytes)
    e[name](h, p, bytes.length)
    e.blood_free(p, bytes.length)
    window.__fleshRedraw()
  }
  const card = { id: 'crew', component: 'Live', props: { source: 'agents' } }
  const a2ui_jsonl = [
    { createSurface: { surfaceId: 'workspace', title: 'Work', root: 'crew' } },
    { updateComponents: { surfaceId: 'workspace', components: [card] } },
    { beginRendering: { surfaceId: 'workspace', root: 'crew' } },
  ].map(m => JSON.stringify(m)).join('\n')
  window.show = (reverse, status = 'running', remove = false) => {
    const subagents = ['paper', 'paper-2'].map(handle => ({
      id: 'ag-' + handle, handle, title: 'Paper', project_id: 'alpha', project_path: '/home/me/alpha',
      parent_id: '', workspace_thread_id: 'main/alpha', status, task: 'x', harness: 'claude',
    }))
    if (remove) subagents.shift()
    send('flesh_apply_snapshot', { ...fixture, queue: [], schedules: [], prompts: [], a2ui_jsonl, subagents: reverse ? subagents.reverse() : subagents })
  }
  show(false)
  window.rows = () => [...document.querySelectorAll('button')].filter(el => (el.ariaLabel || el.getAttribute('aria-description') || '').startsWith('Open Paper'))
}

const page = readFileSync(new URL('index.html', root), 'utf8').split('<script type="module">')[0] +
  `<script>document.documentElement.dataset.theme='dark'</script><script type="module">(${setUp})(${JSON.stringify(fixture)}).catch(e => { window.failed = String(e) })</script>`
const types = { js: 'text/javascript', css: 'text/css', woff2: 'font/woff2', svg: 'image/svg+xml', wgsl: 'text/plain' }
const server = createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://x')
  if (pathname === '/') return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page)
  if (pathname === '/surface.wasm') return res.writeHead(200, { 'Content-Type': 'application/wasm' }).end(wasm)
  let file
  try { if (/^\/(ui-web|fonts)\/[\w./-]+$/.test(pathname)) file = readFileSync(new URL(pathname.slice(1), root)) } catch {}
  res.writeHead(file ? 200 : 404, { 'Content-Type': types[pathname.split('.').pop()] ?? 'text/plain' }).end(file)
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${server.address().port}/`, home = mkdtempSync(join(tmpdir(), 'flesh-agents-')), end = guard(home)
const run = (cmd, args, env) => spawn(cmd, args, { stdio: process.env.FLESH_BROWSER_LOG ? 'inherit' : 'ignore', env: { ...process.env, FLESH_RUN_TOKEN: '', HOME: home, FLESH_TEST_DIR: home, ...env } })
const port = 20000 + Math.floor(Math.random() * 20000)
try {
  run('chromium', ['--headless=new', '--no-first-run', '--disable-gpu', `--user-data-dir=${home}`, `--remote-debugging-port=${port}`, 'about:blank'])
  const connect = to => new Promise((ok, no) => { const w = new WebSocket(to); w.onopen = () => ok(w); w.onerror = no })
  let ws
  for (let i = 0; i < 200 && !ws; i++) {
    try { ws = await connect((await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page').webSocketDebuggerUrl) } catch { await sleep(100) }
  }
  if (!ws) throw Error(`Chromium did not start`)
  let seq = 0
  const waiting = new Map()
  ws.onmessage = ({ data }) => { const m = JSON.parse(data), w = waiting.get(m.id); waiting.delete(m.id); if (w) m.error ? w[1](Error(m.message ?? m.error.message)) : w[0](m.result) }
  const call = (method, params) => new Promise((ok, no) => { waiting.set(++seq, [ok, no]); ws.send(JSON.stringify({ id: seq, method, params })) })
  const js = async expression => {
    const r = await call('Runtime.evaluate', { expression, returnByValue: true })
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description)
    return r.result.value
  }
  await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 820, deviceScaleFactor: 1, mobile: true })
  await call('Emulation.setTouchEmulationEnabled', { enabled: true })
  await call('Page.navigate', { url })
  for (let i = 0; !(await js('window.rows?.().length === 2').catch(() => false)); i++) {
    if (i > 200) throw Error(await js('window.failed') || 'No rows')
    await sleep(50)
  }
  const names = (await call('Accessibility.getFullAXTree')).nodes.filter(n => n.role?.value === 'button').map(n => n.name.value).filter(n => n.startsWith('Open Paper'))
  const results = { names }
  const touch = (type, points) => call('Input.dispatchTouchEvent', { type, touchPoints: points })
  for (const test of ['scroll', 'reorder', 'refresh']) {
    await js('show(false)')
    await sleep(200)
    const point = await js('(()=>{const r=rows()[0].getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()')
    await touch('touchStart', [point])
    if (test === 'scroll') await touch('touchMove', [{ ...point, y: point.y - 30 }])
    else await js(test === 'reorder' ? 'show(true)' : 'show(false,"idle")')
    await sleep(250)
    await touch('touchEnd', [])
    await sleep(250)
    results[test] = await js('rows().length')
    if (!results[test]) await js('window.__fleshNav(-1)')
  }
  assert.deepEqual(results, { names: ['Open Paper @paper, Running', 'Open Paper @paper-2, Running'], scroll: 2, reorder: 2, refresh: 0 })
  for (const [key, code, windowsVirtualKeyCode] of [[' ', 'Space', 32], ['Enter', 'Enter', 13]]) {
    const typeKey = type => call('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode })
    for (const remove of [true, false]) {
      await js('show(false)')
      await sleep(200)
      assert.ok(await js('(rows()[0].focus(),document.activeElement === rows()[0])'))
      await typeKey('rawKeyDown')
      assert.equal(await js('rows().length'), 2, code + ' opened on keydown')
      await js(`show(false,"idle",${remove})`)
      await sleep(200)
      await typeKey('keyUp')
      await sleep(200)
      assert.equal(await js('rows().length'), remove ? 1 : 0, code + ' on changed or unchanged agent')
      if (!remove) await js('window.__fleshNav(-1)')
    }
  }
  ws.close()
  console.log('ok: Chromium touch, scroll, keys, redraw and computed Agents card names')
} finally {
  await end()
  server.close()
}
