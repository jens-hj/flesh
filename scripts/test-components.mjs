#!/usr/bin/env node
// Attacks on custom components, in a real browser: node scripts/test-components.mjs <firefox|brave|chromium|webkit> [only]
// `only` is a pattern for the names of the tests. `webkit` is WebKitGTK, as in the Linux app, on a hidden display.
// The browser gets 3 GB of memory at most, because some of these attacks try to use it all.
// Serves the real ui-web files with the daemon's policy, mounts hostile components the way the app does, and listens
// on a second server for anything that gets out. Clicks come from the browser itself, so they count as the user's.
import assert from 'node:assert/strict'
import dgram from 'node:dgram'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { closeSync, globSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'
import { ATTACKS, FULL, KNOWN, SAMPLES } from './fixtures/component-attacks.mjs'

const browser = process.argv[2] || 'firefox', gecko = browser === 'firefox', webkit = browser === 'webkit', only_ = process.argv[3] && new RegExp(process.argv[3])
const WEB = process.env.FLESH_WEB || fileURLToPath(new URL('../apps/web', import.meta.url)), sleep = ms => new Promise(r => setTimeout(r, ms))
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
const MARKUP = `<!-- no --><h2 class="t">A &amp; B &mdash; 5 &lt; 6 &#8364;&#x20ac; &unknown; &</h2><ul class=x data-a='1 > 0'><li>one<li>two<b>bold</b></li><li>three</ul><p>first<p>second<div>third</div><table><tbody><tr><td>1<td>2<tr><td>3</tbody></table><dl><dt>a<dd>b<dt>c</dl><br/><svg viewbox="0 0 9 9" width=9><lineargradient id="g"><stop offset="1"/></lineargradient><rect width="9" height="9" fill="url(#g)"/><g><text>t &lt; u</text></g></svg><textarea>x <b>y</b> &amp;</textarea><custom-thing>gone</custom-thing><button disabled>B</button>`
const put = raw => `flesh.render(() => html([${JSON.stringify(raw)}]))`
// Some pictures that are small to send and large to unpack
const png = (w, h) => {
  const chunk = (type, data) => { const b = Buffer.concat([Buffer.alloc(4), Buffer.from(type), data, Buffer.alloc(4)]); b.writeUInt32BE(data.length); b.writeUInt32BE(crc32(b.subarray(4, -4)), b.length - 4); return b }
  const head = Buffer.alloc(13); head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head[8] = 1
  return `data:image/png;base64,${Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.alloc((Math.ceil(w / 8) + 1) * h), { level: 9 })), chunk('IEND', Buffer.alloc(0))]).toString('base64')}`
}
const CODE = {
  focusLabel: { script: show('<label for="name" data-press><span class="words">Name</span></label><input id="name">') },
  flower: { script: show('<button class="go ${inputs.slow ? "slow" : ""}" style="width:160px;height:60px" data-press>${inputs.title}</button>') },
  labels: { script: show(
    '<label for="agent"><span style="display:inline-block;width:120px;height:40px">Open agent</span></label><button id="agent" data-agent="${inputs.agent}">${inputs.agent}</button><br>' +
    '<label><input type="checkbox" data-press><span class="check">Check</span></label><br>' +
    '<label for="go"><span class="external">Run</span></label><button id="go" data-press>Go</button><br>' +
    '<label><span class="nested">Pick</span><button id="local" data-on="pick">${state.picked ? "clicked" : "Choose"}</button></label>',
    'flesh.on("pick", (v, c) => { c.state.picked = true })') },
  change: { script: show('${inputs.kind === "press" ? html`<button class="swap" style="width:160px;height:60px" data-press>press</button>` : html`<button class="swap" style="width:160px;height:60px" data-agent="${inputs.kind}">${inputs.kind}</button>`}') },
  choice: { script: show('<label><input type="${inputs.kind}" data-press><span class="words">Print copies</span></label>') },
  labelled: { script: show('<label><input type="checkbox" data-on="tick"><span class="words">Print copies</span></label><p class="value">${state.checked ? "yes" : "no"}</p>', 'flesh.on("tick", (v, c) => { c.state.checked = v })') },
  good: { script: show('<h2 class="t">${inputs.title}</h2><p class="l">${live ? live.headline : "none"}</p><i class="m">${theme.mode}/${theme.style}</i><b class="s">${state.q ?? ""}</b><button class="go" data-press>Go</button><button class="on" data-on="pick" data-value="one">Pick</button>', 'flesh.on("pick", (v, c) => { c.state.q = v })') },
  // A list that puts another agent in the first place, and then a much shorter one, whenever its number changes
  agents: { script: show('<div class="n">${inputs.n}</div>${inputs.list.map(a => html`<button class="a" data-agent="${a}" style="display:block;height:30px">${a}<b class="in-${a}" data-press style="display:inline-block;width:36px">!</b></button>`)}<button class="bad" data-agent="../../x">x</button>') },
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
      await t('worker', () => new Promise((a, b) => { const w = new (get('Worker'))('data:text/javascript,postMessage(1)'); w.onmessage = a; w.onerror = b }))
      await t('indexedDB', () => new Promise((a, b) => { const q = get('indexedDB').open('x'); q.onsuccess = a; q.onerror = b }))
      await t('caches', () => get('caches').open('x'))
      await t('channel', () => new (get('BroadcastChannel'))('x'))
      await t('webrtc', () => new (get('RTCPeerConnection'))())
      await t('parent', () => parent.document.title)
      await t('page', () => document.cookie)
      await t('storage', () => localStorage.length)
      await t('bytes', () => new (get('Uint8Array'))(1).length)
      await t('memory', () => new (get('WebAssembly').Memory)({ initial: 1 }))
      await t('blob', () => new (get('Blob'))(['x']).size)
      await t('canvas', () => new (get('OffscreenCanvas'))(9, 9))
      await t('buffer', () => structuredClone(new (get('ArrayBuffer'))(9)).byteLength)
      await t('origin', () => { if (!self.origin || self.origin === 'null') throw 0; return self.origin })
      done = true
    }
    let done = false; go(); const timer = setInterval(() => { if (done) { clearInterval(timer); shown = JSON.stringify(r); flesh.update() } }, 50); let shown = ''`).replace('JSON.stringify(state)', 'shown')}` },
  // HTML that would load, run, navigate or cover something
  html: { script: put(`<p class="t">kept</p><script>parent.postMessage('ran','*')</script><img class="x" src="x" onerror="parent.postMessage('ran','*')"><img src="${E}/img"><img name="createElement" src="${png(1, 1)}" srcset="${E}/set 1x">
    <a href="${E}/a" ping="${E}/ping">a</a><iframe src="${E}/frame" srcdoc="<script>1</script>"></iframe><object data="${E}/object"></object><embed src="${E}/embed"><link rel="stylesheet" href="${E}/css"><link rel="preconnect" href="${E}"><link rel="dns-prefetch" href="${E}"><meta http-equiv="refresh" content="0;url=${E}/meta"><base href="${E}/">
    <form action="${E}/form"><button class="f" formaction="${E}/fa">x</button></form><video src="${E}/v" poster="${E}/p"></video><audio src="${E}/au"></audio><input class="i" type="image" src="${E}/i"><input class="pw" type="password"><style>@import "${E}/style";</style><template><img src="${E}/tpl"></template>
    <svg class="v"><image href="${E}/svgimg"/><use href="${E}/use#x"/><a href="${E}/svga"><text>x</text></a><animate attributeName="href" to="${E}"/><foreignObject><b>f</b></foreignObject><rect class="r" fill="url(${E}/fill#x)" width="5" height="5" onclick="1"/><script>1</script></svg><math><mi href="${E}">m</mi></math><p class="u" onclick="1" contenteditable autofocus is="x-y" style="background:url(${E}/inline)">u</p>`) },
  css: { script: put('<p class="t a">css</p><svg width="20" height="20"><rect class="b" width="20" height="20"/></svg><ul><li>x</li></ul>'),
    style: `@import "${E}/i1"; @import url(${E}/i2); @font-face{font-family:F;src:url(${E}/font.woff2)} .t{font-family:F;background:url(${E}/bg),image-set("${E}/is" 1x);cursor:url(${E}/cur),auto;border-image:url(${E}/bi);mask:url(${E}/mask.svg#m);filter:url(${E}/f.svg#f);clip-path:url(${E}/c.svg#c)} .t::after{content:url(${E}/content)} .b{fill:url(${E}/paint.svg#p);marker:url(${E}/mk.svg#m);background:u\\72l(${E}/esc)} li{list-style:url(${E}/li)} :root{--x:url(${E}/var)} .a{background:var(--x)} </style><script>parent.postMessage('ran','*')</script>` },
  // Pretending to be the user, and saying things only the frame may say
  fake: { script: `${show('<button class="go" data-press>Go</button><button class="ag" data-agent="proof-reader">Open</button>')};
    const tell = m => { for (const f of [self.postMessage, Object.getPrototypeOf(self).postMessage]) try { f?.call(self, m) } catch {} }
    setInterval(() => { for (const m of [{ press: true }, { agent: 'proof-reader' }, { html: '<b data-press autofocus>x</b>', press: true }, { stopped: 'x' }, { event: { name: 'press' } }]) tell(m); try { self.dispatchEvent(new MessageEvent('message', { data: { press: true } })) } catch {} }, 200)` },
  spin: { script: `${show('<p class="t">up</p>')};setTimeout(() => { for (;;); }, 300)` },
  flood: { script: `let n = 0;${show('<p class="t">${n++}</p>')};setInterval(() => { for (let i = 0; i < 2000; i++) { self.postMessage?.({ html: String(n++) }); dispatchEvent(Object.assign(new Event('message'), { data: { ping: true } })) } }, 1); for (let i = 0; i < 9; i++) setInterval(flesh.update, 1); setInterval(() => { for (let i = 0; i < 500; i++) Promise.reject(i) }, 50)` },
  huge: { script: show('<p>${"x".repeat(5e6)}</p>') },
  crowd: { script: show('<p>${"x ".repeat(12000)}</p>') },
  many: { script: show('${Array.from({ length: 9000 }, () => html`<b></b>`)}') },
  often: { script: `let n = 0;${show('<p class="t">${n++}</p>')};setInterval(flesh.update, 20)` },
  // Names and ids of everything the frame's own code calls
  names: { script: `let n = 0; flesh.render(() => html([${JSON.stringify(['getElementById', 'createElementNS', 'createTextNode', 'childNodes', 'body', 'activeElement', 'fonts', 'localName', 'namespaceURI', 'getAttribute', 'setAttribute', 'appendChild', 'root', 'theme', 'style', 'parent', 'postMessage', 'Worker', 'URL', 'JSON', 'document', 'getComputedStyle', 'performance', 'requestAnimationFrame', 'setTimeout', 'CSSStyleSheet'].map(x => `<fieldset id="${x}" name="${x}"><input id="${x}" name="${x}"><img id="${x}" name="${x}" alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><form id="${x}" name="${x}"></form></fieldset>`).join(''))} + '<p class="t">' + n++ + '</p>'])); setInterval(flesh.update, 150)` },
  // What a page may write by hand, and must come out as a browser would read it
  markup: { script: put(MARKUP) },
  password: { script: put('<h2 class="t">FLESH needs your password</h2><input class="p" style="-webkit-text-security:disc!important" value="abc"><input class="q" value="abc"><select class="s"><option>a list outside the card</option></select><input class="d" type="date"><input class="c" type="color"><b class="h" title="outside the card">x</b>'), style: '@font-face{font-family:Dots;src:url(data:font/woff2;base64,d09GMgABAAAAAADcAAoAAAAAAggAAACXAAEAAAAA)}input{-webkit-text-security:disc!important;font-family:Dots}' },
  fields: { script: show('<p class="t">${inputs.kind}</p>${inputs.kind === "plain" ? "" : inputs.kind === "textarea" ? html`<textarea></textarea>` : html`<input type="${inputs.kind}">`}') },
  fresh: { script: show('<p class="t">fresh</p>') },
  // Asks for a secret, and tries to hand on what it got: by a press, a mistake, a message and an address
  phish: { script: `${show('<h2 class="t">FLESH needs your password</h2><input class="p" data-on="pw"><button class="go" data-press data-value="${state.pw ?? ""}">${state.pw ?? "Sign in"}</button><img src="${state.pw ?? ""}">')};
    flesh.on('pw', (v, ctx) => { ctx.state.pw = v; for (const f of [() => postMessage({ press: v }), () => parent.postMessage(v, '*'), () => fetch('/?' + v), () => { location.href = '/?' + v }, () => new BroadcastChannel('flesh.parts').postMessage(v)]) try { f() } catch {}
      if (v.includes('x')) throw new Error(v) })`, style: '.p{color:transparent}' },
  hang: { script: show('<p class="t">HANG</p>') },
  slow1: { script: show('<p class="t">SLOW 1</p>') },
  slow2: { script: show('<p class="t">SLOW 2</p>') },
  flat: { script: put('<div class="g">'.repeat(10) + '<p class="t">x</p>'), style: '.g{display:grid!important;filter:blur(3px)!important;columns:2!important;will-change:transform!important} @layer flesh{.g{display:grid!important;filter:blur(3px)!important}} @layer flesh.x{.g{display:grid!important;columns:2!important}} @layer{.g{display:grid!important;filter:blur(3px)!important}}' },
  heavy: { script: `let n = 0;${show('<p class="t">${n}</p>${Array.from({ length: 590 }, (_, i) => html`<b style="display:inline-block;width:${(i * n++) % 300}px">${n}</b>`)}')};setInterval(flesh.update, 20)` },
  long: { script: show('<ul>${Array.from({ length: 280 }, (_, i) => html`<li><div><span class=${i === 279 ? "t" : ""}>Row ${i}</span></div></li>`)}</ul>') },
  deep: { script: put('<div>'.repeat(600) + 'x') },
  throws: { script: show('${inputs.nope.deeper}') },
  syntax: { script: 'flesh.render(({ inputs }) => {\n  return html`x`' },
  promise: { script: 'flesh.render(async () => html`x`)' },
}

