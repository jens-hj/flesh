#!/usr/bin/env node
// node scripts/test-chat-scroll.mjs [surface.wasm] (Firefox or MINI=/path/to/WebKitGTK/MiniBrowser)
// Browser input goes through the page host. Only the data source is simulated.
import { readFileSync, mkdtempSync } from 'node:fs'
import { guard } from './guard.mjs'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import assert from 'node:assert/strict'

async function exercise() {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  const frame = () => new Promise(requestAnimationFrame)
  await import('/ui-web/host.js')
  while (!window.__fleshRedraw) {
    if (document.querySelector('#error').textContent) throw Error(document.querySelector('#error').textContent)
    await frame()
  }
  const { exports: e, handle: h } = window.__fleshWasm
  const send = (name, data) => {
    const bytes = new TextEncoder().encode(typeof data === 'string' ? data : JSON.stringify(data))
    const p = e.blood_alloc(bytes.length, 16)
    new Uint8Array(e.memory.buffer, p, bytes.length).set(bytes)
    const changed = e[name](h, p, bytes.length)
    e.blood_free(p, bytes.length)
    if (!changed) throw Error(name)
    window.__fleshRedraw()
  }
  const snap = await (await fetch('/snapshot')).json()

  snap.a2ui_jsonl = snap.a2ui_jsonl.split('\n').map(line => {
    const m = JSON.parse(line), agent = m.updateDataModel?.surfaceId === 'agent-console' && m.updateDataModel.value.agent
    if (agent) agent.logs = Array.from({ length: 100 }, (_, i) => (i % 2 ? '< ' : '> ') + 'Paragraph ' + i + ' in this long conversation.')
    return JSON.stringify(m)
  }).join('\n')
  const rows = Array.from({ length: 56 }, (_, i) => ({ ...snap.queue[0], id: 100 + i, prompt: 'Waiting ' + i }))
  const question = { id: 'q', kind: 'question', title: 'Choose a sample', status: 'pending', project_id: 'alpha' }
  const surface = document.querySelector('#surface')
  const { STRIDE, SURFACE } = await import('/ui-web/abi.js')
  // Read the same layout probes as the page without stepping the clock or redrawing it.
  const cap = 256, size = cap * STRIDE.surface, ptr = e.blood_alloc(size, 16)
  function slot(id) {
    const count = e.read_surface_surfaces(h, ptr, cap)
    for (let i = 0; i < count; i++) {
      const d = new DataView(e.memory.buffer, ptr + i * STRIDE.surface, STRIDE.surface)
      if (d.getUint32(SURFACE.slotId, true) === id) return [SURFACE.y, SURFACE.h].map(k => d.getFloat32(k, true))
    }
    throw Error('Missing layout probe ' + id)
  }
  const top = () => slot(9002)[0]
  function touch(target, type, x, y) {
    target.dispatchEvent(new PointerEvent('pointer' + type, {
      clientX: x, clientY: y, bubbles: true, cancelable: true, pointerType: 'touch',
      isPrimary: true, pointerId: 8, button: 0, buttons: type === 'up' ? 0 : 1,
    }))
  }
  const results = []
  await document.fonts.ready
  for (const [w, height, pct] of [[1440, 900, 100], [393, 852, 100], [393, 852, 150]]) {
    const phone = w === 393, scale = pct / 100
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: phone ? 3 : 2 })
    surface.style.cssText = 'max-height:none!important;height:' + height + 'px!important;width:' + w + 'px!important'
    window.__fleshSetUiScale(pct)
    window.dispatchEvent(new Event('resize'))
    await wait(180)
    for (const mode of ['idle', 'live', 'queue', 'question']) {
      const live = mode !== 'idle'
      send('flesh_apply_snapshot', { ...snap, queue: ['queue', 'question'].includes(mode) ? rows : [],
        schedules: [], user_prompts: mode === 'question' ? [question] : [], is_running: live, is_thinking: live })
      send('flesh_resume', { project_id: 'alpha', raw_chat: true })
      if (phone) {
        send('flesh_radial_commit', 'chat_ws')
        await wait(240)
        // The Chat segment of the phone's pane bar, not the Raw Chat shortcut.
        const x = 95 * scale, y = 69 * scale, tab = document.elementFromPoint(x, y)
        touch(tab, 'down', x, y)
        touch(tab, 'up', x, y)
      }
      await wait(420)
      const start = top(), foot = slot(9004)[0], [vy, vh] = slot(9001)
      if (start >= 0 || (phone && vy < 80)) throw Error('Long chat did not open')
      const x = Math.round(w * .53), y = Math.round((vy + foot) * scale / 2)
      const target = document.elementFromPoint(x, y)
      const wheel = deltaY => target.dispatchEvent(new WheelEvent('wheel', { clientX: x, clientY: y, bubbles: true, cancelable: true, deltaY }))
      let n = 0
      const stream = () => {
        if (live) send('flesh_apply_event', { type: 'stream_delta', d: { text: 'Sample text for scrolling. '.repeat(++n), thinking: false } })
      }
      if (phone) touch(target, 'down', x, y)
      let total = 0, error = 0
      const measure = () => { error = Math.max(error, Math.abs((top() - start) * scale - total)) }
      // A stream update lands just before the first scroll, still waiting for its animation frame.
      for (const dy of phone ? [11, 10, 10, 8, 6, 4, 2, 1] : [1, 3, 7, 10, 10, 8, 6, 4, 2, 1]) {
        stream()
        total += dy
        if (phone) touch(target, 'move', x, y + total)
        else wheel(-dy)
        await frame()
        measure()
      }
      if (phone) touch(target, 'up', x, y + total)
      if (!live && !phone) {
        // A small correction near the end should not resume auto-follow.
        wheel(45)
        total -= 45
        await frame()
        measure()
      }
      for (let i = 0; i < 8; i++) { stream(); await frame(); measure() }
      await wait(140)
      measure()
      send('flesh_radial_commit', 'chat_scroll_bot')
      // The return glide takes more wall time under software rendering.
      const distance = () => Math.abs(slot(9003)[0] + slot(9003)[1] - vy - vh)
      for (let i = 0; i < 60 && distance() > .5; i++) await frame()
      await frame()
      stream()
      await frame()
      await frame()
      results.push({ w, pct, mode, error, endError: distance() })
    }
  }
  e.blood_free(ptr, size)
  return results
}

