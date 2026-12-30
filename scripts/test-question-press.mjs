#!/usr/bin/env node
// node scripts/test-question-press.mjs [surface.wasm]   Chromium, no daemon.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { guard } from './guard.mjs'

const root = new URL('../apps/web/', import.meta.url)
const wasm = readFileSync(process.argv[2] && process.argv[2] !== '--browser' ? process.argv[2] : new URL('surface.wasm', root))
const fixture = JSON.parse(readFileSync(new URL('fixtures/corners.json', import.meta.url)))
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
  window.changed = 0
  window.addEventListener('flesh-press-changed', () => window.changed++)
  window.showCard = (id, kind, is_running) => {
    const card = { kind, id, thread_id: 'main/alpha', project_id: 'alpha', title: 'Build limits',
      blocking: kind !== 'async_question', questions: kind === 'async_question'
        ? [{ id: 'one', question: 'Which size?', options: [{ label: 'Small' }] }] : [] }
    send('flesh_apply_snapshot', { ...fixture, queue: [], schedules: [], is_running, user_prompts: [card] })
  }
  window.pop = () => {
    const cap = 32000, p = e.blood_alloc(cap, 16) >>> 0
    const n = e.flesh_pop_outbound(h, p, cap)
    const text = new TextDecoder().decode(new Uint8Array(e.memory.buffer, p, n))
    e.blood_free(p, cap)
    return text ? JSON.parse(text) : null
  }
  window.controls = () => [...document.querySelectorAll('button')].map(b => {
    const { x, y, width, height } = b.getBoundingClientRect()
    return { name: b.ariaLabel || b.getAttribute('aria-description') || '', x: x + width / 2, y: y + height / 2, disabled: b.disabled }
  })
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
const home = mkdtempSync(join(tmpdir(), 'flesh-press-')), end = guard(home)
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
  const resize = height => call('Emulation.setDeviceMetricsOverride', { width: 393, height, deviceScaleFactor: 1, mobile: false })
  await resize(852)
  await call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 })
  await call('Page.navigate', { url: 'http://127.0.0.1:' + server.address().port })
  for (let i = 0; !(await js('!!window.showCard')); i++) { assert(i < 200); await sleep(50) }
  const button = async name => {
    const b = (await js('controls()')).find(b => b.name === name)
    assert(b, 'Missing ' + name)
    return b
  }
  const show = async (id, kind = 'async_question', busy = false) => {
    await js(`showCard('${id}', '${kind}', ${busy})`)
    await sleep(650)
  }
  const touch = (type, { x, y }) => call('Input.dispatchTouchEvent', {
    type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }],
  })
  const mouse = (type, { x, y }) => call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
  for (const device of ['touch', 'mouse']) {
    const down = p => device === 'touch' ? touch('touchStart', p) : mouse('mousePressed', p)
    const up = p => device === 'touch' ? touch('touchEnd', p) : mouse('mouseReleased', p)
    for (const test of ['resize', 'redraw', 'replacement', 'move']) {
      const id = device + test
      await resize(test === 'resize' ? 545 : 852)
      await show(id)
      if (test === 'resize') {
        await js('document.querySelector("input[placeholder^=Answer]").focus()')
        await call('Input.insertText', { text: 'Small' })
      } else {
        const option = await button('Small')
        await down(option)
        await sleep(60)
        await up(option)
      }
      await sleep(200)
      const at = await button('Submit')
      assert(!at.disabled, id + ' is ready')
      await down(at)
      await sleep(80)
      if (test === 'replacement') await show('other', 'approval')
      if (test === 'redraw') await show(id, 'async_question', true)
      if (test === 'resize') {
        await js('document.activeElement.blur()')
        await resize(852)
      }
      if (test === 'move') {
        at.y -= 65
        if (device === 'touch') await touch('touchMove', at)
        else await mouse('mouseMoved', at)
      }
      await sleep(250)
      const send = test === 'resize' || test === 'redraw'
      if (send) assert.notEqual((await button('Submit')).y, at.y, 'button should move')
      await up(at)
      await sleep(200)
      const result = await js('pop()')
      if (send) {
        assert.equal(result?.endpoint, '/api/prompts/answer', id)
        const body = JSON.parse(result.body_json)
        assert.equal(body.prompt_id, id)
        assert.deepEqual(body.answers[0].selected, ['Small'])
      } else assert.equal(result, null, id)
      assert.equal(await js('pop()'), null)
      if (test === 'replacement') assert.equal(await js('changed'), device === 'touch' ? 1 : 3)
    }
    // Same label and same position, but a different agent request.
    await show('before', 'approval')
    const approve = await button('Approve once')
    await down(approve)
    await show('after', 'approval')
    await up(approve)
    await sleep(180)
    assert.equal(await js('pop()'), null)
    assert.equal(await js('changed'), device === 'touch' ? 2 : 4)
    if (device === 'touch') {
      await down(approve)
      await sleep(60)
      await up(approve)
      await sleep(180)
      const accepted = await js('pop()')
      assert.equal(JSON.parse(accepted.body_json).prompt_id, 'after')
    }
  }
  await show('secret', 'secret')
  assert(await js(`!!(window.field = document.querySelector('input[type=password][placeholder="Enter the secret"]'))`))
  await js('field.focus()')
  await call('Input.insertText', { text: 'Sample' })
  await sleep(200)
  assert(await js('field.value.length > 0'))
  await show('next', 'secret')
  assert(await js(`!field.value && !document.querySelector('input[type=password][placeholder="Enter the secret"]').value`))
  ws.close()
  console.log('ok: held Submit across keyboard resize, redraw, replacement, scroll and mouse movement, masked fields')
} finally { server.close(); await end() }
