#!/usr/bin/env node
// The toast that offers undo after the workspace was replaced, on the real page with made-up data and without a daemon:
//   node scripts/test-undo-toast.mjs [brave|chromium] [surface.wasm]
// FLESH_SHOT=folder keeps a picture of every size and theme.
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { guard } from './guard.mjs'
import { MESH } from './page.mjs'

const browser = process.argv[2] || 'brave', root = new URL('../apps/web/', import.meta.url), wasm = readFileSync(process.argv[3] ?? new URL('surface.wasm', root))
const fixture = JSON.parse(readFileSync(new URL('fixtures/corners.json', import.meta.url), 'utf8'))
const sleep = ms => new Promise(r => setTimeout(r, ms)), bad = []
let checks = 0
const say = (ok, what) => { checks++; if (!ok) bad.push(what) }

// What the daemon would hold
const alpha = fixture.projects.find(p => p.id === 'alpha'), projects = [alpha, { ...alpha, id: 'beta', name: 'beta', path: '/home/me/beta' }]
const undos = {}, asked = []
let open = 'alpha', scale = 100, theme = 'dark', refuse = false, polls = 0
const change = (what, undone = false) => { undos[open] = { undo_what: what, undo_done: undone, undo_rev: (undos[open]?.undo_rev ?? 0) + 1 } }
const snapshot = () => {
  const p = projects.find(p => p.id === open)
  return JSON.stringify({ ...fixture, projects, project_id: p.id, project_name: p.name, project_path: p.path, is_running: false, is_thinking: false, queue: [], schedules: [], settings: { ...fixture.settings, ui_scale_pct: scale, theme_mode: theme }, ...undos[open] })
}
const types = { html: 'text/html; charset=utf-8', js: 'text/javascript', css: 'text/css', woff2: 'font/woff2', svg: 'image/svg+xml', wasm: 'application/wasm' }
const server = createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://x')
  let body = ''
  req.on('data', d => { body += d }).on('end', () => {
    const json = (text, code = 200) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(text)
    if (pathname === '/api/mesh/status') return json(JSON.stringify(MESH))
    if (pathname === '/api/workspace') { polls++; return json(snapshot()) }
    if (pathname === '/api/projects/open') { open = projects.find(p => p.path === JSON.parse(body).path).id; return json(snapshot()) }
    if (pathname === '/api/ui/templates') {
      asked.push(JSON.parse(body).action)
      if (refuse) return json('{"message":"Nothing to undo"}', 400)
      change(undos[open].undo_what, !undos[open].undo_done)
      return json(snapshot())
    }
    if (pathname === '/empty') return json('{}')
    if (pathname.startsWith('/api/')) return json('{}', 404)
    let file = pathname === '/surface.wasm' ? wasm : null
    const name = pathname === '/' ? 'index.html' : pathname.slice(1)
    try { if (!file && /^(index\.html|(ui-web|fonts|logos|icons)\/[\w./-]+)$/.test(name)) file = readFileSync(new URL(name, root)) } catch {}
    res.writeHead(file ? 200 : 404, { 'Content-Type': types[(pathname === '/' ? 'html' : pathname.split('.').pop())] ?? 'text/plain', 'Cache-Control': 'no-store' }).end(file)
  })
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${server.address().port}/`, home = mkdtempSync(join(tmpdir(), 'flesh-undo-toast-')), end = guard(home), port = 20000 + Math.floor(Math.random() * 20000)
spawn(browser, ['--headless=new', '--no-first-run', `--user-data-dir=${home}`, `--remote-debugging-port=${port}`, 'about:blank'], { stdio: 'ignore', env: { ...process.env, FLESH_RUN_TOKEN: '', HOME: home } })

try {
  let ws
  for (let i = 0; i < 200 && !ws; i++) {
    try {
      const { webSocketDebuggerUrl } = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page')
      ws = await new Promise((ok, no) => { const w = new WebSocket(webSocketDebuggerUrl); w.onopen = () => ok(w); w.onerror = no })
    } catch { await sleep(100) }
  }
  if (!ws) throw Error(`${browser} did not start`)
  let seq = 0
  const waiting = new Map()
  ws.onmessage = ({ data }) => { const m = JSON.parse(data), w = waiting.get(m.id); waiting.delete(m.id); if (w) m.error ? w[1](Error(m.error.message)) : w[0](m.result) }
  const call = (method, params = {}) => new Promise((ok, no) => { waiting.set(++seq, [ok, no]); ws.send(JSON.stringify({ id: seq, method, params })) })
  const js = async code => {
    const r = await call('Runtime.evaluate', { expression: `(async()=>JSON.stringify((await (${code})) ?? null))()`, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description)
    return JSON.parse(r.result.value)
  }
  /** Lets the page ask again, more than once, and gives it time to answer. */
  const poll = async () => { for (let i = 0; i < 3; i++) { const was = polls; await js(`dispatchEvent(new Event('online')), 1`); await until(() => polls > was); await sleep(150) } }
  const until = async (test, ms = 6000) => { for (const stop = Date.now() + ms; Date.now() < stop;) { if (await test()) return true; await sleep(40) } return false }
  /** The open toasts: what they say, and where they and their parts are. */
  const toasts = () => js(`[...document.querySelectorAll('.flesh-toast:not(.leaving)')].map(c => {
    const at = q => { const r = (q ? c.querySelector(q) : c)?.getBoundingClientRect(); return r && [r.x, r.y, r.width, r.height] }
    return { text: ['title', 'text', 'action'].map(k => c.querySelector('.flesh-toast-' + k)?.textContent ?? '').join('|'), box: at(''), action: at('.flesh-toast-action'), close: at('.flesh-toast-close') }
  })`)
  const texts = async () => (await toasts()).map(t => t.text)
  const says = async (...want) => { await poll(); return until(async () => String(await texts()) === String(want), 2000) }
  const click = async ([x, y, w, h], move = false) => {
    const at = { x: x + w / 2, y: y + h / 2, button: 'left', clickCount: 1 }
    await call('Input.dispatchMouseEvent', { ...at, type: 'mouseMoved', button: 'none' })
    if (!move) for (const type of ['mousePressed', 'mouseReleased']) await call('Input.dispatchMouseEvent', { ...at, type })
  }
  const away = () => call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 3, y: 500 })
  const load = async (width, height, phone = false) => {
    await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone })
    await call('Emulation.setTouchEmulationEnabled', { enabled: phone })
    if (!await js(`location.origin === ${JSON.stringify(url.slice(0, -1))}`)) { await call('Page.navigate', { url: url + 'empty' }); await until(() => js(`location.pathname === '/empty'`).catch(() => false)) }
    // The size and theme of this device, as the user's choice would leave them
    await js(`localStorage.setItem('flesh.device.v1', '${JSON.stringify({ ui_scale_pct: scale, theme_mode: theme })}')`)
    const was = polls
    await call('Page.navigate', { url: 'about:blank' })
    await call('Page.navigate', { url })
    if (!await until(() => js(`!!window.__fleshRedraw && !!document.querySelector('.flesh-md-area')?.getBoundingClientRect().width`).catch(() => false), 15000)) throw Error(`The page did not start: ${await js(`document.querySelector('#error').textContent + document.body.innerText.slice(0, 400)`)}`)
    // The first answer only tells the page how things are
    await until(() => polls > was)
    await sleep(500)
    say(await js(`getComputedStyle(document.documentElement).getPropertyValue('--ui-scale').trim() == ${scale / 100} && document.documentElement.dataset.theme === '${theme}'`), `the page does not have ${scale} % and ${theme}`)
  }
  /** Everything the page draws that has a name, with its place */
  const layout = () => js(`[...document.querySelectorAll('#access > *, #access-overlay > *, .flesh-md-area')].map(e => { const r = e.getBoundingClientRect(); return [e.getAttribute('aria-label') || e.getAttribute('aria-description') || e.textContent, ...[r.x, r.y, r.width, r.height].map(Math.round)].join(' ') })`)
  const control = name => js(`(() => { const r = [...document.querySelectorAll('#access *, #access-overlay *')].find(e => ${name}.test(e.getAttribute('aria-label') || e.getAttribute('aria-description') || e.textContent))?.getBoundingClientRect(); return r && [r.x, r.y, r.width, r.height] })()`)
  const RESET = 'This workspace was reset||Undo', BACK = 'The earlier workspace is back||Redo', USED = 'This workspace now uses the template Minimal|Your other tabs were left alone|Undo'

  // Once per change
  change('template Older')
  await load(1300, 850)
  const before = await layout()
  say(before.length > 5, `the test sees no layout: ${before.length}`)
  await poll()
  say(await says(), `a page that opens says "${await texts()}"`)
  change('reset')
  say(await says(RESET), `after a reset: "${await texts()}"`)
  say(String(await layout()) === String(before), 'something in the page moved for the toast')
  change('reset')
  await poll()
  say(await says(RESET), `two resets: "${await texts()}"`)
  // Undo, also with a double click, and redo in the same place
  const press = async () => { const [t] = await toasts(); await click(t.action) }
  await press(); await press()
  say(await says(BACK), `undone: "${await texts()}"`)
  await sleep(300)
  say(String(asked) === 'undo', `a double click asked for ${asked}`)
  await press()
  say(await says(RESET) && asked.length === 2, `redone: "${await texts()}", ${asked}`)
  // A refusal leaves the offer, and it can be pressed again
  refuse = true
  await press()
  say(await until(async () => (await texts()).length === 2), `refused: "${await texts()}"`)
  refuse = false
  await js(`[...document.querySelectorAll('.flesh-toast-close')].at(-1).click()`)
  await press()
  say(await says(BACK), `undone after a refusal: "${await texts()}"`)
  change('template Minimal')
  say(await says(USED), `a template over it: "${await texts()}"`)
  // Closed means closed
  await click((await toasts())[0].close)
  say(await says(), 'the × does not close it')
  await poll()
  say(await says(), `a poll brought back "${await texts()}"`)
  // Undo stays in the bar for editing, and works there
  const bar = () => control(/^(Undo|Redo) template Minimal$/), pen = await control(/^Edit workspace/i)
  if (pen) await click(pen)
  say(pen && await until(bar), `no undo in the bar for editing: ${await layout()}`)
  await sleep(300)
  const at = await bar()
  if (at) { await click(at); say(await says(BACK), `undone from the bar: "${await texts()}"`) }
  // Another project takes it along, and coming back does not show it again
  change('reset'); await says(RESET)
  open = 'beta'; undos.beta = { undo_what: 'reset', undo_done: false, undo_rev: 7 }
  say(await says(), `another project keeps "${await texts()}"`)
  open = 'alpha'
  await poll()
  say(await says(), `back in the first project: "${await texts()}"`)
  await load(1300, 850); await poll()
  say(await says(), `after a reload: "${await texts()}"`)

  // The pointer holds it, and then it leaves by itself
  change('reset'); await says(RESET)
  await click((await toasts())[0].box, true)
  await sleep(12600)
  say(await says(RESET), 'it left while the pointer was on it')
  const from = Date.now()
  await away()
  say(await until(async () => !(await texts()).length, 14000) && Date.now() - from > 11500, `it left after ${Date.now() - from} ms`)

  // Every size and theme: inside the window, off the message field, and big enough for a finger
  for (const [name, w, h, phone] of [['desktop', 1300, 850], ['phone', 390, 844, true], ['small', 320, 568, true], ['keyboard', 390, 480, true]]) for (scale of [100, 150]) for (theme of ['dark', 'light']) {
    const where = `${name} ${scale} % ${theme}`
    await load(w, h, phone)
    const before = String(await layout())
    change('template Minimal')
    if (!await says(USED)) { say(false, `${where}: "${await texts()}"`); continue }
    await sleep(250)
    say(String(await layout()) === before, `${where}: something in the page moved for the toast`)
    const [t] = await toasts(), [x, y, tw, th] = t.box
    const field = await js(`(() => { const r = document.querySelector('.flesh-md-area').getBoundingClientRect(); return [r.x, r.y, r.width, r.height] })()`)
    say(x >= 0 && y >= 0 && x + tw <= w && y + th <= h, `${where}: the toast at ${t.box} leaves the window`)
    say(y + th < field[1] - 8, `${where}: the toast ends at ${y + th}, the message field begins at ${field[1]}`)
    for (const [k, b] of [['Undo', t.action], ['×', t.close]]) say(b[0] >= x && b[0] + b[2] <= x + tw && b[1] >= y && b[1] + b[3] <= y + th && (!phone || b[3] >= 36), `${where}: ${k} at ${b} in ${t.box}`)
    if (process.env.FLESH_SHOT) writeFileSync(join(process.env.FLESH_SHOT, `${name}-${scale}-${theme}.png`), Buffer.from((await call('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
    if (name === 'desktop' || (name === 'phone' && scale === 100)) {
      change('reset')
      say(await says(RESET) && (await toasts())[0].box[3] < 60 * scale / 100, `${where}: the button of a short text is not beside it, in ${(await toasts())[0]?.box}`)
    }
  }
} catch (e) { bad.push(e.stack) } finally {
  await end()
  server.close()
}
for (const b of bad) console.log('✖', b)
if (!bad.length) console.log(`ok: ${checks} checks, undo is offered once for each change and covers nothing`)
process.exit(bad.length ? 1 : 0)