const root = new URL('../apps/web/', import.meta.url)
const wasm = readFileSync(process.argv[2] ?? new URL('surface.wasm', root))
const fixture = readFileSync(new URL('fixtures/corners.json', import.meta.url))
const page = readFileSync(new URL('index.html', root), 'utf8').split('<script type="module">')[0] + `
<script type="module">

const done = data => fetch('/done', { method: 'POST', body: JSON.stringify(data) });
(${exercise.toString()})().then(done, e => done({ error: String(e) + e.stack }))
</script>`
const types = { js: 'text/javascript', css: 'text/css', woff2: 'font/woff2', svg: 'image/svg+xml', wgsl: 'text/plain' }
const result = Promise.withResolvers()
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname
  if (path === '/done') {
    let body = ''
    for await (const chunk of req) body += chunk
    res.end()
    result.resolve(body)
    return
  }
  if (path === '/') return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page)
  if (path === '/snapshot') return res.end(fixture)
  if (path === '/surface.wasm') return res.writeHead(200, { 'Content-Type': 'application/wasm' }).end(wasm)
  const type = types[path.split('.').pop()]
  if (type && /^\/(ui-web|fonts)\/[\w./-]+$/.test(path)) {
    try {
      const file = readFileSync(new URL(path.slice(1), root))
      return res.writeHead(200, { 'Content-Type': type }).end(file)
    } catch {}
  }
  res.writeHead(404).end()
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const profile = mkdtempSync(tmpdir() + '/flesh-scroll-'), end = guard(profile)
const url = 'http://127.0.0.1:' + server.address().port
const browser = process.env.MINI || 'firefox'
const args = process.env.MINI ? [url] : ['--headless', '--no-remote', '--profile', profile, url]
const ff = spawn(browser, args, { stdio: 'ignore', env: { ...process.env, HOME: profile, FLESH_TEST_DIR: profile } })
const closed = once(ff, 'close')
const timeout = setTimeout(() => result.reject(Error('Browser timed out')), 120000)
try {
  const report = JSON.parse(await Promise.race([result.promise, closed.then(() => { throw Error('Browser exited early') })]))
  assert.ifError(report.error)
  assert.equal(report.length, 12)
  const failures = report.filter(r => r.error > 1 || r.endError > 1)
  assert.deepEqual(failures, [], 'Chat moved away from the requested position')
  console.log('ok: touch and fine wheel in 12 chats, streaming, queue, question and return to end')
} finally {
  clearTimeout(timeout)
  await end()
  server.close()
}
