#!/usr/bin/env node
// node scripts/test-queue-select.mjs [surface.wasm]   Chromium, no daemon. FLESH_SHOT keeps pictures.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { guard } from './guard.mjs'

const root = new URL('../apps/web/', import.meta.url)
const wasm = readFileSync(process.argv[2] ?? new URL('surface.wasm', root))
const fixture = JSON.parse(readFileSync(new URL('fixtures/corners.json', import.meta.url)))
// Leave enough chat to scroll the live card away and see the divider above the queue.
fixture.a2ui_jsonl = fixture.a2ui_jsonl.split('\n').map(line => {
  const part = JSON.parse(line)
  const agent = part.updateDataModel?.value?.agent
  if (agent) agent.logs = Array.from({ length: 60 }, (_, i) => (i % 2 ? '< ' : '> ') + 'Sample line ' + i)
  return JSON.stringify(part)
}).join('\n')
async function setup(fixture) {
  await import('/ui-web/host.js')
  while (!window.__fleshRedraw) await new Promise(r => setTimeout(r, 20))
  const { exports: e, handle: h } = window.__fleshWasm
  const send = (name, data) => {
    const bytes = new TextEncoder().encode(JSON.stringify(data)), p = e.blood_alloc(bytes.length, 16) >>> 0
    new Uint8Array(e.memory.buffer, p, bytes.length).set(bytes)
    const ok = e[name](h, p, bytes.length)
    e.blood_free(p, bytes.length)
    if (!ok) throw Error(name)
    window.__fleshRedraw()
  }
  window.loadQueue = (view, ids, first = false) => {
    const rows = ids.map(id => ({ ...fixture.queue[0], id, prompt: 'Waiting ' + id, mode: 'queue' }))
    const agent = { id: 'ag-1', handle: 'helper', title: 'helper', project_id: 'alpha', project_path: '/home/me/alpha',
      workspace_thread_id: 'main/alpha', status: 'running', task: 'Sample', message_queue: rows.map(({ id, prompt }) =>
        ({ id, from_handle: 'user', to_handle: 'helper', body: prompt, mode: 'queue', timestamp: 0 })) }
    const snap = { ...fixture, queue_thread_id: view === 'thread' ? 'extra' : 'main/alpha', queue_paused: ids.length === 120, schedules: [], is_running: true, finishing: false, waits_for: '',
      queue: view === 'agent' ? [] : rows, subagents: view === 'agent' ? [agent] : [] }
    send(first ? 'flesh_apply_snapshot' : 'flesh_apply_queue', snap)
    if (first && view !== 'agent') send('flesh_resume', { project_id: 'alpha', raw_chat: true, thread_id: view === 'thread' ? 'extra' : '' })
    if (first && view === 'thread') send('flesh_apply_queue', snap)
  }
  window.controls = () => [...document.querySelectorAll('button')].map(b => {
    const { x, y, width, height } = b.getBoundingClientRect()
    return { name: b.ariaLabel || b.getAttribute('aria-description') || '', x: x + width / 2, y: y + height / 2, width, height, role: b.role, checked: b.ariaChecked }
  })
  window.look = (pct, light) => { e.flesh_set_theme_flags(h, +light); window.__fleshSetUiScale(pct); window.__fleshRedraw() }
}
const page = readFileSync(new URL('index.html', root), 'utf8').split('<script type="module">')[0] +
  `<script type="module">(${setup})(${JSON.stringify(fixture)})</script>`