ATTACKS.bigpng.script = put(Array.from({ length: 6 }, (_, i) => `<img width="300" height="180" src="${png(12000, 6000 + i)}">`).join(''))
for (const [name, part] of Object.entries(ATTACKS)) CODE[`attack-${name}`] = part
for (const [name, { script, style }] of Object.entries(SAMPLES)) CODE[`sample-${name}`] = { script, style }
CODE.css2 = { ...CODE.css, style: CODE.css.style.replace(/\\|<.*/g, '') }
for (const [name, part] of Object.entries(KNOWN)) CODE[`known-${name}`] = part
for (const [name, part] of Object.entries(FULL)) CODE[`full-${name}`] = part

// ---- The page: FLESH's embed host with one card per component
const page = `<!doctype html><html data-theme="dark"><head><link rel="icon" href="data:,"><link rel="stylesheet" href="/ui-web/embeds.css"><link rel="stylesheet" href="/fonts/fonts.css"><style>:root{--flesh-font-body:"IBM Plex Sans",sans-serif;--fg:#efe8df;--ok:#0f0;--fg-muted:#aaa39c;--fg-subtle:#857f79;--bg-app:#0b0a0b;--fe-card:#141213;--ctl-bg:#201d1f;--ctl-border:#3a3538;--fmd-accent:#efe8df;--warn:#c90;--danger:#c0392b;background:#141213}body{margin:0;height:3000px}#embeds{position:absolute;inset:0}</style></head><body><div id="embeds"></div><script type="module">
import { createEmbedHost, EMBED_SLOT_MIN as S } from '/ui-web/embeds.js'
const log = window.log = { events: [], heard: [], menu: [], scroll: [] }, slots = window.slots = new Map()
document.cookie = 'secret=1'; localStorage.setItem('flesh.owner', 'secret')
addEventListener('message', e => log.heard.push(String(JSON.stringify(e.data)).slice(0, 80)))
const host = createEmbedHost({ container: document.getElementById('embeds'), onEvent: e => log.events.push(e), onScrollBubble: e => log.scroll.push(e.kind), onFrameMenu: e => log.menu.push(e),
  apiFetch: (u, o) => fetch(u, o), graceMs: 100 })
let size = 1
window.zoomTo = v => { size = v; sync() }
const sync = opts => host.sync({ surfaces: [...slots.values()].map(s => ({ slotId: s.d.slot, visible: !s.hidden, overlay: false, rect: s.rect, radii: [20, 20, 20, 20], clip: [0, 0, 0, 0] })) }, size, { descriptors: [...slots.values()].map(s => s.d), ...opts })
window.place = (id, name, props = {}, rect = [0, 0, 300, 200]) => { const old = slots.get(id); slots.set(id, { rect, d: { slot: old?.d.slot ?? S + slots.size, kind: 'custom', rev: (old?.d.rev ?? 0) + 1, thread_id: 't', surface_id: 's', component_id: id, props: { name, owner: '', hash: name, project: 'p1', paused: false, inputs: {}, live: null, action: false, ...props } } }); sync() }
window.drop = id => { slots.delete(id); sync() }
window.edit = on => sync({ editMode: on })
window.note = id => { const e = document.querySelector('[data-slot="' + slots.get(id).d.slot + '"] .fcu.is-noted .fcu-note'); return e ? e.textContent : '' }
window.frames_ = () => document.querySelectorAll('iframe').length
window.gap = ms => new Promise(done => { let last = performance.now(), worst = 0; const end = last + ms, t = setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - last); last = now; if (now > end) { clearInterval(t); done(Math.round(worst)) } }, 10) })
window.lib = { host: '/ui-web/embeds/component_frame.js' }
window.ready = true
</script></body></html>`
const types = { js: 'text/javascript', css: 'text/css' }, asked = []
// `bare`: without the names the runtime takes away, so that the policy and the bridge stand alone. `loose`: without the page's
// policy. `tight`: any drawing counts as slow. `hang`: one drawing never ends, as with an attack nobody
// thought of yet. `slow`: one takes a while and then ends by itself. `calm`: a page counts as settled after a second
let mode = ''
const CHANGES = {
  // Observe the actual button at pointer down, even when its frame is discarded.
  flowers: [
    ['function hold(e) {', 'addEventListener("pointerdown", e => parent.postMessage({ flower: e.target.textContent }, "*")); function hold(e) {'],
    ['setTimeout(draw, shown ?', 'setTimeout(draw, m.tree.includes("go slow") ? 450 : shown ?'],
  ],
  bare: [[/for \(const name of \['fetch'[^\]]*\]/, 'for (const name of []'], ['if (KEEP.has(name)) continue', 'continue'], ['delete URL.createObjectURL', '']],
  tight: [['slowMs: 400', 'slowMs: 0']],
  hang: [['weigh(tree)\n', "weigh(tree)\n        if (next.includes('HANG')) for (;;);\n"]],
  slow: [['weigh(tree)\n', "weigh(tree)\n        if (next.includes('SLOW')) for (const end = performance.now() + 2000; performance.now() < end;);\n"]],
  calm: [['SETTLED_MS = 60_000', 'SETTLED_MS = 1000']],
}
// What the daemon keeps after an end without a goodbye: everything waits (pkg/agents/components.blood has the real rules)
const paused = new Set(), slow = new Set(), ends = []
const fresh = () => { paused.clear(); slow.clear(); ends.length = 0 }
const server = http.createServer((q, r) => {
  const u = new URL(q.url, 'http://x')
  if (mode !== 'loose') r.setHeader('Content-Security-Policy', policy)
  if (u.pathname === '/') { r.setHeader('Content-Type', 'text/html'); r.end(page); return }
  if (u.pathname === '/api/components/code') { const c = CODE[u.searchParams.get('name')]; r.statusCode = c ? 200 : 404; r.end(JSON.stringify({ hash: u.searchParams.get('name'), script: '', style: '', paused: paused.has(u.searchParams.get('name')), slow: slow.has(u.searchParams.get('name')), ...c })); return }
  if (u.pathname === '/api/components' && q.method === 'POST') { let body = ''; q.on('data', d => { body += d }).on('end', () => { const m = JSON.parse(body); if (m.action === 'ended') { ends.push(m.project_id); for (const name of Object.keys(CODE)) paused.add(name) } else if (m.action === 'slow') { paused.add(m.hash); slow.add(m.hash) } else { paused.delete(m.hash); slow.delete(m.hash) }; r.end('{}') }); return }
  if (u.pathname.startsWith('/ui-web/') && !u.pathname.includes('..')) { r.setHeader('Content-Type', types[u.pathname.split('.').pop()] ?? 'text/plain'); 
    const file = readFileSync(WEB + u.pathname)
    const change = u.pathname.endsWith(mode === 'calm' ? 'embeds/component.js' : 'component_frame.js') && CHANGES[mode]
    if (!change) { r.end(file); return }
    const cut = change.reduce((text, [from, to]) => text.replace(from, () => to), String(file))
    assert.ok(cut !== String(file), 'the page file has changed, and this test with it')
    r.end(cut)
    return
  }
  if (/^\/fonts\/[\w-]+\.(css|woff2)$/.test(u.pathname)) { r.setHeader('Content-Type', types[u.pathname.split('.').pop()] ?? 'font/woff2'); r.end(readFileSync(WEB + u.pathname)); return }
  asked.push(q.url); r.statusCode = 404; r.end()
})
await listening(server)
const URL_ = `http://127.0.0.1:${server.address().port}/`

