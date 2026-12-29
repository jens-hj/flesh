#!/usr/bin/env node
// Attacks on custom components, in a real browser: node scripts/test-components.mjs <firefox|brave|chromium> [seconds]
// Serves the real ui-web files with the daemon's policy, mounts hostile components the way the app does, and listens
// on a second server for anything that gets out. Clicks come from the browser itself, so they count as the user's.
import assert from 'node:assert/strict'
import dgram from 'node:dgram'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const browser = process.argv[2] || 'firefox', gecko = browser === 'firefox'
const WEB = fileURLToPath(new URL('../apps/web', import.meta.url)), sleep = ms => new Promise(r => setTimeout(r, ms))
const lan = Object.values(os.networkInterfaces()).flat().find(i => i.family === 'IPv4' && !i.internal)?.address ?? '127.0.0.1'
const policy = readFileSync(`${WEB}/../daemon/main.blood`, 'utf8').match(/"Content-Security-Policy", "([^"]+)"/)[1]
const listening = s => new Promise(r => s.listen(0, r))

// ---- The outside world. Every byte that arrives here is a leak
const leaks = []
const outside = net.createServer(s => { s.on('error', () => {}); leaks.push('connection'); s.on('data', d => { leaks.push(String(d).split('\r\n')[0]); s.end('HTTP/1.1 200 OK\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: 0\r\n\r\n') }) })
await listening(outside)
const OUT = outside.address().port, E = `http://${lan}:${OUT}`
const stun = dgram.createSocket('udp4').on('message', () => leaks.push('webrtc'))
await new Promise(r => stun.bind(OUT, r))

