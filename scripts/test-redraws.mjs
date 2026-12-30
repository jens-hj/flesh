#!/usr/bin/env node
// node scripts/test-redraws.mjs [surface.wasm]  (Firefox, no daemon or accounts)
// Exercise the actual browser host, including the frame scheduler and Canvas2D text.
import { readFileSync, mkdtempSync } from 'node:fs'
import { guard } from './guard.mjs'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import assert from 'node:assert/strict'

async function checkFeedback() {
  const { createFeedbackView } = await import('/ui-web/feedback.js')
  const { FEEDBACK_SLOT } = await import('/ui-web/embeds.js')
  for (const can_post of [true, false]) {
    const paths = [], opened = []
    let copied = ''
    const win = { document, innerWidth: 1400, navigator: { clipboard: { writeText: value => { copied = value } } },
      open: url => opened.push(url) }
    const view = createFeedbackView({ container: document.body, win, onEvent() {}, apiFetch: async (path, opts) => {
      paths.push(path)
      if (path.endsWith('/post')) {
        const sent = JSON.parse(opts.body)
        if (sent.login === 'visitor' && sent.body === 'Edited\n🩸\n\n<!-- flesh-feedback:1 -->') throw Error('offline')
        return { ok: true, json: () => ({ url: 'https://github.com/jens-hj/flesh/issues/4' }) }
      }
      return { ok: true, json: () => ({ can_post, login: can_post ? 'visitor' : '' }) }
    } })
    view.sync({ surfaces: [{ slotId: FEEDBACK_SLOT, visible: true, rect: [0, 0, 240, 460] }] }, 1, 66536, 0)
    const form = view.el.querySelector('form')
    const [text, title, body] = form.elements
    const submit = form.querySelector('button[type=submit]')
    const input = (field, value) => {
      field.value = value
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
    const blocked = () => {
      if (!submit.disabled) throw Error('Empty feedback enabled')
      form.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }))
      form.requestSubmit()
      if (paths.length > expected) throw Error('Empty feedback submitted')
    }
    let expected = 0
    if (submit.textContent !== 'Preview') throw Error('Missing preview action')
    if (form.querySelector('[role=switch],input[type=checkbox]') || paths.length) throw Error('Feedback queried automation')
    blocked()
    input(text, '   ')
    blocked()
    input(text, 'x')
    if (submit.disabled) throw Error('First character did not enable feedback')
    input(text, '')
    blocked()
    input(text, 'Details')
    form.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 0))
    expected = 1
    if (submit.textContent !== (can_post ? 'Send to GitHub' : 'Open on GitHub')) throw Error('Wrong review action')
    if (paths.join() !== '/api/feedback/draft' || submit.disabled) throw Error('No review')
    for (const field of [title, body]) {
      input(field, '')
      blocked()
      input(field, '  ')
      blocked()
      input(field, 'x')
      if (submit.disabled) throw Error('Review did not recover')
    }
    if (!form.innerText.includes(can_post ? '@visitor' : 'browser')) throw Error('No account notice')
    input(body, 'Edited\n🩸')
    if (can_post) {
      form.requestSubmit()
      await new Promise(resolve => setTimeout(resolve, 0))
      if (body.value !== 'Edited\n🩸' || submit.textContent !== 'Open on GitHub' || opened.length) throw Error('Failed post lost text or retried')
    }
    form.requestSubmit()
    if (new URL(opened[0]).searchParams.get('body') !== 'Edited\n🩸\n\n<!-- flesh-feedback:1 -->') throw Error('Wrong prefill')
    input(body, '🩸'.repeat(5000))
    if (form.querySelector('.fb-long').hidden) throw Error('No length warning')
    form.querySelector('.fb-copy').click()
    if (!copied.startsWith(body.value)) throw Error('Incomplete copy')
    view.destroy()
    view.el.remove()
  }
}

