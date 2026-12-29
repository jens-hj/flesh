#!/usr/bin/env node
// What the live row really looks like after its words changed, in a real browser with made-up data and without a daemon:
//   node scripts/test-live-row.mjs [webkit|firefox|brave|chromium] [surface.wasm]
// `webkit` is WebKitGTK, as in the Linux app, on a hidden display. FLESH_SHOT=folder keeps the pictures.
import { spawn } from 'node:child_process'
import { globSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { guard } from './guard.mjs'

const browser = process.argv[2] || 'webkit', webkit = browser === 'webkit', gecko = browser === 'firefox'
const root = new URL('../apps/web/', import.meta.url), wasm = readFileSync(process.argv[3] ?? new URL('surface.wasm', root))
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
  // The words are painted every frame as always, but do not get lighter and darker, so two pictures can be compared
  const light = Array.from({ length: 20 }, (_, i) => e.flesh_phase_rgb(h, i / 20)).sort((a, b) => (b >> 8 & 255) - (a >> 8 & 255))[0]
  window.__fleshWasm = { ...window.__fleshWasm, exports: { ...e, flesh_phase_rgb: () => light } }
  await document.fonts.ready
  let n = 0
  /** The next step of the agent: a command, or a thought without one. */
  window.step = (pct, about) => {
    if (n === 0) {
      send('flesh_apply_snapshot', { ...fixture, queue: [], schedules: [], is_running: true, turn_id: 5, is_thinking: true, active_phase: 'Thinking', live_activities: [] })
      send('flesh_resume', { project_id: 'alpha', raw_chat: true })
    }
    window.__fleshSetUiScale(pct)
    const id = about ? `r1/${++n}` : '', event = (type, d) => send('flesh_apply_event', { type, thread_id: 'main/alpha', run_id: 'r1', d })
    n ||= 1
    event('live_step', { id, tool: '', about, since: 0 })
    event('stream_delta', { text: '', thinking: !id, phase: id ? 'Running command' : 'Thinking' })
    event('activity_patch', { activities: id ? [{ id, kind: 'command', title: 'Bash', detail: '$ x', status: 'running' }] : [] })
  }
  /** Where the words are, in pixels of the picture */
  window.row = () => {
    const [r] = [...document.querySelectorAll('#marks > canvas:not([class])')].map(c => c.getBoundingClientRect()).sort((a, b) => b.width - a.width)
    return [r.x, r.y, r.width, r.height].map(v => Math.round(v * devicePixelRatio))
  }
  /** Which pixels are clearly lighter than the card behind the words */
  window.lit = async (png, [x, y, w, h]) => {
    const img = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob())
    const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
    c.canvas.width = w; c.canvas.height = h
    c.drawImage(img, -x, -y)
    const d = c.getImageData(0, 0, w, h).data
    return Array.from({ length: w * h }, (_, i) => (d[i * 4 + 1] > 75 ? 1 : 0)).join('')
  }
  window.ready = true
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
const url = `http://127.0.0.1:${server.address().port}/`, home = mkdtempSync(join(tmpdir(), 'flesh-live-row-')), end = guard(home)
const run = (cmd, args, env) => spawn(cmd, args, { stdio: process.env.FLESH_BROWSER_LOG ? 'inherit' : 'ignore', env: { ...process.env, FLESH_RUN_TOKEN: '', HOME: home, FLESH_TEST_DIR: home, ...env } })
const port = 20000 + Math.floor(Math.random() * 20000), W = 1500, H = 900