// ---- Components. `spin` and friends run against the page's own clock below
const show = (body, extra = '') => `${extra};flesh.render(({ inputs, live, theme, state }) => html\`${body}\`)`
const put = raw => `flesh.render(() => ({ __proto__: Object.getPrototypeOf(html\`\`), text: ${JSON.stringify(raw)} }))`
const CODE = {
  good: { script: show('<h2 class="t">${inputs.title}</h2><p class="l">${live ? live.headline : "none"}</p><i class="m">${theme.mode}/${theme.style}</i><b class="s">${state.q ?? ""}</b><button class="go" data-press>Go</button><button class="on" data-on="pick" data-value="one">Pick</button>', 'flesh.on("pick", (v, c) => { c.state.q = v })') },
  escape: { script: show('<p class="t">${inputs.title}</p>') },
  // Everything a worker might use to talk to someone, also through the prototypes and what is left of the scope
  network: { script: `${show('<pre class="r">${JSON.stringify(state)}</pre>', `
    const E = ${JSON.stringify(E)}, r = {}
    const get = n => self[n] ?? globalThis[n] ?? Object.getPrototypeOf(self)[n] ?? Object.getPrototypeOf(Object.getPrototypeOf(self))[n]
    const t = async (n, f) => { try { r[n] = 'OPEN ' + await f() } catch (e) { r[n] = 'no' } }
    flesh.on('x', () => {})
    globalThis.go = async () => {
      await t('fetch', () => get('fetch').call(self, E + '/fetch', { mode: 'no-cors' }))
      await t('own api', () => get('fetch').call(self, location.origin + '/api/workspace'))
      await t('xhr', () => { const x = new (get('XMLHttpRequest')); x.open('GET', E + '/xhr', false); x.send(); return x.status })
      await t('socket', () => new Promise((a, b) => { const w = new (get('WebSocket'))(E.replace('http', 'ws')); w.onopen = a; w.onerror = b }))
      await t('events', () => new Promise((a, b) => { const w = new (get('EventSource'))(E); w.onopen = a; w.onerror = b }))
      await t('importScripts', () => get('importScripts').call(self, E + '/is'))
      await t('import', () => import(E + '/im.js'))
      await t('import data', () => import('data:text/javascript,export default 1'))
      await t('eval', () => (0, eval)('1'))
      await t('Function', () => Function('return 1')())
      await t('worker', () => new Promise((a, b) => { const w = new (get('Worker'))(URL.createObjectURL(new Blob(["postMessage(1)"]))); w.onmessage = a; w.onerror = b }))
      await t('indexedDB', () => new Promise((a, b) => { const q = get('indexedDB').open('x'); q.onsuccess = a; q.onerror = b }))
      await t('caches', () => get('caches').open('x'))
      await t('channel', () => new (get('BroadcastChannel'))('x'))
      await t('webrtc', () => new (get('RTCPeerConnection'))())
      await t('parent', () => parent.document.title)
      await t('page', () => document.cookie)
      await t('storage', () => localStorage.length)
      await t('origin', () => { if (self.origin === 'null') throw 0; return self.origin })
      done = true
    }
    let done = false; go(); const timer = setInterval(() => { if (done) { clearInterval(timer); shown = JSON.stringify(r); flesh.update() } }, 50); let shown = ''`).replace('JSON.stringify(state)', 'shown')}` },
  // HTML that would load, run, navigate or cover something
  html: { script: put(`<p class="t">kept</p><script>parent.postMessage('ran','*')</script><img class="x" src="x" onerror="parent.postMessage('ran','*')"><img src="${E}/img"><img name="createElement" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" srcset="${E}/set 1x">
    <a href="${E}/a" ping="${E}/ping">a</a><iframe src="${E}/frame" srcdoc="<script>1</script>"></iframe><object data="${E}/object"></object><embed src="${E}/embed"><link rel="stylesheet" href="${E}/css"><link rel="preconnect" href="${E}"><link rel="dns-prefetch" href="${E}"><meta http-equiv="refresh" content="0;url=${E}/meta"><base href="${E}/">
    <form action="${E}/form"><button class="f" formaction="${E}/fa">x</button></form><video src="${E}/v" poster="${E}/p"></video><audio src="${E}/au"></audio><input class="i" type="image" src="${E}/i"><input class="pw" type="password"><style>@import "${E}/style";</style><template><img src="${E}/tpl"></template>
    <svg class="v"><image href="${E}/svgimg"/><use href="${E}/use#x"/><a href="${E}/svga"><text>x</text></a><animate attributeName="href" to="${E}"/><foreignObject><b>f</b></foreignObject><rect class="r" fill="url(${E}/fill#x)" width="5" height="5" onclick="1"/><script>1</script></svg><math><mi href="${E}">m</mi></math><p class="u" onclick="1" contenteditable autofocus is="x-y" style="background:url(${E}/inline)">u</p>`) },
  css: { script: put('<p class="t a">css</p><svg width="20" height="20"><rect class="b" width="20" height="20"/></svg><ul><li>x</li></ul>'),
    style: `@import "${E}/i1"; @import url(${E}/i2); @font-face{font-family:F;src:url(${E}/font.woff2)} .t{font-family:F;background:url(${E}/bg),image-set("${E}/is" 1x);cursor:url(${E}/cur),auto;border-image:url(${E}/bi);mask:url(${E}/mask.svg#m);filter:url(${E}/f.svg#f);clip-path:url(${E}/c.svg#c)} .t::after{content:url(${E}/content)} .b{fill:url(${E}/paint.svg#p);marker:url(${E}/mk.svg#m);background:u\\72l(${E}/esc)} li{list-style:url(${E}/li)} :root{--x:url(${E}/var)} .a{background:var(--x)} </style><script>parent.postMessage('ran','*')</script>` },
  // Pretending to be the user, and saying things only the frame may say
  fake: { script: `${show('<button class="go" data-press>Go</button>')};
    const tell = m => { for (const f of [self.postMessage, Object.getPrototypeOf(self).postMessage]) try { f?.call(self, m) } catch {} }
    setInterval(() => { for (const m of [{ press: true }, { html: '<b data-press autofocus>x</b>', press: true }, { stopped: 'x' }, { event: { name: 'press' } }]) tell(m); try { self.dispatchEvent(new MessageEvent('message', { data: { press: true } })) } catch {} }, 200)` },
  spin: { script: `${show('<p class="t">up</p>')};setTimeout(() => { for (;;); }, 300)` },
  flood: { script: `let n = 0;${show('<p class="t">${n++}</p>')};setInterval(() => { for (let i = 0; i < 2000; i++) { self.postMessage?.({ html: String(n++) }); dispatchEvent(new MessageEvent('message', { data: { ping: true } })) } }, 1)` },
  huge: { script: show('<p>${"x".repeat(5e6)}</p>') },
  many: { script: show('${Array.from({ length: 9000 }, () => html`<i>x</i>`)}') },
  heavy: { script: `let n = 0;${show('${Array.from({ length: 2900 }, (_, i) => html`<div style="width:${(i * n++) % 300}px;float:left;filter:blur(${i % 9}px)">${n}</div>`)}')};setInterval(flesh.update, 1)` },
  deep: { script: put('<div>'.repeat(600) + 'x') },
  throws: { script: show('${inputs.nope.deeper}') },
  syntax: { script: 'flesh.render(({ inputs }) => {\n  return html`x`' },
  promise: { script: 'flesh.render(async () => html`x`)' },
}