const types = { js: 'text/javascript', css: 'text/css', woff2: 'font/woff2', svg: 'image/svg+xml', wgsl: 'text/plain' }
const server = createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://x')
  if (pathname === '/') return res.writeHead(200, { 'Content-Type': 'text/html' }).end(page)
  if (pathname === '/surface.wasm') return res.writeHead(200, { 'Content-Type': 'application/wasm' }).end(wasm)
  let file
  try { if (/^\/(ui-web|fonts)\/[\w./-]+$/.test(pathname)) file = readFileSync(new URL(pathname.slice(1), root)) } catch {}
  res.writeHead(file ? 200 : 404, { 'Content-Type': types[pathname.split('.').pop()] ?? 'text/plain' }).end(file)
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
const home = mkdtempSync(join(tmpdir(), 'flesh-select-')), end = guard(home)
try {
  spawn(process.env.CHROMIUM || 'chromium', ['--headless', '--no-first-run', '--remote-debugging-port=0', '--user-data-dir=' + home, 'about:blank'],
    { stdio: 'ignore', env: { ...process.env, HOME: home, FLESH_RUN_TOKEN: '' } })
  let ws
  for (let i = 0; i < 150 && !ws; i++) {
    await sleep(100)
    try {
      const port = parseInt(readFileSync(join(home, 'DevToolsActivePort')))
      const pages = await (await fetch('http://127.0.0.1:' + port + '/json')).json()
      ws = new WebSocket(pages.find(t => t.type === 'page').webSocketDebuggerUrl)
    } catch {}
  }
  assert(ws, 'Chromium did not start')
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no })
  let seq = 0
  const call = (method, params) => new Promise((ok, no) => {
    const id = ++seq
    ws.onmessage = ({ data }) => {
      const m = JSON.parse(data)
      if (m.id === id) m.error ? no(Error(m.error.message)) : ok(m.result)
    }
    ws.send(JSON.stringify({ id, method, params }))
  })
  const js = async expression => {
    const r = await call('Runtime.evaluate', { expression, returnByValue: true })
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description)
    return r.result.value
  }
  const viewport = width => call('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
  const click = async ({ x, y }) => {
    for (const type of ['mousePressed', 'mouseReleased']) await call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
    await sleep(180)
  }
  const key = async (key, windowsVirtualKeyCode) => {
    await js('document.querySelector("[role=checkbox]").focus()')
    await sleep(100)
    for (const type of ['keyDown', 'keyUp']) await call('Input.dispatchKeyEvent', { type, key, code: key === ' ' ? 'Space' : key, windowsVirtualKeyCode })
    await sleep(180)
  }
  const buttons = () => js('controls()')
  const rows = async () => (await buttons()).filter(b => /^(Select queued message|Deselect message)/.test(b.name)).sort((a, b) => a.y - b.y)
  const check = async (state, order) => {
    const box = (await buttons()).find(b => b.name === 'Select all queued messages')
    assert(box, 'Missing Select all queued messages')
    assert.equal(box.role, 'checkbox')
    assert.equal(box.checked, state)
    if (order) assert.deepEqual((await rows()).map(b => Number(b.name.match(/^Deselect message #(\d+)/)?.[1] || 0)), order)
    return box
  }
  const shot = async name => {
    if (!process.env.FLESH_SHOT) return
    const png = await call('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(process.env.FLESH_SHOT, name + '.png'), Buffer.from(png.data, 'base64'))
  }
  for (const view of ['main', 'agent', 'thread']) {
    await viewport(1440)
    await call('Page.navigate', { url: 'http://127.0.0.1:' + server.address().port })
    for (let i = 0; !(await js('!!window.loadQueue')); i++) { assert(i < 200); await sleep(50) }
    const load = async (ids, first = false) => { await js(`loadQueue('${view}',[${ids}],${first})`); await sleep(350) }
    await load([8, 3, 5], true)
    if (view === 'agent') {
      await click((await buttons()).find(b => b.name === 'Expand subagents'))
      await click((await buttons()).find(b => b.name.includes('helper')))
      await sleep(500)
    }
    for (let i = 0; (await rows()).length !== 3; i++) { assert(i < 60, view + ' queue not visible'); await sleep(100) }
    const start = await check('false', [0, 0, 0])
    assert(Math.abs(start.x - (await rows())[0].x) <= 1)
    await click((await rows())[2])
    await click((await rows())[0])
    const mixed = await check('mixed', [2, 0, 1])
    assert.equal(start.y, mixed.y)
    if (view === 'main') await shot('mixed')
    await click(mixed)
    await check('true', [1, 2, 3])
    await key(' ', 32)
    await check('false', [0, 0, 0])
    await key('Enter', 13)
    await check('true', [1, 2, 3])
    if (view === 'main') {
      const dozen = Array.from({ length: 12 }, (_, i) => i + 1)
      await load(dozen)
      await click(await check('mixed'))
      const pressOverUpdate = async ({ x, y }, next) => {
        for (const type of ['mousePressed', 'mouseReleased']) {
          await call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
          if (type === 'mousePressed') await load(next)
        }
        await sleep(200)
      }
      await pressOverUpdate(await check('true'), [...dozen, 13])
      await check('mixed')
      await click(await check('mixed'))
      await click(await check('true'))
      await pressOverUpdate((await rows())[0], [99, ...dozen])
      await check('false')
      await load([8, 3, 5])
      await click(await check('false'))
    }
    await load([8, 3, 5, 9])
    await check('mixed', [1, 2, 3, 0])
    await load([8, 5, 9])
    await check('mixed', [1, 2, 0])
    await load([5])
    await click(await check('true', [1]))
    const single = await check('false', [0])
    await click(single)
    await load([])
    assert(!(await buttons()).some(b => b.name === 'Select all queued messages'))
    await load([8, 3, 5])
    const widths = view === 'main' ? [1440, 390, 260] : [390]
    for (const width of widths) for (const pct of [100, 150]) for (const light of (view === 'main' ? [false, true] : [false])) {
      await viewport(width)
      await js(`look(${pct},${light})`)
      await sleep(400)
      if (view === 'agent') {
        // The transcript is pinned to its end. Scroll back to the queue after shrinking the viewport.
        await call('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 120, y: 280, deltaX: 0, deltaY: -1200 })
        await sleep(600)
      }
      if (view === 'main') {
        await call('Input.dispatchMouseEvent', { type: 'mouseWheel', x: width / 2, y: 180, deltaX: 0, deltaY: -1200 })
        await sleep(600)
        for (const count of [1, 12, 120]) {
          await load(Array.from({ length: count }, (_, i) => i + 1))
          assert((await buttons()).some(b => b.name === `Fold queue, ${count} queued${count === 120 ? " · paused" : ""}`))
          await shot(`heading-${count}-${width}-${pct}-${light}`)
        }
      }
      if (view === 'main' && width === 390 && pct === 100 && !light) {
        const { x, y } = await check('false')
        await call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
        await load([8, 3, 5])
        await call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await sleep(180)
        await check('false', [0, 0, 0])
      }
      const box = await check('false')
      if (width < 780) assert(box.width >= 44 && box.height >= 44)
      await click(box)
      const all = await check('true')
      assert.equal(box.y, all.y)
      await shot(`${view}-${width}-${pct}-${light}`)
      await click(all)
      await check('false')
    }
    console.log('ok', view)
  }
  ws.close()
} finally { server.close(); await end() }