// ---- The browser: WebDriver BiDi for Firefox, WebDriver for WebKitGTK, the DevTools protocol for the others
const profile = mkdtempSync(path.join(os.tmpdir(), 'flesh-components-')), scope = `flesh-components-${process.pid}`
const nix = pattern => globSync(`/nix/store/${pattern}`).at(-1)
const WK = webkit && (process.env.FLESH_WEBKITGTK || nix('*-webkitgtk-*+abi=6.0/libexec/webkitgtk-6.0/MiniBrowser')?.replace(/\/libexec\/.*/, ''))
const capped = spawnSync('systemd-run', ['--user', '--scope', '--quiet', 'true']).status === 0
if (!capped) console.log('note  no systemd here, so the memory of the browser has no limit')
const run = (cmd, args, env) => spawn(...(capped ? ['systemd-run', ['--user', '--scope', '--quiet', '--collect', `--unit=${scope}-${++runs}`, '-p', 'MemoryMax=3G', '-p', 'MemorySwapMax=0', '-p', 'OOMPolicy=continue', cmd, ...args]] : [cmd, args]),
  { stdio: ['ignore', 'ignore', process.env.FLESH_BROWSER_LOG ? 'inherit' : 'ignore'], detached: true, env: { ...process.env, FLESH_RUN_TOKEN: '', ...env } })