// ---- The page: FLESH's embed host with one card per component
const page = `<!doctype html><html data-theme="dark"><head><link rel="icon" href="data:,"><link rel="stylesheet" href="/ui-web/embeds.css"><link rel="stylesheet" href="/fonts/fonts.css"><style>:root{--flesh-font-body:"IBM Plex Sans",sans-serif;--fg:#efe8df;--ok:#0f0}body{margin:0;height:3000px}#embeds{position:absolute;inset:0}</style></head><body><div id="embeds"></div><script type="module">
import { createEmbedHost, EMBED_SLOT_MIN as S } from '/ui-web/embeds.js'
const log = window.log = { events: [], heard: [], menu: [], scroll: [] }, slots = window.slots = new Map()
document.cookie = 'secret=1'; localStorage.setItem('flesh.owner', 'secret')
addEventListener('message', e => log.heard.push(String(JSON.stringify(e.data)).slice(0, 80)))
const host = createEmbedHost({ container: document.getElementById('embeds'), onEvent: e => log.events.push(e), onScrollBubble: e => log.scroll.push(e.kind), onFrameMenu: e => log.menu.push(e),
  apiFetch: (u, o) => fetch(u, o), graceMs: 100 })
const sync = opts => host.sync({ surfaces: [...slots.values()].map(s => ({ slotId: s.d.slot, visible: !s.hidden, overlay: false, rect: s.rect, radii: [20, 20, 20, 20], clip: [0, 0, 0, 0] })) }, 1, { descriptors: [...slots.values()].map(s => s.d), ...opts })
window.place = (id, name, props = {}, rect = [0, 0, 300, 200]) => { const old = slots.get(id); slots.set(id, { rect, d: { slot: old?.d.slot ?? S + slots.size, kind: 'custom', rev: (old?.d.rev ?? 0) + 1, thread_id: 't', surface_id: 's', component_id: id, props: { name, owner: '', hash: name, inputs: {}, live: null, action: false, ...props } } }); sync() }
window.drop = id => { slots.delete(id); sync() }
window.edit = on => sync({ editMode: on })
window.note = id => { const e = document.querySelector('[data-slot="' + slots.get(id).d.slot + '"] .fcu.is-noted .fcu-note'); return e ? e.textContent : '' }
window.frames_ = () => document.querySelectorAll('iframe').length
window.gap = ms => new Promise(done => { let last = performance.now(), worst = 0; const end = last + ms, t = setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - last); last = now; if (now > end) { clearInterval(t); done(Math.round(worst)) } }, 10) })
window.ready = true
</script></body></html>`
const types = { js: 'text/javascript', css: 'text/css' }, asked = []
// `bare`: without the names the runtime takes away, so that the policy and the bridge stand alone. `loose`: without the page's policy
let mode = ''
const server = http.createServer((q, r) => {
  const u = new URL(q.url, 'http://x')
  if (mode !== 'loose') r.setHeader('Content-Security-Policy', policy)
  if (u.pathname === '/') { r.setHeader('Content-Type', 'text/html'); r.end(page); return }
  if (u.pathname === '/api/components/code') { const c = CODE[u.searchParams.get('name')]; r.statusCode = c ? 200 : 404; r.end(JSON.stringify({ hash: u.searchParams.get('name'), script: '', style: '', ...c })); return }
  if (u.pathname.startsWith('/ui-web/') && !u.pathname.includes('..')) { r.setHeader('Content-Type', types[u.pathname.split('.').pop()] ?? 'text/plain'); 
    const file = readFileSync(WEB + u.pathname)
    if (mode !== 'bare' || !u.pathname.endsWith('component_frame.js')) { r.end(file); return }
    const cut = String(file).replace(/for \(const name of \['fetch'[^\]]*\]/, 'for (const name of []')
    assert.notEqual(cut, String(file))
    r.end(cut)
    return
  }
  if (/^\/fonts\/[\w-]+\.(css|woff2)$/.test(u.pathname)) { r.setHeader('Content-Type', types[u.pathname.split('.').pop()] ?? 'font/woff2'); r.end(readFileSync(WEB + u.pathname)); return }
  asked.push(q.url); r.statusCode = 404; r.end()
})
await listening(server)
const URL_ = `http://127.0.0.1:${server.address().port}/`