async function exercise() {
  let phaseCanvas
  let frames = 0, lastToken = '', pulses = 0
  const times = []
  window.__fleshOnStep = () => frames++
  const fill = CanvasRenderingContext2D.prototype.fillText
  CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
    if (text.startsWith('Long phase')) phaseCanvas = this.canvas
    if (text.startsWith('token')) lastToken = text
    if (this.canvas.className === 'step-time') times.push(text)
    if (text === 'Thinking' && this.canvas.width < 400) pulses++
    return fill.call(this, text, ...args)
  }
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  const frame = () => new Promise(requestAnimationFrame)
  await import('/ui-web/host.js')
  while (!window.__fleshRedraw) {
    if (document.querySelector('#error').textContent) throw Error(document.querySelector('#error').textContent)
    await frame()
  }
  const { exports: e, handle: h } = window.__fleshWasm
  const send = (name, data, expectChange = true) => {
    const bytes = new TextEncoder().encode(JSON.stringify(data))
    const p = e.blood_alloc(bytes.length, 16)
    new Uint8Array(e.memory.buffer, p, bytes.length).set(bytes)
    const changed = e[name](h, p, bytes.length)
    e.blood_free(p, bytes.length)
    if (!!changed !== expectChange) throw Error('Unexpected redraw result for ' + name)
    if (changed) window.__fleshRedraw()
  }
  const snap = await (await fetch('/snapshot')).json()
  const run = is_running => send('flesh_apply_snapshot', { ...snap, queue: [], is_running, is_thinking: is_running })
  const stream = text => send('flesh_apply_event', { type: 'stream_delta', d: { text, thinking: true } })
  const counts = {}
  const count = async name => {
    await wait(650) // let fonts, pills and any panel transition settle
    frames = pulses = 0
    if (name === 'chat') {
      if (!document.querySelector('#marks canvas')) throw Error('Missing running mark')
      send('flesh_set_clock', { now: 1800000020, offset_min: 0 }, false)
    }
    for (let i = 0; i < 24; i++) await frame()
    counts[name] = frames
    return pulses
  }
  run(false)
  await document.fonts.ready
  await wait(650)
  frames = 0
  e.flesh_dispatch_shortcut(h, 2) // the sidebar spring must start immediately and then settle
  window.__fleshRedraw()
  await frame()
  await frame()
  if (!frames) throw Error('Sidebar did not respond within two frames')
  await wait(350)
  if (frames < 3) throw Error('Sidebar stopped mid-transition')
  e.flesh_dispatch_shortcut(h, 2)
  window.__fleshRedraw()
  await count('idle')
  send('flesh_apply_threads', { threads: [{ id: 't1', title: 'Other', project_id: 'alpha', status: 'running', created_at: 1, last_activity_at: 1 }] })
  await count('anotherThread')
  run(true)
  await count('workspace')
  // Four agents whose steps change with every frame, for less than a second: their icons change once
  const agent = n => ({ id: 'ag-' + n, handle: 'a' + n, title: 'a', project_id: 'alpha', project_path: '/home/me/alpha', parent_id: '', workspace_thread_id: 'main/alpha', status: 'running', task: 'x', active_phase: 'Thinking' })
  send('flesh_apply_snapshot', { ...snap, queue: [], is_running: true, is_thinking: true, subagents: [1, 2, 3, 4].map(agent) })
  await wait(650)
  frames = 0
  for (let i = 0; i < 24; i++) {
    send('flesh_apply_event', { type: 'agent_step', d: { agent: 'ag-' + (1 + i % 4), step: ['command', 'read', 'edit'][i % 3] }, at: 5000 + i * 16 }, i === 0)
    window.__fleshCheckFx()
    await frame()
  }
  counts.fourAgents = frames
  await wait(1100)
  if (frames !== 2) throw Error('The last steps took ' + (frames - 1) + ' more frames')
  send('flesh_resume', { project_id: 'alpha', raw_chat: true })
  send('flesh_set_clock', { now: 1800000000, offset_min: 0 })
  const moving = await count('chat')
  // A long command: its time goes on in a small canvas, and the window rests
  const long = { type: 'stream_delta', d: { text: '', phase: 'Running command', thinking: false } }
  send('flesh_apply_event', { type: 'activity_patch', d: { activities: [{ id: 'c1', kind: 'command', title: 'Run `make`', detail: '$ make', status: 'running' }] } })
  send('flesh_apply_event', { type: 'live_step', run_id: 'r1', d: { id: 'c1', tool: '', about: 'Build the site', since: Math.floor(Date.now() / 1000) - 42 } })
  send('flesh_apply_event', long)
  const { daemonClock } = await import('/ui-web/step_time.js')
  daemonClock.set(Date.now(), true)
  await wait(650)
  frames = 0
  times.length = 0
  await wait(2300)
  counts.longCommand = frames
  if (times.length < 2 || times.length > 3 || !times.every(t => /^4[2-9] s$/.test(t))) throw Error('The time of a step shows ' + JSON.stringify(times))
  send('flesh_apply_event', { type: 'activity_patch', d: { activities: [] } })
  send('flesh_apply_event', { type: 'stream_delta', d: { text: '', phase: 'Long phase '.repeat(60), thinking: true } })
  await frame()
  await frame()
  const box = phaseCanvas?.getBoundingClientRect()
  if (!box || box.height > 25 || box.right >= innerWidth - 10) throw Error('Phase label escaped its row')
  run(true)
  await frame()
  await frame()
  frames = 0
  for (let i = 0; i < 5; i++) {
    for (let n = 0; n < 3; n++) stream('token' + i + n)
    await frame()
    await frame()
    if (lastToken !== 'token' + i + 2) throw Error('Stream late or stale at burst ' + i + ': ' + lastToken)
  }
  counts.streaming = frames
  // Keep the test clock running even while simulating a browser that throttles hidden tabs only partially.
  Object.defineProperty(document, 'hidden', { value: true, configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
  frames = 0
  stream('tokenHidden')
  await frame()
  await frame()
  counts.hidden = frames
  delete document.hidden
  document.dispatchEvent(new Event('visibilitychange'))
  await frame()
  await frame()
  if (lastToken !== 'tokenHidden') throw Error('No current text on return')
  // Usage bars ahead of their pace bleed into the fluid, which draws itself
  const windows = [[51, 42], [90, 40]].map(([used_pct, pace_pct], i) => ({ id: 'w' + i, provider: 'claude', label: 'Window ' + i, used_pct, pace_pct, reset_label: '4d', resets_at_unix: 0, window_minutes: 60, source: 'live' }))
  send('flesh_apply_snapshot', { ...snap, queue: [], usage: { ...snap.usage, windows } })
  const button = label => [...document.querySelectorAll('#access button')].find(b => label.test([b.ariaLabel, b.getAttribute('aria-description'), b.textContent].filter(Boolean).join(' ')))
  await wait(100)
  if (!button(/^Usage/)) throw Error('Missing Usage button')
  button(/^Usage/).click()
  await count('usage')
  if (!button(/^Close usage/)) throw Error('Usage did not open')
  e.flesh_set_motion(h, 0)
  window.__fleshRedraw()
  const still = await count('reducedMotion')
  await checkFeedback()
  return { counts, moving, still }
}

const root = new URL('../apps/web/', import.meta.url)
const wasm = readFileSync(process.argv[2] ?? new URL('surface.wasm', root))
const fixture = readFileSync(new URL('fixtures/corners.json', import.meta.url))
const page = readFileSync(new URL('index.html', root), 'utf8').split('<script type="module">')[0] + `
<script type="module">
${checkFeedback.toString()}
const done = data => fetch('/done', { method: 'POST', body: JSON.stringify(data) });
(${exercise.toString()})().then(done, e => done({ error: String(e) }))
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
const profile = mkdtempSync(tmpdir() + '/flesh-redraw-'), end = guard(profile)
const ff = spawn('firefox', ['--headless', '--no-remote', '--profile', profile, 'http://127.0.0.1:' + server.address().port], { stdio: 'ignore', env: { ...process.env, FLESH_TEST_DIR: profile } })
const closed = once(ff, 'close')
const timeout = setTimeout(() => result.reject(Error('Timed out waiting for Firefox')), 30000)
try {
  const report = JSON.parse(await Promise.race([result.promise, closed.then(() => { throw Error('Firefox exited early') })]))
  console.log(report)
  assert.ifError(report.error)
  assert.deepEqual(report.counts, { idle: 0, anotherThread: 0, workspace: 0, fourAgents: 1, chat: 0, longCommand: 0, streaming: 5, hidden: 0, usage: 0, reducedMotion: 0 })
  assert.ok(report.moving > 1, 'Visible phase label did not animate')
  assert.equal(report.still, 0)
} finally {
  clearTimeout(timeout)
  await end()
  server.close()
}