/** `js` runs an expression in the page, `shot` is a picture of the page as base64. */
async function openWebKit() {
  const nix = pattern => globSync(`/nix/store/${pattern}`).at(-1)
  const kit = process.env.FLESH_WEBKITGTK || nix('*-webkitgtk-*+abi=6.0/libexec/webkitgtk-6.0/MiniBrowser')?.replace(/\/libexec\/.*/, '')
  if (!kit) throw Error('No WebKitGTK found. Set FLESH_WEBKITGTK to its folder')
  const display = `:${90 + process.pid % 900}`
  run(nix('*-xorg-server-*/bin/Xvfb') ?? nix('*-xvfb-*/bin/Xvfb') ?? 'Xvfb', [display, '-screen', '0', '1700x1100x24', '-nolisten', 'tcp'])
  await sleep(800)
  run(`${kit}/bin/WebKitWebDriver`, [`--port=${port}`], { XDG_RUNTIME_DIR: home, XDG_DATA_HOME: undefined, XDG_CONFIG_HOME: undefined, XDG_CACHE_HOME: undefined, DISPLAY: display, WAYLAND_DISPLAY: undefined, GDK_BACKEND: 'x11', DBUS_SESSION_BUS_ADDRESS: `unix:path=${home}/none`, LIBGL_ALWAYS_SOFTWARE: '1', WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS: '1' })
  let session = ''
  const wd = async (to, data) => {
    const r = await fetch(`http://127.0.0.1:${port}${session}${to}`, { method: data ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' }, body: data && JSON.stringify(data) }), { value } = await r.json()
    if (!r.ok) throw Error(`${value.error} ${value.message}`)
    return value
  }
  for (let i = 0; i < 100; i++) { try { await wd('/status'); break } catch { await sleep(100) } }
  session = `/session/${(await wd('/session', { capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': { binary: `${kit}/libexec/webkitgtk-6.0/MiniBrowser`, args: ['--automation'] } } } })).sessionId}`
  await wd('/window/rect', { width: W, height: H })
  await wd('/url', { url })
  return {
    js: async code => {
      const r = await wd('/execute/async', { script: `const done=arguments[0];(async()=>(${code}))().then(v=>done({v}),e=>done({e:String(e)}))`, args: [] })
      if (r.e) throw Error(r.e)
      return r.v
    },
    shot: () => wd('/screenshot'),
  }
}
async function openOther() {
  run(browser, gecko ? ['--headless', '--no-remote', '--profile', home, '--remote-debugging-port', port, 'about:blank']
    : ['--headless=new', '--no-first-run', `--user-data-dir=${home}`, `--window-size=${W},${H}`, `--remote-debugging-port=${port}`, 'about:blank'])
  const connect = to => new Promise((ok, no) => { const w = new WebSocket(to); w.onopen = () => ok(w); w.onerror = no })
  let ws
  for (let i = 0; i < 200 && !ws; i++) {
    try { ws = await connect(gecko ? `ws://127.0.0.1:${port}/session` : (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page').webSocketDebuggerUrl) } catch { await sleep(100) }
  }
  if (!ws) throw Error(`${browser} did not start`)
  let seq = 0
  const waiting = new Map()
  ws.onmessage = ({ data }) => { const m = JSON.parse(data), w = waiting.get(m.id); waiting.delete(m.id); if (w) m.error ? w[1](Error(m.message ?? m.error.message)) : w[0](m.result) }
  const call = (method, params) => new Promise((ok, no) => { waiting.set(++seq, [ok, no]); ws.send(JSON.stringify({ id: seq, method, params })) })
  const wrap = code => `(async()=>JSON.stringify((await (${code})) ?? null))()`
  if (!gecko) {
    await call('Page.navigate', { url })
    return {
      js: async code => { const r = await call('Runtime.evaluate', { expression: wrap(code), awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description); return JSON.parse(r.result.value) },
      shot: async () => (await call('Page.captureScreenshot', { format: 'png' })).data,
    }
  }
  await call('session.new', { capabilities: {} })
  const { context } = (await call('browsingContext.getTree', {})).contexts[0]
  await call('browsingContext.setViewport', { context, viewport: { width: W, height: H } })
  await call('browsingContext.navigate', { context, url, wait: 'complete' })
  return {
    js: async code => { const r = await call('script.evaluate', { expression: wrap(code), target: { context }, awaitPromise: true }); if (r.exceptionDetails) throw Error(r.exceptionDetails.text); return JSON.parse(r.result.value) },
    shot: async () => (await call('browsingContext.captureScreenshot', { context })).data,
  }
}

const LONG = 'Build the made-up demo site for the picture, and look at all of it once more', bad = []
try {
  const { js, shot } = await (webkit ? openWebKit() : openOther())
  for (let i = 0; !(await js('!!window.ready').catch(() => false)); i++) {
    const failed = await js('window.failed ?? ""').catch(() => '')
    if (failed || i > 300) throw Error(failed || 'The page did not start')
    await sleep(50)
  }
  const see = async (pct, about, name) => {
    await js(`step(${pct}, ${JSON.stringify(about)}), 1`)
    await sleep(400)
    const at = await js('row()'), png = await shot()
    if (process.env.FLESH_SHOT) writeFileSync(join(process.env.FLESH_SHOT, `${browser}-${pct}-${name}.png`), Buffer.from(png, 'base64'))
    return { at, lit: await js(`lit(${JSON.stringify(png)}, ${JSON.stringify(at)})`) }
  }
  const cases = [100, 150].flatMap(pct => [['thinking', ''], ['short', 'Copy']].map(([name, words]) => ({ pct, name, words })))
  // All short lines come before the first long one, which could leave something behind for good
  for (const c of cases) c.before = await see(c.pct, c.words, `${c.name}-1`)
  for (const { pct, name, words, before } of cases) {
    const long = await see(pct, LONG, `${name}-2`), after = await see(pct, words, `${name}-3`)
    const inked = [...before.lit].filter(b => b === '1').length, off = [...after.lit].filter((b, i) => b !== before.lit[i]).length
    // WebKitGTK draws a canvas of about 17000 pixels and more with the graphics card. At 100 % no line gets that big here
    if (inked < 60 || long.at[2] < before.at[2] * 2 || (pct === 150 && long.at[2] * long.at[3] < 17500)) bad.push(`${pct} %, ${name}: the test does not see the words (${inked} pixels, ${long.at})`)
    if (String(before.at) !== String(after.at) || off > inked / 20) bad.push(`${pct} %, ${name}: ${off} pixels differ from the same words before (${inked} pixels) after a long line`)
  }
} catch (e) { bad.push(e.stack) } finally {
  await end()
  server.close()
}
for (const b of bad) console.log('✖', b)
if (!bad.length) console.log(`ok: in ${browser} nothing of a long line stays behind the words that follow it`)
process.exit(bad.length ? 1 : 0)