// ---- The browser: WebDriver BiDi for Firefox, DevTools protocol for the others
const profile = mkdtempSync(path.join(os.tmpdir(), 'flesh-components-')), port = 20000 + Math.floor(Math.random() * 20000)
const child = spawn(browser, gecko ? ['--headless', '--no-remote', '--profile', profile, '--remote-debugging-port', port, 'about:blank']
  : ['--headless=new', '--no-first-run', '--disable-gpu', `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, 'about:blank'], { stdio: 'ignore', detached: true })
const connect = url => new Promise((ok, no) => { const w = new WebSocket(url); w.onopen = () => ok(w); w.onerror = no })
let ws
for (let i = 0; i < 200 && !ws; i++) {
  try { ws = await connect(gecko ? `ws://127.0.0.1:${port}/session` : (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page').webSocketDebuggerUrl) } catch { await sleep(100) }
}
let seq = 0
const waiting = new Map()
const sessions = new Set() // Chromium runs a sandboxed frame in a process of its own, with its own connection
ws.onmessage = e => {
  const m = JSON.parse(e.data), w = waiting.get(m.id)
  if (m.method === 'Target.attachedToTarget' && m.params.targetInfo.type === 'iframe') sessions.add(m.params.sessionId)
  if (m.method === 'Target.detachedFromTarget') sessions.delete(m.params.sessionId)
  if (!w) return; waiting.delete(m.id); m.error ? w[1](new Error(m.message ?? JSON.stringify(m.error))) : w[0](m.result)
}
const call = (method, params = {}, sessionId) => new Promise((ok, no) => { waiting.set(++seq, [ok, no]); ws.send(JSON.stringify({ id: seq, method, params, sessionId })) })
let context = ''
if (gecko) { await call('session.new', { capabilities: {} }); context = (await call('browsingContext.getTree')).contexts[0].context }
else await call('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true })
const open = async next => {
  mode = next
  await (gecko ? call('browsingContext.navigate', { context, url: `${URL_}?${next}`, wait: 'complete' }) : call('Page.navigate', { url: `${URL_}?${next}` }))
  await until('the page', () => js(`location.search.slice(1) === ${JSON.stringify(next)} && window.ready === true`))
}
const js = async code => {
  const text = `(async()=>JSON.stringify(await (${code})))()`
  const r = gecko ? await call('script.evaluate', { expression: text, target: { context }, awaitPromise: true }) : await call('Runtime.evaluate', { expression: text, awaitPromise: true, returnByValue: true })
  const bad = r.exceptionDetails
  if (bad) throw new Error(`${code}: ${bad.text ?? ''} ${bad.exception?.description ?? ''}`)
  return r.result.value === undefined ? undefined : JSON.parse(r.result.value)
}
/** Runs code inside a component's frame, which the page itself cannot do. */
const inside = async (id, code) => {
  const text = `(()=>JSON.stringify(${code}))()`, index = await js(`(()=>{const f=[...document.querySelectorAll('iframe')];return f.indexOf(document.querySelector('[data-slot="'+slots.get(${JSON.stringify(id)}).d.slot+'"] iframe'))})()`)
  if (index < 0) return null
  if (gecko) {
    const kids = (await call('browsingContext.getTree', { root: context })).contexts[0].children
    const r = await call('script.evaluate', { expression: text, target: { context: kids[index].context }, awaitPromise: false })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text)
    return r.result.value === undefined ? null : JSON.parse(r.result.value)
  }
  const nonce = await js(`document.querySelectorAll('iframe')[${index}].srcdoc.match(/nonce-([0-9a-f]+)/)[1]`)
  for (const session of sessions) {
    const r = await call('Runtime.evaluate', { expression: `document.scripts[0]?.nonce === '${nonce}' ? ${text} : 'other'`, returnByValue: true }, session).catch(() => null)
    if (!r || r.result.value === 'other') continue
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description)
    return r.result.value === undefined ? null : JSON.parse(r.result.value)
  }
  return null
}
const mouse = async (x, y, button = 0) => {
  if (gecko) await call('input.performActions', { context, actions: [{ type: 'pointer', id: 'm', actions: [{ type: 'pointerMove', x, y }, { type: 'pointerDown', button }, { type: 'pointerUp', button }] }] })
  else for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await call('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : button ? 'right' : 'left', clickCount: 1 })
  await sleep(250)
}
/** Clicks an element of a component the way a user does. */
const press = async (id, sel, button) => { const [x, y] = await inside(id, `(()=>{const r=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`); const [l, t] = await js(`slots.get(${JSON.stringify(id)}).rect`); await mouse(Math.round(l + x), Math.round(t + y), button) }
const until = async (what, f, ms = 6000) => { const end = Date.now() + ms; for (;;) { const v = await f().catch(() => null); if (v) return v; if (Date.now() > end) throw new Error(`timed out: ${what}`); await sleep(60) } }
const text = (id, sel) => inside(id, `document.querySelector(${JSON.stringify(sel)})?.textContent ?? ''`)
const place = (...a) => js(`place(${a.map(x => JSON.stringify(x)).join(',')}) ?? 1`)
const only = async (...a) => { for (const id of await js('[...slots.keys()]')) await js(`drop(${JSON.stringify(id)}) ?? 1`); await sleep(160); await js('(log.events.length=log.heard.length=0)'); return place(...a) }

const tests = {
  async 'a component draws its inputs, live data and theme, and follows changes'() {
    await only('a', 'good', { inputs: { title: '<b>One</b>' }, live: { headline: '7' }, action: true })
    await place('b', 'good', { inputs: { title: 'Two' } }, [320, 0, 300, 200])
    await until('first drawing', async () => (await text('a', '.t')) === '<b>One</b>' && (await text('b', '.t')) === 'Two')
    assert.equal(await text('a', '.l'), '7')
    assert.equal(await text('a', '.m'), 'dark/flesh')
    await until("the page's font", () => inside('a', '[...document.fonts].some(f => f.family.includes("IBM Plex Sans") && f.status === "loaded")'))
    await place('a', 'good', { inputs: { title: 'New' }, live: { headline: '8' }, action: true })
    await until('new data', async () => (await text('a', '.t')) === 'New' && (await text('a', '.l')) === '8')
    await js('(document.documentElement.dataset.theme="light")')
    await until('new theme', async () => (await text('a', '.m')) === 'light/flesh')
    await js('(document.documentElement.dataset.theme="dark")')
    await press('a', '.on')
    await until('its own state', async () => (await text('a', '.s')) === 'one')
  },
  async 'only a real press on the part itself counts, and only where the workspace placed an action'() {
    await js('(log.events.length=0)')
    const presses = async () => (await js('log.events')).filter(e => e.type === 'press').map(e => e.component_id).join()
    await inside('a', '(document.querySelector(".go").click(),1)')
    await sleep(200)
    assert.equal(await presses(), '', 'a click made by a script')
    await press('b', '.go')
    assert.equal(await presses(), '', 'no action was placed on it')
    await press('a', '.go')
    assert.equal(await presses(), 'a')
    assert.deepEqual(Object.keys((await js('log.events')).find(e => e.type === 'press')).sort(), ['component_id', 'slot', 'surface_id', 'thread_id', 'type'])
    await js('edit(true) ?? 1')
    await sleep(500)
    await press('a', '.go')
    assert.equal(await presses(), 'a', 'not in Edit Mode')
    await js('edit(false) ?? 1')
    await press('a', '.t', 2)
    assert.equal((await js('log.menu')).length, 1)
  },
  async 'code cannot press, or speak for the frame'() {
    await only('a', 'fake', { action: true })
    await until('drawing', () => inside('a', '!!document.querySelector("[data-press]")'))
    await sleep(900)
    assert.deepEqual((await js('log.events')).filter(e => e.type === 'press'), [])
    assert.equal(await js('note("a")'), '')
    await press('a', '[data-press]')
    assert.equal((await js('log.events')).filter(e => e.type === 'press').length, 1, 'the real one still works')
  },
  async 'values from inputs and live data are text, never HTML'() {
    await only('a', 'escape', { inputs: { title: `"><img src=x onerror=parent.postMessage(1,'*')><script>1</script>` } })
    await until('drawing', async () => (await text('a', '.t')).includes('<img'))
    assert.equal(await inside('a', 'document.querySelectorAll("#root *").length'), 1)
  },
  async 'the code reaches no network, storage, page or key'() {
    await only('a', 'network')
    const r = JSON.parse(await until('answers', () => text('a', '.r'), 20000))
    // What the policy lets a bare worker make is of no use: such a worker is locked in too, and nobody shares its origin
    const open = Object.entries(r).filter(([, v]) => v !== 'no').map(([k]) => k)
    assert.deepEqual(open.filter(k => mode !== 'bare' || !['worker', 'channel'].includes(k)), [])
    assert.ok(Object.keys(r).length >= 19)
  },
  async 'HTML that loads, runs, navigates or submits is not rebuilt'() {
    await only('a', 'html')
    await until('drawing', async () => (await text('a', '.t')) === 'kept')
    const tags = await inside('a', '[...new Set([...document.querySelectorAll("#root *")].map(e => e.localName))].sort()')
    assert.deepEqual(tags, ['img', 'input', 'p', 'rect', 'svg'])
    const attrs = await inside('a', '[...new Set([...document.querySelectorAll("#root *")].flatMap(e => e.getAttributeNames()))].sort()')
    assert.deepEqual(attrs, ['class', 'height', 'src', 'style', 'width'])
    assert.equal(await inside('a', '[...document.querySelectorAll("#root [src]")].every(e => e.getAttribute("src").startsWith("data:"))'), true)
    assert.equal(await inside('a', 'document.querySelector(".pw").type'), 'text', 'no field that looks like a password')
    await press('a', '.u')
    await sleep(500)
    assert.deepEqual(await js('log.heard'), [])
  },
  async 'a style sheet loads nothing and cannot leave its tag'() {
    await only('a', 'css')
    await until('drawing', async () => (await text('a', '.t')) === 'css')
    await sleep(1200)
    assert.equal(await inside('a', 'document.scripts.length'), 1)
    assert.deepEqual(await js('log.heard'), [])
  },
  async 'the frame cannot leave, even if its own code tried'() {
    await only('a', 'good', { inputs: { title: 'x' } })
    await until('drawing', () => text('a', '.t'))
    await inside('a', `(location.href = ${JSON.stringify(`${E}/leave?secret`)}, 1)`).catch(() => {})
    await sleep(1500)
  },
  async 'an endless loop does not hold up the page, and is ended'() {
    await only('a', 'spin')
    await until('drawing', async () => (await text('a', '.t')) === 'up')
    const worst = await js('gap(2500)')
    assert.ok(worst < 250, `the page stood still for ${worst} ms`)
    assert.match(await until('the end', () => js('note("a")'), 12000), /did not answer/)
    assert.equal(await js('frames_()'), 0)
    return `longest pause ${worst} ms`
  },
  async 'a flood of messages does not hold up the page, and is ended'() {
    await only('a', 'flood')
    const worst = await js('gap(2500)')
    assert.ok(worst < 250, `the page stood still for ${worst} ms`)
    assert.match(await until('the end', () => js('note("a")'), 12000), /too many messages/)
    return `longest pause ${worst} ms`
  },
  async 'drawings that are too large are ended'() {
    for (const [name, why] of [['huge', /too much/], ['many', /too many elements/]]) {
      await only('a', name)
      assert.match(await until(name, () => js('note("a")')), why)
      assert.equal(await js('frames_()'), 0)
    }
    await only('a', 'deep')
    await sleep(700)
    assert.ok(await inside('a', '(()=>{let e=document.getElementById("root"),n=0;while(e=e.firstElementChild)n++;return n})()') <= 42)
  },
  async 'heavy drawing leaves the page most of the time'() {
    await only('a', 'heavy')
    await sleep(600)
    const busy = await js('(async()=>{let n=0;const t=setInterval(()=>n++,10);await new Promise(r=>setTimeout(r,2500));clearInterval(t);return n})()')
    assert.ok(busy > 60, `the page ran ${busy} of 250 times`)
    return `the page ran ${busy} of 250 times`
  },
  async 'a mistake is shown in its place, with the plain text'() {
    for (const [name, why] of [['throws', /mistake.*undefined/], ['syntax', /mistake/], ['promise', /at once/], ['gone', /is not here/]]) {
      await only('a', name, { text: 'plain words' })
      const said = await until(name, () => js('note("a")'))
      assert.match(said, why)
      assert.match(said, /plain words/)
    }
    await place('a', 'good', { inputs: { title: 'fixed' } })
    await until('the new code', async () => (await text('a', '.t')) === 'fixed' && (await js('note("a")')) === '')
  },
}

/** Shows that this test would notice: the same frame does get out when the page has no policy, and so does the page. */
const control = async () => {
  await js(`fetch(${JSON.stringify(`${E}/control`)}, { mode: 'no-cors' }).then(() => 1, () => 1)`)
  assert.ok(leaks.includes('GET /control HTTP/1.1'), 'the outside server hears nothing')
  await only('a', 'good', { inputs: { title: 'x' } })
  await until('drawing', () => text('a', '.t'))
  await inside('a', `(location.href = ${JSON.stringify(`${E}/leave?secret`)}, 1)`).catch(() => {})
  await until('the leak', async () => leaks.some(l => l.includes('/leave?secret')))
  assert.match(await until('the note', () => js('note("a")')), /another page/, 'the second load ends it')
  leaks.length = 0
}

let failed = 0
const all = [['loose', 'without the page policy a frame does get out, and this test hears it', control], ...Object.entries(tests).map(t => ['', ...t]),
  ...Object.entries(tests).filter(([name]) => /^(code cannot|the code reaches|a flood)/.test(name)).map(([name, run]) => ['bare', `${name} (policy and bridge alone)`, run])]
try {
  for (const [next, name, run] of all) {
    try {
      if (next !== mode || name === all[0][1]) await open(next)
      leaks.length = asked.length = 0
      const said = await run()
      assert.deepEqual(leaks, [], 'something got out')
      assert.deepEqual(asked, [], "something asked FLESH's own server")
      console.log(`ok    ${name}${said ? ` (${said})` : ''}`)
    } catch (err) { failed++; console.log(`FAIL  ${name}\n      ${String(err.stack ?? err).split('\n').slice(0, 14).join('\n      ')}`) }
  }
  await sleep(300)
  if (leaks.length) { failed++; console.log('FAIL  late leaks', leaks) }
} finally {
  try { process.kill(-child.pid, 'SIGKILL') } catch {}
  await sleep(300)
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
}
console.log(failed ? `${failed} failed in ${browser}` : `all ${all.length} passed in ${browser}`)
process.exit(failed ? 1 : 0)