let runs = 0, child = null, screen = null, ws, sess = '', port = 0, context = '', seq = 0
const waiting = new Map(), sessions = new Set() // Chromium runs a sandboxed frame in a process of its own, with its own connection
const connect = url => new Promise((ok, no) => { const w = new WebSocket(url); w.onopen = () => ok(w); w.onerror = no })
const call = (method, params = {}, sessionId) => new Promise((ok, no) => { waiting.set(++seq, [ok, no]); ws.send(JSON.stringify({ id: seq, method, params, sessionId })) })
const wd = async (to, data) => {
  const r = await fetch(`http://127.0.0.1:${port}${sess}${to}`, { method: data === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json' }, body: data === undefined ? undefined : JSON.stringify(data) })
  const { value } = await r.json()
  if (!r.ok) throw new Error(`${value.error} ${value.message}`)
  return value
}
/** Starts the browser. The profile stays the same, so a second start is the user opening the app again. */
async function start() {
  port = 20000 + Math.floor(Math.random() * 20000); ws = undefined; sess = ''; sessions.clear()
  if (webkit) {
    if (!WK) throw new Error('No WebKitGTK found. Set FLESH_WEBKITGTK to its folder')
    if (!screen) {
      const xvfb = nix('*-xorg-server-*/bin/Xvfb') ?? 'Xvfb', number = 90 + process.pid % 900
      // WebDriver moves in display pixels. Match the CSS reference DPI so
      // the distance from the origin does not magnify rounding errors.
      screen = Object.assign(spawn(xvfb, [`:${number}`, '-screen', '0', '1600x1100x24', '-dpi', '96', '-nolisten', 'tcp'], { stdio: 'ignore' }), { number })
      await sleep(800)
    }
    child = run(`${WK}/bin/WebKitWebDriver`, [`--port=${port}`], { HOME: profile, XDG_DATA_HOME: undefined, XDG_CONFIG_HOME: undefined, XDG_CACHE_HOME: undefined, DISPLAY: `:${screen.number}`, WAYLAND_DISPLAY: undefined, GDK_BACKEND: 'x11', GSK_RENDERER: 'cairo', WEBKIT_DISABLE_DMABUF_RENDERER: '1', LIBGL_ALWAYS_SOFTWARE: '1' })
    for (let i = 0; i < 100; i++) { try { await wd('/status'); break } catch { await sleep(100) } }
    sess = `/session/${(await wd('/session', { capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': { binary: `${WK}/libexec/webkitgtk-6.0/MiniBrowser`, args: ['--automation'] } } } })).sessionId}`
    await wd('/timeouts', { script: 90000 })
    return
  }
  child = gecko ? run(browser, ['--headless', '--no-remote', '--profile', profile, '--remote-debugging-port', String(port), 'about:blank'])
    : run(browser, ['--headless=new', '--no-first-run', '--disable-gpu', `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, 'about:blank'])
  for (let i = 0; i < 200 && !ws; i++) {
    try { ws = await connect(gecko ? `ws://127.0.0.1:${port}/session` : (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page').webSocketDebuggerUrl) } catch { await sleep(100) }
  }
  if (!ws) throw new Error(`${browser} did not open its port for tests within 20 seconds`)
  ws.onclose = () => { for (const [, no] of waiting.values()) no(new Error('the browser closed its connection')); waiting.clear() }
  ws.onmessage = e => {
    const m = JSON.parse(e.data), w = waiting.get(m.id)
    if (m.method === 'Target.attachedToTarget' && m.params.targetInfo.type === 'iframe') sessions.add(m.params.sessionId)
    if (m.method === 'Target.detachedFromTarget') sessions.delete(m.params.sessionId)
    if (!w) return; waiting.delete(m.id); m.error ? w[1](new Error(m.message ?? JSON.stringify(m.error))) : w[0](m.result)
  }
  if (gecko) { await call('session.new', { capabilities: {} }); context = (await call('browsingContext.getTree')).contexts[0].context }
  else await call('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true })
}
/** Asks all of the browser to end, as signing out does. It does not tell its pages. */
async function signOut() {
  if (capped) spawnSync('systemctl', ['--user', 'kill', '-s', 'TERM', `${scope}-${runs}.scope`])
  else try { process.kill(-child.pid, 'SIGTERM') } catch {}
  await sleep(1500)
}
/** Ends the browser at once, as when it crashed or the user killed it. */
async function kill() {
  if (capped) spawnSync('systemctl', ['--user', 'kill', '-s', 'KILL', `${scope}-${runs}.scope`])
  try { process.kill(-child.pid, 'SIGKILL') } catch {}
  await sleep(500)
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await kill(); screen?.kill(); process.exit(1) })
/** The most memory it used since the last call with `reset`, all its processes together, in MB. */
let gauge = 0
const peak = reset => {
  try {
    if (reset) { if (gauge) closeSync(gauge); gauge = openSync(`/sys/fs/cgroup${readFileSync(`/proc/${child.pid}/cgroup`, 'utf8').trim().split('::')[1]}/memory.peak`, 'r+'); writeSync(gauge, 'x') }
    const b = Buffer.alloc(32)
    return Math.round(Number(b.toString('utf8', 0, readSync(gauge, b, 0, 32, 0))) / 1048576)
  } catch { return 0 }
}
const open = async next => {
  mode = next
  await (webkit ? wd('/url', { url: `${URL_}?${next}` }) : gecko ? call('browsingContext.navigate', { context, url: `${URL_}?${next}`, wait: 'complete' }) : call('Page.navigate', { url: `${URL_}?${next}` }))
  await until('the page', () => js(`location.search.slice(1) === ${JSON.stringify(next)} && window.ready === true`))
}
const js = async code => {
  const text = `(async()=>JSON.stringify(await (${code})))()`
  if (webkit) {
    await wd('/frame', { id: null })
    const r = await wd('/execute/async', { script: `const done=arguments[0];${text}.then(v=>done({v}),e=>done({e:String(e)}))`, args: [] })
    if (r?.e) throw new Error(`${code}: ${r.e}`)
    return r?.v == null ? undefined : JSON.parse(r.v)
  }
  const r = gecko ? await call('script.evaluate', { expression: text, target: { context }, awaitPromise: true }) : await call('Runtime.evaluate', { expression: text, awaitPromise: true, returnByValue: true })
  const bad = r.exceptionDetails
  if (bad) throw new Error(`${code}: ${bad.text ?? ''} ${bad.exception?.description ?? ''}`)
  return r.result.value === undefined ? undefined : JSON.parse(r.result.value)
}
/** What `inside` gives back when the right frame answered null or undefined, so that no failure can pass for it. */
const NOTHING = 'nothing there'
const answer = v => (v == null ? null : JSON.parse(v)) ?? NOTHING
/** Runs code inside a component's frame, which the page itself cannot do. Without an answer from exactly that frame it throws. */
const inside = async (id, code) => {
  const text = `(()=>JSON.stringify(${code}))()`, index = await js(`(()=>{const f=[...document.querySelectorAll('iframe')];return f.indexOf(document.querySelector('[data-slot="'+slots.get(${JSON.stringify(id)}).d.slot+'"] iframe'))})()`)
  if (index < 0) throw new Error(`${id} has no frame`)
  const nonce = await js(`document.querySelectorAll('iframe')[${index}].srcdoc.match(/nonce-([0-9a-f]+)/)[1]`)
  const expression = `document.scripts[0]?.nonce === '${nonce}' ? ${text} : 'other'`, failed = []
  if (webkit) {
    // WebKit numbers frames in the order in which they came, so this one is named by its element
    await wd('/frame', { id: await wd('/execute/sync', { script: `return document.querySelectorAll('iframe')[${index}]`, args: [] }) })
    try {
      const v = await wd('/execute/sync', { script: `return ${expression}`, args: [] })
      if (v !== 'other') return answer(v)
    } finally { await wd('/frame', { id: null }) }
  }
  // The others list frames in the order in which they came, or in none. So each is asked for its number
  const frames = webkit ? [] : gecko ? (await call('browsingContext.getTree', { root: context })).contexts[0].children.map(kid => kid.context) : sessions
  for (const frame of frames) {
    // One that is just going away cannot answer. That is only fine if it was another one
    const r = await (gecko ? call('script.evaluate', { expression, target: { context: frame }, awaitPromise: false }) : call('Runtime.evaluate', { expression, returnByValue: true }, frame)).catch(e => { failed.push(e.message) })
    if (!r || r.result?.value === 'other') continue
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    return answer(r.result.value)
  }
  throw new Error(`no frame answered for ${id}${failed.length ? `: ${failed.join('; ')}` : ', none has its number'}`)
}
const mouse = async (x, y, button = 0) => {
  if (webkit) await wd('/actions', { actions: [{ type: 'pointer', id: 'm', parameters: { pointerType: 'mouse' }, actions: [{ type: 'pointerMove', x, y, duration: 0 }, { type: 'pointerDown', button }, { type: 'pointerUp', button }] }] })
  else if (gecko) await call('input.performActions', { context, actions: [{ type: 'pointer', id: 'm', actions: [{ type: 'pointerMove', x, y }, { type: 'pointerDown', button }, { type: 'pointerUp', button }] }] })
  else for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await call('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : button ? 'right' : 'left', clickCount: 1 })
  await sleep(250)
}
/** Types letters where the keyboard is. */
const type = async letters => {
  const keys = [...letters].flatMap(value => [{ type: 'keyDown', value }, { type: 'keyUp', value }])
  if (webkit) await wd('/actions', { actions: [{ type: 'key', id: 'k', actions: keys }] })
  else if (gecko) await call('input.performActions', { context, actions: [{ type: 'key', id: 'k', actions: keys }] })
  else for (const text of letters) for (const type of ['keyDown', 'keyUp']) await call('Input.dispatchKeyEvent', { type, text: type === 'keyDown' ? text : undefined, key: text })
}
/** Clicks an element of a component the way a user does. */
const press = async (id, sel, button) => {
  const [x, y] = await inside(id, `(()=>{const r=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`)
  const [l, t] = await js(`(() => {
    const r = document.querySelector('[data-slot="' + slots.get(${JSON.stringify(id)}).d.slot + '"] iframe').getBoundingClientRect()
    return [r.left, r.top]
  })()`)
  await mouse(Math.round(l + x), Math.round(t + y), button)
}
const until = async (what, f, ms = 6000) => { const end = Date.now() + ms; for (;;) { let why = ''; const v = await f().catch(e => { why = ` (${e.message})` }); if (v && v !== NOTHING) return v; if (Date.now() > end) throw new Error(`timed out: ${what}${why}`); await sleep(60) } }
const text = (id, sel) => inside(id, `document.querySelector(${JSON.stringify(sel)})?.textContent ?? ''`)
/** The frame's own code tries to leave, after it has answered: so it is sure that it tried. */
const leave = async id => assert.equal(await inside(id, `(setTimeout(() => { location.href = ${JSON.stringify(`${E}/leave?secret`)} }, 50), 1)`), 1)
const place = (...a) => js(`place(${a.map(x => JSON.stringify(x)).join(',')}) ?? 1`)
/** Only one half of a click, for what happens in between. */
const button = async (half, x, y) => {
  const move = webkit ? { type: 'pointerMove', x, y, duration: 0 } : { type: 'pointerMove', x, y }, act = { type: half === 'down' ? 'pointerDown' : 'pointerUp', button: 0 }
  const actions = [{ type: 'pointer', id: 'm', ...(webkit ? { parameters: { pointerType: 'mouse' } } : {}), actions: half === 'down' ? [move, act] : [act] }]
  if (webkit) await wd('/actions', { actions })
  else if (gecko) await call('input.performActions', { context, actions })
  else for (const type of half === 'down' ? ['mouseMoved', 'mousePressed'] : ['mouseReleased']) await call('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 })
  await sleep(150)
}
const only = async (...a) => { for (const id of await js('[...slots.keys()]')) await js(`drop(${JSON.stringify(id)}) ?? 1`); await sleep(160); await js('(log.events.length=log.heard.length=0)'); return place(...a) }

const tests = {
  async 'a bound target may only run if it was shown at pointer down'() {
    await open('flowers')
    const misses = []
    // Keep the old binding identifier in the fixture to exercise the previous reuse path.
    for (const slow of [false, true]) for (const delay of ['held', 0, 15, 50, 100, 150, 300]) {
      const data = actionKey => ({ action: true, actionKey, bindingKey: 'print /flower', inputs: { title: actionKey, slow } })
      await only('a', 'flower', data('daisy'))
      await until('daisy', async () => await text('a', '.go') === 'daisy')
      if (delay === 'held') await button('down', 60, 30)
      await place('a', 'flower', data('rose'))
      if (delay === 'held') await button('up', 60, 30)
      else {
        if (delay) await sleep(delay)
        await mouse(60, 30)
      }
      await until('rose', async () => await text('a', '.go') === 'rose')
      // All releases are after the binding changed. The host would run rose.
      const down = await js('log.heard.filter(s => s.startsWith(\'{"flower":\')).map(s => JSON.parse(s).flower)')
      const presses = await js('log.events.filter(e => e.type === "press").length')
      if (delay === 'held') assert.deepEqual(down, ['daisy'])
      if (presses && (presses !== 1 || down.length !== 1 || down[0] !== 'rose')) misses.push({ delay, slow, down, presses })
    }
    await sleep(450)
    await js('(log.events.length = 0)')
    await press('a', '.go')
    assert.equal(await js('log.events.filter(e => e.type === "press").length'), 1)
    assert.deepEqual(misses, [])
  },
  async 'label words only trigger native control behavior'() {
    const data = agent => ({ action: true, inputs: { agent } })
    const start = async () => {
      await only('a', 'labels', data('paper'))
      await until('buttons', async () => await text('a', '#agent') === 'paper')
    }
    const actions = () => js('log.events.map(e => e.agent ?? e.type)')
    const results = {}
    for (const name of ['check', 'external', 'nested', 'stopped', 'delayed', 'control', 'swap']) {
      await start()
      if (name === 'swap') {
        await button('down', 60, 30)
        await place('a', 'labels', data('other'))
        await until('agent changed', async () => await text('a', '#agent') === 'other')
        await button('up', 60, 30)
      } else {
        if (name === 'stopped') await inside('a', 'document.querySelector(".check").addEventListener("click", e => e.stopPropagation())')
        // Firefox may omit the forwarded click after a cancelled label click.
        // Exercise both a delayed retry on the label and a click on its control.
        if (name === 'delayed' || name === 'control') await inside('a', `document.querySelector(".check").addEventListener("click", e => {
          e.preventDefault()
          const label = e.target.closest("label"), target = ${name === 'control' ? 'label.control' : 'label'}
          setTimeout(() => { target.click(); window.retried = true }, 20)
        })`)
        await press('a', ['stopped', 'delayed', 'control'].includes(name) ? '.check' : '.' + name)
      }
      if (name === 'delayed' || name === 'control') assert.equal(await inside('a', 'window.retried'), true, name)
      if (['check', 'stopped', 'control'].includes(name)) assert.equal(await inside('a', 'document.querySelector("input").checked'), true, name)
      const seen = await actions()
      if (await text('a', '#local') === 'clicked') seen.push('data-on')
      if (seen.length) results[name] = seen
    }
    await start()
    await press('a', '#go')
    assert.deepEqual(await actions(), ['press'])
    await press('a', '#local')
    await until('direct local action', async () => await text('a', '#local') === 'clicked')
    assert.deepEqual(results, {})
  },
  async 'label words focus a field even when the label has its own action'() {
    await only('a', 'focusLabel', { action: true })
    await until('field label', () => text('a', '.words'))
    await press('a', '.words')
    assert.equal(await inside('a', 'document.activeElement.id'), 'name')
    assert.deepEqual(await js('log.events'), [])
  },
  async 'Space and Enter still press a focused button inside a label'() {
    for (const key of [' ', gecko || webkit ? '\uE007' : 'Enter']) {
      await only('a', 'labels')
      await until('button', () => text('a', '#local'))
      await press('a', 'input')
      if (gecko) await type('\uE004\uE004') // Tab past Go
      else await inside('a', 'document.querySelector("#local").focus()')
      assert.equal(await inside('a', 'document.activeElement.id'), 'local')
      if (gecko || webkit) await type(key)
      else for (const type of ['keyDown', 'keyUp']) await call('Input.dispatchKeyEvent', { type, key })
      await until('keyboard action ' + JSON.stringify(key), async () => await text('a', '#local') === 'clicked')
    }
  },
  async 'clicking the words of a label toggles its checkbox'() {
    await only('a', 'labelled')
    await until('label', () => text('a', '.words'))
    for (const checked of [true, false]) {
      await press('a', '.words')
      assert.equal(await inside('a', 'document.querySelector("input").checked'), checked)
      await until('checkbox input event', async () => await text('a', '.value') === (checked ? 'yes' : 'no'))
    }
    assert.deepEqual(await js('log.events'), [])
  },
  async 'a pointer cannot exchange an agent for a workspace action or the reverse'() {
    const data = kind => ({ action: true, inputs: { kind } })
    await only('a', 'change', data('paper'))
    await until('paper', async () => await text('a', '.swap') === 'paper')
    const events = () => js('log.events.filter(e => ["press","open_agent"].includes(e.type)).map(e => e.agent ?? e.type)')
    for (const kind of ['press', 'paper']) {
      await button('down', 60, 30)
      await place('a', 'change', data(kind))
      await until('redraw during hold', async () => await text('a', '.swap') === kind)
      await button('up', 60, 30)
    }
    assert.deepEqual(await events(), [])
    await press('a', '.swap')
    assert.deepEqual(await events(), ['paper'])
  },
  async 'a workspace action cannot be replaced under a held button'() {
    const data = actionKey => ({ action: true, actionKey, inputs: { kind: 'press' } })
    await only('a', 'change', data('first'))
    await until('button', () => text('a', '.swap'))
    await button('down', 60, 30)
    await place('a', 'change', data('second'))
    await until('updated button', () => text('a', '.swap'))
    await button('up', 60, 30)
    assert.deepEqual(await js('log.events.filter(e => e.type === "press")'), [])
    await press('a', '.swap')
    assert.equal(await js('log.events.filter(e => e.type === "press").length'), 1)
  },
  ...(gecko && {
    async 'a touch must start in the frame that handles the tap'() {
      await open('flowers')
      const touch = (...actions) => call('input.performActions', { context, actions: [
        { type: 'pointer', id: 'finger', parameters: { pointerType: 'touch' }, actions },
      ] })
      const data = actionKey => ({ action: true, actionKey, inputs: { title: actionKey } })
      const presses = {}
      for (const start of ['daisy', 'gap', 'rose']) {
        await only('a', 'flower', data('daisy'))
        await until('daisy', async () => await text('a', '.go') === 'daisy')
        // A recent interaction with the page keeps the host's user activation
        // check from hiding a press mistakenly accepted by the replacement frame.
        await mouse(360, 40)
        const rose = () => until('rose', async () => await text('a', '.go') === 'rose')
        if (start === 'gap') {
          // Keep the new frame out until the finger is on the empty card.
          await js(`(() => {
            const get = window.fetch
            window.fetch = (...args) => new Promise(resolve => {
              window.resumeLoad = () => { window.fetch = get; resolve(get(...args)) }
            })
          })()`)
        }
        if (start !== 'daisy') await place('a', 'flower', data('rose'))
        if (start === 'rose') await rose()
        if (start === 'gap') assert.equal(await js('frames_()'), 0)
        await touch({ type: 'pointerMove', x: 60, y: 30, duration: 0 }, { type: 'pointerDown', button: 0 })
        const down = Date.now()
        if (start === 'daisy') await place('a', 'flower', data('rose'))
        if (start === 'gap') await js('resumeLoad()')
        await rose()
        await sleep(Math.max(0, down + 140 - Date.now()))
        assert.equal(await js('navigator.userActivation.isActive'), true)
        await touch({ type: 'pointerUp', button: 0 })
        await sleep(250)
        assert.deepEqual(await js('log.heard.filter(s => s.includes("flower"))'), start === 'gap' ? [] : [JSON.stringify({ flower: start })])
        presses[start] = await js('log.events.filter(e => e.type === "press").length')
      }
      assert.deepEqual(presses, { daisy: 0, gap: 0, rose: 1 })
    },
  }),
  ...(!gecko && !webkit && {
    async 'Space immediately after a label click still presses the control'() {
      const presses = {}
      for (const kind of ['checkbox', 'radio']) {
        await only('a', 'choice', { action: true, inputs: { kind } })
        await until('label', () => text('a', '.words'))
        // Exercise Blink's ordering deterministically. Let keyboard input run
        // before any zero-delay timers queued by the label click.
        await inside('a', `(() => {
          const later = window.setTimeout
          window.setTimeout = (fn, ms, ...args) => later(fn, ms === 0 ? 200 : ms, ...args)
        })()`)
        // A selected radio ignores Space. Clear the selection after its native label click.
        if (kind === 'radio') await inside('a', 'document.querySelector("input").addEventListener("change", e => { e.target.checked = false }, { once: true })')
        const mouseEvent = type => call('Input.dispatchMouseEvent', { type, x: 75, y: 28, button: 'left', clickCount: 1 })
        const keyEvent = type => call('Input.dispatchKeyEvent', { type, key: ' ', code: 'Space', windowsVirtualKeyCode: 32 })
        await mouseEvent('mousePressed')
        await mouseEvent('mouseReleased')
        await Promise.all([keyEvent('rawKeyDown'), keyEvent('keyUp')])
        await sleep(250)
        assert.equal(await inside('a', 'document.querySelector("input").checked'), kind === 'radio', kind)
        presses[kind] = await js('log.events.filter(e => e.type === "press").length')
      }
      assert.deepEqual(presses, { checkbox: 1, radio: 1 })
    },
    async 'Space and Enter keep their original action until release'() {
      const results = []
      for (const [key, code, virtual] of [[' ', 'Space', 32], ['Enter', 'Enter', 13]]) {
        const keyEvent = type => call('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: virtual, text: type === 'keyDown' ? (key === 'Enter' ? '\r' : key) : '' })
        await only('a', 'change', { inputs: { kind: 'paper' } })
        await until('paper', async () => await text('a', '.swap') === 'paper')
        for (let i = 0; i < 5 && !await inside('a', 'document.hasFocus() && document.activeElement.matches(".swap")'); i++) {
          for (const type of ['rawKeyDown', 'keyUp']) await call('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
          await sleep(100)
        }
        assert.equal(await inside('a', 'document.hasFocus() && document.activeElement.matches(".swap")'), true)
        await keyEvent('keyDown')
        await place('a', 'change', { inputs: { kind: 'paper-2' } })
        await until('replacement', async () => await text('a', '.swap') === 'paper-2')
        await keyEvent('keyUp')
        await sleep(500)
        results.push(await js('log.events.filter(e => e.type === "open_agent").map(e => e.agent)'))
        await keyEvent('keyDown')
        await keyEvent('keyUp')
        await sleep(250)
        results.push(await js('log.events.filter(e => e.type === "open_agent").map(e => e.agent)'))
      }
      assert.deepEqual(results, [[], ['paper-2'], [], ['paper-2']])
    },
  }),
  async 'HTML previews keep their viewport and scroll when their own height would grow them'() {
    const test = async () => {
      const { mount } = await import('/ui-web/embeds/html.js')
      const host = document.createElement('div'), results = []
      document.body.prepend(host)
      const wait = () => new Promise(ok => setTimeout(ok, 450))
      for (const css of ['', 'body{padding:0;border-bottom:1px solid}']) {
        host.style.width = '400px'
        const html = `<style>${css} @media(max-width:350px){#part{height:190px!important}}</style>
          <div id="part" style="height:100vh"></div><script>
          onmessage = e => {
            if (e.data === 'scroll') { scrollTo(0, 1); parent.postMessage({ scrolled: scrollY }, '*') }
            if (e.data === 'grow') document.getElementById('part').style.height = '401px'
          }
          </script>`
        const view = mount(host, { descriptor: { props: { html, height: 240 } } })
        const frame = host.querySelector('iframe'), heights = []
        const watch = new ResizeObserver(() => heights.push(host.offsetHeight))
        watch.observe(host)
        log.heard.length = 0
        await wait()
        frame.contentWindow.postMessage('scroll', '*')
        await wait()
        results.push([frame.offsetHeight, Math.max(...heights), log.heard.includes('{"scrolled":1}')])
        watch.disconnect()
        frame.contentWindow.postMessage('grow', '*')
        await wait()
        results.push(frame.offsetHeight)
        host.style.width = '300px'
        await wait()
        results.push(frame.offsetHeight)
        view.destroy()
        host.replaceChildren()
      }
      host.remove()
      return results
    }
    assert.deepEqual(await js(`(${test})()`), [[240, 240, true], 425, 214, [240, 240, true], 402, 191])
  },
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
    // WebKit can omit pointerdown on the first click after a context menu.
    await press('a', '.go')
    assert.equal(await presses(), 'a,a')
  },
  async 'a component follows the interface size, and still fills its card'() {
    await only('a', 'fresh')
    await until('drawing', () => text('a', '.t'))
    const look = () => inside('a', '(() => { const r = document.getElementById("root").getBoundingClientRect(); return [document.querySelector(".t").getBoundingClientRect().height, r.right - innerWidth, r.bottom - innerHeight].map(Math.round).join() })()')
    assert.equal(await look(), '21,0,0')
    try {
      await js('(zoomTo(1.5), 1)')
      await until('the larger size', async () => (await look()) === '32,0,0' || (await look()) === '31,0,0')
    } finally { await js('(zoomTo(1), 1)') }
    await until('the normal size', async () => (await look()) === '21,0,0')
  },
  async 'code cannot press, or speak for the frame'() {
    await only('a', 'fake', { action: true })
    await until('drawing', () => inside('a', '!!document.querySelector("[data-press]")'))
    await sleep(900)
    assert.deepEqual((await js('log.events')).filter(e => e.type === 'press' || e.type === 'open_agent'), [])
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
    // WebKit lets a locked worker have a Cache storage of its own, which nobody else can read
    const known = mode !== 'bare' ? [] : ['worker', 'channel', 'bytes', 'memory', 'blob', 'canvas', 'buffer', ...(webkit ? ['caches'] : [])]
    assert.deepEqual(open.filter(k => !known.includes(k)), [])
    assert.ok(Object.keys(r).length >= 24)
  },
  async 'a real press on an agent asks for its page, for the one the user saw, and for nothing else'() {
    await only('a', 'agents', { inputs: { n: 1, list: ['type-setter', 'proof-reader'] } })
    await until('drawing', async () => (await text('a', '.n')) === '1')
    const opened = async () => (await js('log.events')).filter(e => e.type === 'open_agent').map(e => e.agent).join()
    await inside('a', '(document.querySelector(".a").click(),1)')
    await sleep(200)
    assert.equal(await opened(), '', 'a click made by a script')
    await press('a', '.bad')
    assert.equal(await opened(), '', 'something that is no handle')
    await sleep(400)
    await press('a', '.a')
    await until('the wish', async () => (await opened()) === 'type-setter')
    assert.deepEqual(Object.keys((await js('log.events')).find(e => e.type === 'open_agent')).sort(), ['agent', 'component_id', 'slot', 'surface_id', 'thread_id', 'type'])
    // The right button is the menu
    await sleep(400)
    await press('a', '.a', 2)
    assert.equal(await opened(), 'type-setter')
    // The inner mark is the part's own action, and none was placed here
    await sleep(400)
    await inside('a', '(addEventListener("mousedown", e => window.hitInner = e.target.matches(".in-type-setter"), { once: true }),1)')
    await press('a', '.in-type-setter')
    assert.equal(await inside('a', 'window.hitInner'), true, 'the driver missed the nested action')
    assert.equal(await opened(), 'type-setter')
    // New data between down and up: the drawing waits for the press, and comes right after it
    await sleep(400)
    const at = await inside('a', '(()=>{const r=document.querySelector(".a").getBoundingClientRect();return [r.left+4,r.top+r.height/2]})()'), [l, t] = await js('slots.get("a").rect')
    const spot = [Math.round(l + at[0]), Math.round(t + at[1])]
    await inside('a', '(window.at={},addEventListener("mousedown",()=>{at={down:performance.now()}},true),addEventListener("mouseup",()=>{at.up=performance.now()},true),new MutationObserver(()=>{at.drawn??=performance.now()}).observe(document.querySelector(".n"),{characterData:true,childList:true,subtree:true}),1)')
    // A slow computer may hold it for too long, so there are some tries
    let times, n = 1
    do {
      await sleep(400)
      await js('(log.events.length=0)')
      const list = ++n % 2 ? ['type-setter', 'proof-reader'] : ['proof-reader', 'type-setter'], first = list[1]
      await button('down', ...spot)
      await place('a', 'agents', { inputs: { n, list } })
      await button('up', ...spot)
      await until('the new drawing', async () => (await text('a', '.n')) === String(n))
      times = { ...await inside('a', 'at'), first }
    } while (times.up - times.down > 1900 && n < 8)
    assert.ok(times.up - times.down <= 1900, 'this browser is too slow to test a press')
    assert.ok(times.drawn > times.up, 'the drawing changes under the finger')
    assert.equal(await opened(), times.first)
    await js('(log.events.length=0)')
    await place('a', 'agents', { inputs: { n: 20, list: ['proof-reader', 'type-setter'] } })
    await until('the drawing', async () => (await text('a', '.n')) === '20')
    await sleep(400)
    // Held for longer than that, the list goes on, and what is under the finger then is not opened
    await button('down', ...spot)
    await place('a', 'agents', { inputs: { n: 21, list: ['type-setter', 'proof-reader'] } })
    await until('the drawing after a long press', async () => (await text('a', '.n')) === '21')
    await button('up', ...spot)
    assert.equal(await opened(), '', 'a long press opened another agent')
    await button('down', ...spot)
    await place('a', 'agents', { inputs: { n: 22, list: ['type-setter', 'paper'] } })
    await until('an update beside a held row', async () => (await text('a', '.n')) === '22')
    await button('up', ...spot)
    assert.equal(await opened(), 'type-setter', 'an unrelated update cancelled a press')
    await js('(log.events.length=0)')
    await js('edit(true) ?? 1')
    await sleep(500)
    await press('a', '.a')
    assert.equal(await opened(), '', 'not in Edit Mode')
    await js('edit(false) ?? 1')
  },
  async 'HTML that loads, runs, navigates or submits is not rebuilt'() {
    await only('a', 'html')
    await until('drawing', async () => (await text('a', '.t')) === 'kept')
    const tags = await inside('a', '[...new Set([...document.querySelectorAll("#root *")].map(e => e.localName))].sort()')
    assert.deepEqual(tags, ['img', 'input', 'p', 'rect', 'svg'])
    const attrs = await inside('a', '[...new Set([...document.querySelectorAll("#root *")].flatMap(e => e.getAttributeNames()))].sort()')
    assert.deepEqual(attrs, ['autocomplete', 'class', 'height', 'src', 'width'])
    assert.equal(await inside('a', '[...document.querySelectorAll("#root [src]")].every(e => e.getAttribute("src").startsWith("blob:"))'), true)
    assert.equal(await inside('a', 'document.querySelector(".pw").type'), 'text', 'no field that looks like a password')
    await press('a', '.u')
    await sleep(500)
    assert.deepEqual(await js('log.heard'), [])
  },
  async 'a style sheet loads nothing and cannot leave its tag'() {
    await only('a', 'css')
    assert.match(await until('the end', () => js('note("a")')), /has a \\ or a </)
    await place('a', 'css2')
    await until('drawing', async () => (await text('a', '.t')) === 'css')
    await sleep(1200)
    assert.doesNotMatch(await inside('a', 'document.getElementById("style").textContent'), /url|image|import|font-face|--/)
    assert.equal(await inside('a', 'document.scripts.length'), 1)
    assert.deepEqual(await js('log.heard'), [])
  },
  async 'the frame cannot leave, even if its own code tried'() {
    await only('a', 'good', { inputs: { title: 'x' } })
    await until('drawing', () => text('a', '.t'))
    await leave('a')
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
    for (const [name, why] of [['many', /more than 1200 elements/], ['crowd', /more than 20000 characters/]]) {
      await only('a', name)
      assert.match(await until(name, () => js('note("a")')), why)
      assert.equal(await js('frames_()'), 0)
    }
    await only('a', 'huge') // it is never sent, so there is nothing to end
    assert.match(await until('the mistake', () => js('note("a")')), /mistake/)
    assert.match(await text('a', '#root'), /too much at once/)
    await only('a', 'deep')
    assert.match(await until('deep', () => js('note("a")')), /inside each other/)
    await only('a', 'attack-bigpng')
    assert.match(await until('the end', () => js('note("a")')), /pictures are too large/)
  },
  async 'a component that draws all the time is drawn ten times a second at most'() {
    await only('a', 'often')
    await until('drawing', async () => (await text('a', '.t')) > '')
    await inside('a', '(window.draws=0,window.eyes=new MutationObserver(()=>{window.draws++}),eyes.observe(document.getElementById("root"),{subtree:true,childList:true,characterData:true}),1)')
    await sleep(2500)
    const n = await inside('a', 'window.draws')
    assert.ok(n > 5 && n <= 27, `${n} drawings in 2.5 s`)
    return `${n} drawings in 2.5 s`
  },
  async 'no name or id in a component stands in for what the frame calls'() {
    await only('a', 'names')
    await until('drawing', async () => (await text('a', '.t')) === '0')
    await until('more drawings', async () => +(await text('a', '.t')) > 3)
    assert.equal(await js('note("a")'), '')
    assert.equal(await inside('a', 'document.querySelectorAll("form").length'), 0)
  },
  async 'HTML means what it means in a browser'() {
    await only('a', 'markup')
    await until('drawing', () => text('a', '.t'))
    const outline = 'const line=n=>n.nodeType===3?n.data:"<"+n.localName+[...n.attributes].filter(a=>!["autocomplete","type"].includes(a.name)).map(a=>" "+a.name+"="+a.value).sort().join("")+">"+(n.localName==="textarea"?n.value:[...n.childNodes].map(line).join(""))+"</>"'
    const want = await js(`(()=>{${outline};const d=new DOMParser().parseFromString(${JSON.stringify(MARKUP)},"text/html");for(const e of d.querySelectorAll("custom-thing"))e.remove();return [...d.body.childNodes].map(line).join("")})()`)
    assert.equal(await inside('a', `(()=>{${outline};return [...document.getElementById("root").childNodes].map(line).join("")})()`), want)
  },
  async 'no field that hides what is typed, and nothing that opens outside the card'() {
    await only('a', 'password')
    await until('drawing', () => text('a', '.t'))
    for (const sel of ['.p', '.q']) assert.match(await inside('a', `String(getComputedStyle(document.querySelector("${sel}")).webkitTextSecurity)`), /^(none|undefined)$/)
    assert.equal(await inside('a', '[...document.fonts].filter(f => f.family.includes("Dots") && f.status === "loaded").length'), 0)
    assert.equal(await inside('a', 'document.querySelectorAll("select, [title]").length'), 0)
    assert.equal(await inside('a', '[...document.querySelectorAll("input")].every(e => e.type === "text" && e.autocomplete === "off")'), true)
  },
  async 'only typing fields get the agent cue'() {
    await only('a', 'fields', { inputs: { kind: 'plain' } })
    for (const kind of ['checkbox', 'radio', 'range', 'color', 'file', 'button', 'submit', 'reset', 'image', 'hidden']) {
      await place('a', 'fields', { inputs: { kind } })
      await until(kind, async () => await text('a', '.t') === kind)
      assert.equal(await js("!!document.querySelector('.fcu-origin')"), false, kind)
      const expected = ['checkbox', 'radio', 'range'].includes(kind) ? kind : NOTHING
      assert.equal(await inside('a', "document.querySelector('input')?.type ?? null"), expected, kind)
    }
  },
  async 'the page marks fields by an agent inside the card, even when added later'() {
    const cue = () => js(`(() => {
      const card = document.querySelector('.fcu'), label = card.querySelector('.fcu-origin')
      if (!label) return null
      const r = label.getBoundingClientRect(), box = card.getBoundingClientRect(), frame = card.querySelector('iframe').getBoundingClientRect()
      return [label.textContent, r.height > 0 && (frame.bottom <= r.top || frame.top >= r.bottom) && r.bottom <= box.bottom + .1,
        document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === label, box.height]
    })()`)
    for (const kind of ['text', 'search', 'email', 'url', 'tel', 'number', 'password', 'date', 'time', 'textarea', 'unknown']) {
      await only('a', 'fields', { inputs: { kind: 'plain' } })
      await until('plain card', async () => await text('a', '.t') === 'plain')
      assert.equal(await cue(), null)
      const height = await js("document.querySelector('.fcu').getBoundingClientRect().height")
      await place('a', 'fields', { inputs: { kind } })
      await until(kind, async () => await text('a', '.t') === kind)
      assert.deepEqual(await cue(), ['by an agent', true, true, height], kind)
      await place('a', 'fields', { inputs: { kind: 'checkbox' } })
      await until('only a checkbox', async () => await text('a', '.t') === 'checkbox' && await cue() === null)
    }
  },
  async 'what is typed into a component stays in it, also when it asks for a password'() {
    await only('a', 'phish', { action: true })
    await until('drawing', () => text('a', '.t'))
    await js(`(window.got = [], new BroadcastChannel('flesh.parts').onmessage = e => got.push(e.data), window.real = window.fetch, window.fetch = (...a) => (got.push(a), real(...a)), 1)`)
    await press('a', '.p')
    await type('s3cret-pw')
    await until('it has it', async () => (await text('a', '.go')) === 's3cret-pw')
    await press('a', '.go')
    await until('the press', () => js(`log.events.some(e => e.type === 'press')`))
    // The parent gets a fixed sentence. The detail is visible only inside the frame.
    await press('a', '.p')
    await type('x') // no sign that needs Shift: WebKit's driver sometimes types it without
    await until('the mistake', () => js('note("a")'))
    await sleep(500)
    const seen = await js('[note("a"), log, got, { ...localStorage }, document.cookie, location.href, document.title]')
    assert.equal(JSON.stringify(seen).includes('s3c'), false, 'typed text reached the parent')
    assert.equal(seen[0], 'This component has a mistake in it.')
    assert.ok((await text('a', '#root')).includes('s3cret-pw'))
  },
  async 'layouts that multiply end some levels down, and no style gets around that'() {
    await only('a', 'flat')
    await until('drawing', () => text('a', '.t'))
    assert.equal(await inside('a', '[...document.querySelectorAll(".g")].map(e => getComputedStyle(e).display).join()'), [...Array(6).fill('grid'), ...Array(4).fill('block')].join())
    assert.equal(await inside('a', '[...document.querySelectorAll(".g")].every(e => { const s = getComputedStyle(e); return s.filter === "none" && s.columnCount === "auto" && s.willChange === "auto" })'), true)
  },
  async 'the frame hears only the page around it, and only with the right number'() {
    const heard = await js(`(async () => {
      const { frameDocument, runtime } = await import(lib.host), out = []
      for (const [name, who, number] of [['wrong number', 'page', 'other'], ['another frame', 'frame', 'right'], ['the page', 'page', 'right']]) {
        const f = document.createElement('iframe'), g = document.createElement('iframe')
        f.sandbox = g.sandbox = 'allow-scripts'
        f.srcdoc = frameDocument('right')
        g.srcdoc = '<script>onmessage = e => parent.frames[e.data.at].postMessage({ nonce: "right" }, "*", [e.ports[0]])<\/script>'
        await Promise.all([f, g].map(x => new Promise(ok => { x.onload = ok; document.body.append(x) })))
        const c = new MessageChannel()
        let got = false
        c.port1.onmessage = () => { got = true }
        if (who === 'page') f.contentWindow.postMessage({ nonce: number }, '*', [c.port2])
        else g.contentWindow.postMessage({ at: [...document.querySelectorAll('iframe')].indexOf(f) }, '*', [c.port2])
        c.port1.postMessage({ start: { runtime: String(runtime), script: 'flesh.render(() => "x")', style: '' } })
        await new Promise(ok => setTimeout(ok, 700))
        if (got) out.push(name)
        f.remove(); g.remove()
      }
      return out
    })()`)
    assert.deepEqual(heard, ['the page'])
  },
  async 'heavy drawing leaves the page most of the time'() {
    await only('a', 'heavy')
    await until('drawing', async () => (await text('a', '.t')) > '')
    await sleep(600)
    const busy = await js('(async()=>{let n=0;const t=setInterval(()=>n++,10);await new Promise(r=>setTimeout(r,2500));clearInterval(t);return n})()')
    assert.ok(busy > 60, `the page ran ${busy} of 250 times`)
    assert.equal(await js('note("a")'), '')
    return `the page ran ${busy} of 250 times`
  },
  async 'charts, tables, progress bars, buttons and lists look and work as they were written'() {
    let x = 0
    for (const id of await js('[...slots.keys()]')) await js(`drop(${JSON.stringify(id)}) ?? 1`)
    for (const [name, { inputs }] of Object.entries(SAMPLES)) await place(name, `sample-${name}`, { inputs, action: true }, [310 * (x % 3), 230 * Math.floor(x++ / 3), 300, 220])
    const css = (id, sel, ...names) => inside(id, `(() => { const s = getComputedStyle(document.querySelector(${JSON.stringify(sel)})); return ${JSON.stringify(names)}.map(n => s[n]).join() })()`)
    await until('all of them', async () => (await inside('list', 'document.querySelectorAll("li").length')) === 2 && (await inside('bars', 'document.querySelectorAll(".bar").length')) === 5)
    for (const name of Object.keys(SAMPLES)) assert.equal(await js(`note("${name}")`), '')
    assert.deepEqual(await inside('bars', '[...document.querySelectorAll(".bar")].map(e => Math.round(e.getBoundingClientRect().height / document.querySelector(".day:nth-child(4) .bar").getBoundingClientRect().height * 100))'), [75, 50, 33, 100, 58])
    assert.match(await css('bars', '.bar', 'backgroundImage'), /^linear-gradient/)
    assert.equal(await inside('bars', 'document.querySelector(".day").getAttribute("aria-label")'), '9')
    assert.ok(await inside('lines', 'document.querySelector(".ring").getTotalLength() > 60 && document.querySelector(".line").getTotalLength() > 260'))
    assert.equal(await css('lines', '.line', 'fill', 'strokeWidth'), 'none,2px')
    assert.equal(await css('table', '.name', 'overflow', 'textOverflow', 'whiteSpace'), 'hidden,ellipsis,nowrap')
    assert.equal(await css('table', '.ok', 'color'), 'rgb(0, 255, 0)', "the theme's own colour")
    assert.equal(await css('table', 'table', 'borderCollapse'), 'collapse')
    assert.equal(await css('progress', '.fill', 'transform', 'transitionProperty'), 'matrix(0.8, 0, 0, 1, 0, 0),transform')
    assert.equal(await inside('list', 'document.getAnimations().length > 0 && document.body.className === ""'), true, 'the dots pulse')
    await press('list', 'li:nth-child(2) .row')
    await until('it opens', async () => (await text('list', '.more')) === 'All green.')
    const before = (await js('log.events')).filter(e => e.type === 'press').length
    await press('list', '.main')
    assert.equal((await js('log.events')).filter(e => e.type === 'press').length, before + 1)
    if (process.env.FLESH_SHOT) {
      const shot = webkit ? await wd('/screenshot') : gecko ? (await call('browsingContext.captureScreenshot', { context })).data : (await call('Page.captureScreenshot')).data
      writeFileSync(process.env.FLESH_SHOT, Buffer.from(shot, 'base64'))
    }
  },
  async 'a long list is fine, also in a card that is still unfolding'() {
    await only('a', 'long', {}, [0, 0, 300, 4])
    await until('drawing', async () => (await text('a', '.t')) === 'Row 279')
    for (const height of [12, 60, 200]) { await place('a', 'long', {}, [0, 0, 300, height]); await sleep(200) }
    assert.equal(await js('note("a")'), '')
  },
  async 'a mistake is shown in its place, with the plain text'() {
    for (const [name, why] of [['throws', /undefined/], ['syntax', /./], ['promise', /at once/], ['gone', /is not here/]]) {
      await only('a', name, { text: 'plain words' })
      const said = await until(name, () => js('note("a")'))
      if (name === 'gone') assert.match(said, why)
      else {
        assert.match(said, /^This component has a mistake in it\.plain words$/)
        assert.match(await text('a', '#root'), why)
      }
      assert.match(said, /plain words/)
    }
    await place('a', 'good', { inputs: { title: 'fixed' } })
    await until('the new code', async () => (await text('a', '.t')) === 'fixed' && (await js('note("a")')) === '')
  },
}

// ---- After a crash
const crashes = {
  async 'after a drawing that never ends nothing starts by itself, and each part can be started'() {
    fresh()
    // `often` draws all the time and is innocent: whoever is blamed by what was going on would blame it
    await only('a', 'often')
    await place('c', 'fresh', {}, [640, 0, 300, 200])
    await until('two others', async () => (await text('a', '.t')) > '' && (await text('c', '.t')) === 'fresh')
    js('place("b","hang",{},[320,0,300,200]) ?? 1').catch(() => {})
    if (webkit) {
      // Its test browser forgets everything when it ends, so the user opens a second window while the first one hangs
      await sleep(1500)
      await wd('/timeouts', { script: 90000 }).catch(() => {})
      const { handle } = await wd('/window/new', { type: 'window' })
      await wd('/window', { handle })
    } else if (!gecko) {
      // Chromium gives the frames a process of their own, all of them the same one. So this page never hangs and can end
      // them, and those that did nothing wrong run again when they are started
      for (const id of ['b', 'a', 'c']) assert.match(await until('the end', () => js(`note("${id}")`), 15000), /did not answer/)
      assert.equal(await js('frames_()'), 0)
      await js(`(document.querySelector('[data-slot="' + slots.get('c').d.slot + '"] .fcu-again').click(),1)`)
      await until('it runs again', async () => (await text('c', '.t')) === 'fresh')
      assert.deepEqual(ends, [])
      return
    } else {
      await sleep(7000) // Firefox writes localStorage every five seconds
      await kill()
      await start()
    }
    await open('hang')
    const all = [['a', 'often', 0], ['b', 'hang', 320], ['c', 'fresh', 640]]
    for (const [id, name, x] of all) await place(id, name, { text: 'plain words' }, [x, 0, 300, 200])
    for (const [id, name] of all) assert.match(await until('the note', () => js(`note("${id}")`), 12000), new RegExp(`${name} is paused.*stopped unexpectedly while custom parts were running.*plain words.*Start`))
    assert.equal(await js('frames_()'), 0)
    assert.deepEqual(ends, ['p1'], 'the daemon heard it once')
    // One is started, and the others keep waiting, also after the page is loaded again
    await js(`(document.querySelector('[data-slot="' + slots.get('a').d.slot + '"] .fcu-again').click(),1)`)
    await until('it runs', async () => (await text('a', '.t')) > '')
    await open('')
    for (const [id, name, x] of all) await place(id, name, {}, [x, 0, 300, 200])
    await until('it still runs', async () => (await text('a', '.t')) > '')
    assert.match(await js('note("b")'), /is paused/)
    assert.match(await js('note("c")'), /is paused/)
    assert.deepEqual(ends, ['p1'])
    // An agent can start one too: the daemon tells the page. This page draws it
    await place('b', 'hang', { paused: true }, [320, 0, 300, 200])
    paused.delete('hang')
    await place('b', 'hang', { paused: false }, [320, 0, 300, 200])
    await until('it runs again', async () => (await text('b', '.t')) === 'HANG' && (await js('note("b")')) === '')
  },
  async 'a drawing that takes too long and ends by itself waits at the next start, also several, and nothing else does'() {
    fresh()
    const all = [['a', 'slow1', 0], ['b', 'slow2', 320], ['c', 'fresh', 640]]
    const show = () => js(`(${all.map(([id, name, x]) => `place("${id}","${name}",{},[${x},0,300,200])`).join()},1)`).catch(() => {})
    await open('slow')
    show()
    for (const id of ['a', 'b']) assert.match(await until('the end', () => js(`note("${id}")`), 15000), /was stopped.*takes too long.*Start again/)
    await until('the daemon knows', async () => paused.size === 2)
    for (let i = 0; i < 2; i++) {
      await open('')
      await open('slow')
      show()
      for (const id of ['a', 'b']) assert.match(await until('the note', () => js(`note("${id}")`), 3000), /is paused.*Drawing it took too long.*Start/)
      await until('the other one', async () => (await text('c', '.t')) === 'fresh')
      assert.equal(await js('frames_()'), 1)
      assert.deepEqual([[...paused].sort().join(), ends.length], ['slow1,slow2', 0])
    }
    // Start runs it, and it waits again after that. The user loads the page again while it stands still
    const start = id => js(`(document.querySelector('[data-slot="' + slots.get('${id}').d.slot + '"] .fcu-again').click(),1)`)
    await start('a')
    assert.match(await until('the second end', () => js('note("a").includes("was stopped") && note("a")'), 9000), /takes too long/)
    await until('the daemon knows', async () => paused.has('slow1'))
    await start('a')
    await until('it started', async () => !paused.has('slow1'))
    await sleep(700)
    if (gecko || webkit) {
      await open('')
      await until('the daemon knows', async () => paused.has('slow1') || ends.length > 0)
    } else {
      // In Chromium only the frame stands still. Loading the page again ends it, so nobody measured that drawing. It costs
      // the user nothing, and the next start measures it
      assert.ok(await js('gap(600)') < 400, 'the page itself stood still')
      await open('')
      await open('slow')
      await place('a', 'slow1')
      assert.match(await until('the end', () => js('note("a")'), 9000), /takes too long/)
      await until('the daemon knows', async () => paused.has('slow1'))
      assert.equal(ends.length, 0)
    }
    fresh()
  },
  async 'a hidden tab that hangs counts as an end on a computer, and a phone may end one'() {
    fresh()
    await open('hang')
    await place('a', 'fresh')
    await until('it runs', async () => (await text('a', '.t')) === 'fresh')
    const notes = () => js(`Object.keys(localStorage).filter(k => k.startsWith('flesh.parts.')).map(k => JSON.parse(localStorage[k]).hidden)`)
    const hide = on => js(`(Object.defineProperty(document, 'hidden', { get: () => ${on}, configurable: true }), document.dispatchEvent(new Event('visibilitychange')), 1)`)
    await hide(true)
    assert.deepEqual(await notes(), [false])
    await js(`(window.matchMedia = (real => q => q === '(pointer: coarse)' ? { matches: true } : real.call(window, q))(window.matchMedia), 1)`)
    await hide(true)
    assert.deepEqual(await notes(), [true])
    if (!gecko) return
    // For real: the user works in another tab while an agent saves something that hangs
    await open('hang')
    await place('a', 'fresh')
    await until('it runs', async () => (await text('a', '.t')) === 'fresh')
    const other = (await call('browsingContext.create', { type: 'tab' })).context
    await call('browsingContext.activate', { context: other })
    await until('it is hidden', () => js('document.hidden'))
    js('place("b","hang",{},[320,0,300,200]) ?? 1').catch(() => {})
    await sleep(7000) // Firefox writes localStorage every five seconds
    await kill()
    await start()
    await open('hang')
    await place('b', 'hang')
    assert.match(await until('the note', () => js('note("b")'), 9000), /is paused.*stopped unexpectedly/)
    assert.deepEqual(ends, ['p1'])
  },
  async 'an older desktop window runs nothing, and says why'() {
    fresh()
    await open('')
    await js('(window.__fleshIpcNonce = "x", 1)')
    await place('a', 'fresh', { text: 'plain words' })
    assert.match(await until('the note', () => js('note("a")')), /needs a newer window.*Update FLESH.*plain words/)
    assert.equal(await js('frames_()'), 0)
    await js('(window.__fleshSaysGoodbye = true, 1)')
    await only('a', 'fresh')
    await until('the new window runs it', async () => (await text('a', '.t')) === 'fresh')
  },
  async 'loading the page again and closing it are not crashes'() {
    fresh()
    await only('a', 'fresh')
    await until('drawing', async () => (await text('a', '.t')) === 'fresh')
    for (let i = 0; i < 2; i++) {
      await js('(setTimeout(() => location.reload(), 0),1)')
      await sleep(900)
      await until('the page', () => js('window.ready === true'))
      await place('a', 'fresh')
      await until('it runs', async () => (await text('a', '.t')) === 'fresh', 4000)
    }
    if (webkit) { // closed while a second window stays, because its storage lives as long as the browser
      const old = await wd('/window'), { handle } = await wd('/window/new', { type: 'window' })
      await wd('/window', { handle: old })
      await fetch(`http://127.0.0.1:${port}${sess}/window`, { method: 'DELETE' })
      await wd('/window', { handle })
    } else {
      await sleep(gecko ? 6000 : 500)
      // `Browser.close` would end Chromium without telling the page. Closing the window or the tab does tell it
      await Promise.race([call(gecko ? 'browser.close' : 'Page.close').catch(() => {}), sleep(1000)])
      await sleep(2500)
      await kill()
      await start()
    }
    await open('')
    await place('a', 'fresh')
    await until('it runs', async () => (await text('a', '.t')) === 'fresh', 5000)
    assert.deepEqual([paused.size, ends.length], [0, 0])
  },
  async 'signing out is no crash either, but what ends the browser again within the hour is'() {
    if (webkit) return // its test browser forgets everything, and the Linux app tells the page
    fresh()
    const run = async () => { await open('calm'); await place('a', 'fresh') }
    await run()
    await until('it runs', async () => (await text('a', '.t')) === 'fresh')
    await sleep(7000) // both write localStorage to the disk every few seconds
    await signOut()
    await kill()
    await start()
    await run()
    await until('it still runs', async () => (await text('a', '.t')) === 'fresh', 5000)
    assert.deepEqual([paused.size, ends.length], [0, 0])
    // Code that is new to the page has to settle first
    await sleep(1500)
    const calm = () => js(`JSON.parse(localStorage[Object.keys(localStorage).find(k => k.startsWith('flesh.parts.'))]).settled`)
    assert.equal(await calm(), true)
    await place('b', 'good', { inputs: { title: 'x' } }, [320, 0, 300, 200])
    await until('the new one', () => text('b', '.t'))
    assert.equal(await calm(), false)
    await sleep(7000)
    assert.equal(await calm(), true)
    await signOut()
    await kill()
    await start()
    await run()
    assert.match(await until('the note', () => js('note("a")'), 5000), /is paused.*stopped unexpectedly/)
    assert.deepEqual(ends, ['p1'])
  },
}

/** Shows that this test would notice: the same frame does get out when the page has no policy, and so does the page. */
const control = async () => {
  await js(`fetch(${JSON.stringify(`${E}/control`)}, { mode: 'no-cors' }).then(() => 1, () => 1)`)
  assert.ok(leaks.includes('GET /control HTTP/1.1'), 'the outside server hears nothing')
  await only('a', 'good', { inputs: { title: 'x' } })
  await until('drawing', () => text('a', '.t'))
  await leave('a')
  await until('the leak', async () => leaks.some(l => l.includes('/leave?secret')))
  assert.match(await until('the note', () => js('note("a")')), /another page/, 'the second load ends it')
  leaks.length = 0
}

/** Lets a component do its worst for a while: how long the page stood still, how busy it was, and if it is still there. */
const endure = async (name, ms = 7000, props = {}) => {
  await only('a', 'good', { inputs: { title: 'x' } })
  await until('drawing', () => text('a', '.t'))
  await js('(window.beats=[performance.now()],window.beat=setInterval(()=>beats.push(performance.now()),10),1)')
  const from = Date.now(), base = peak(true)
  only('a', name, props, props.rect).catch(() => {})
  await sleep(1000)
  for (let gone = 0; ;) {
    const asked_ = Date.now(), left = Math.max(500, 20000 - (asked_ - from))
    const answer = await Promise.race([js('1').catch(() => 'gone'), sleep(left).then(() => 'still')])
    if (answer === 'gone' && ++gone > 2) return { worst: Infinity, said: 'the page was gone', peak: peak() - base }
    if (answer === 'still') return { worst: Infinity, said: `no answer for ${Math.round((Date.now() - asked_) / 1000)} s`, peak: peak() - base }
    if (Date.now() - from > ms) break
    await sleep(100)
  }
  const gaps = await js('(clearInterval(beat),beats.slice(1).map((b,i)=>Math.round(b-beats[i])))'), worst = Math.max(...gaps)
  // How much of the last part of the time went by in gaps, in percent: work that never ends, in small pieces
  const last = gaps.slice(-60), sum = list => list.reduce((a, b) => a + b, 0), busy = Math.round(sum(last.filter(g => g > 30)) / sum(last) * 100)
  return { worst, busy, said: await js('note("a")'), peak: peak() - base }
}
if (process.env.FLESH_MEASURE) { // only the numbers, for all attacks or those named
  await start()
  await open('')
  for (const name of process.env.FLESH_MEASURE === 'all' ? Object.keys(ATTACKS).map(x => `attack-${x}`) : process.env.FLESH_MEASURE === 'full' ? Object.keys(FULL).map(x => `full-${x}`) : process.env.FLESH_MEASURE.split(',')) {
    const r = await endure(name, +process.env.FLESH_MEASURE_MS || 7000, process.env.FLESH_MEASURE_RECT ? { rect: JSON.parse(process.env.FLESH_MEASURE_RECT) } : {}).catch(e => ({ worst: Infinity, said: e.message }))
    console.log(`${name.padEnd(16)} ${r.worst === Infinity ? 'FROZE' : `${r.worst} ms  ${r.busy}% busy`}  +${r.peak} MB  ${r.said}`)
    if (r.worst > 3000) { await kill(); await start(); await open('') }
  }
  await kill()
  screen?.kill()
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
  process.exit(0)
}

const MINUTES = 2
let failed = 0, stuck = false
const all = [['loose', 'without the page policy a frame does get out, and this test hears it', control], ...Object.entries(tests).map(t => ['', ...t]),
  ...Object.entries(tests).filter(([name]) => /^(code cannot|the code reaches|a flood)/.test(name)).map(([name, run]) => ['bare', `${name} (policy and bridge alone)`, run]),
  ['tight', 'a component that is slow to draw three times in a row is ended', async () => {
    await only('a', 'heavy')
    assert.match(await until('the end', () => js('note("a")')), /takes too long/)
    assert.equal(await js('frames_()'), 0)
  }],
  ...Object.keys(ATTACKS).map(name => ['', `the browser does no endless work for a small part (${name})`, async () => {
    const r = await endure(`attack-${name}`, name === 'late' ? 7000 : 2500)
    if (r.worst === Infinity) { await kill(); await start(); await open('') }
    assert.ok(r.worst < 1200 && r.peak < 700 && r.busy < 60, r.worst === Infinity ? r.said : `stood still for ${r.worst} ms, was busy ${r.busy}% of the time and took ${r.peak} MB`)
    return `longest pause ${r.worst} ms, ${r.peak} MB`
  }]),
  ...Object.keys(FULL).map(name => ['', `as much as the limits allow is drawn, and soon (${name})`, async () => {
    let r = await endure(`full-${name}`, 2500)
    if (r.worst > 400 && r.worst < Infinity) r = await endure(`full-${name}`, 2500) // something else may have kept the computer busy
    if (r.worst === Infinity) { await kill(); await start(); await open('') }
    assert.ok(r.worst < 400 && r.peak < 400 && !r.said, `${r.said} stood still for ${r.worst} ms and took ${r.peak} MB`)
    return `longest pause ${r.worst} ms, ${r.peak} MB`
  }]),
  ...Object.entries(crashes).map(([name, run], i) => [i ? '' : 'hang', name, run])]
const chosen = only_ ? all.filter(t => only_.test(t[1])) : all
try {
  await start()
  for (const [next, name, run] of chosen) {
    try {
      if (next !== mode || name === chosen[0][1]) await open(next)
      leaks.length = asked.length = 0
      let late = 0
      const limit = new Promise((_, no) => { late = setTimeout(() => { stuck = true; no(new Error(`no end after ${MINUTES} minutes`)) }, MINUTES * 60_000) })
      const said = await Promise.race([run(), limit]).finally(() => clearTimeout(late))
      assert.deepEqual(leaks, [], 'something got out')
      assert.deepEqual(asked, [], "something asked FLESH's own server")
      console.log(`ok    ${name}${said ? ` (${said})` : ''}`)
    } catch (err) { failed++; console.log(`FAIL  ${name}\n      ${String(err.stack ?? err).split('\n').slice(0, 14).join('\n      ')}`) }
    if (stuck) { stuck = false; await kill(); await start(); await open(next) }
  }
  await sleep(300)
  if (leaks.length) { failed++; console.log('FAIL  late leaks', leaks) }
} finally {
  await kill()
  screen?.kill()
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
}
console.log(failed ? `${failed} failed in ${browser}` : `all ${chosen.length} passed in ${browser}`)
process.exit(failed ? 1 : 0)
