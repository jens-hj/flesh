#!/usr/bin/env node
// Headless tests for the browser engines in apps/web/ui-web (events, attention, embeds, fleet) and sw.js. No dependencies:
// a small DOM stand-in covers what the modules use. Run: node scripts/test-web-engines.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { promisify } from 'node:util'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const DIR = new URL('../apps/web/ui-web/', import.meta.url)
const RENDERERS = ['diff', 'file', 'html', 'chart', 'table', 'image', 'terminal', 'component']
const JS = ['icons.js', 'events.js', 'attention.js', 'embeds.js', 'fleet.js', 'feedback.js', 'attachments.js', 'fresh.js', 'tooltip.js', 'drafts.js', 'toasts.js', ...RENDERERS.map(x => `embeds/${x}.js`), 'embeds/component_frame.js', 'embeds/component_rules.js']
const CSS = ['embeds.css', 'fleet.css', 'feedback.css']
const read = file => readFileSync(new URL(file, DIR), 'utf8')
/** The stylesheet as it is at this interface size, with plain lengths. */
const cssAt = (css, scale = 1) => css.replace(/(-?[\d.]+)px \* var\(--ui-scale, 1\)/g, (_, v) => `${Number((v * scale).toFixed(4))}px`).replace(/calc\((-?[\d.]+px)\)/g, '$1')

// ---------------------------------------------------------------------------------- DOM stand-in
let layoutReads = 0
const compound = (node, sel) => {
  const parts = sel.trim().match(/^[a-z]+|\.[\w-]+|\[[^\]]+\]|:[\w-]+/gi) ?? []
  return node.nodeType === 1 && parts.length > 0 && parts.every(p => {
    if (p[0] === '.') return node.classList.contains(p.slice(1))
    if (p[0] === ':') return false
    if (p[0] !== '[') return node.localName === p.toLowerCase()
    const [, k, v] = /^\[([\w-]+)(?:="(.*)")?\]$/.exec(p)
    return node.hasAttribute(k) && (v === undefined || node.getAttribute(k) === v)
  })
}
class Node extends EventTarget {
  childNodes = []
  parentNode = null
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null }
  appendChild(n) { return this.insertBefore(n, null) }
  insertBefore(n, ref) {
    if (n.nodeType === 11) { for (const kid of [...n.childNodes]) this.insertBefore(kid, ref); return n }
    n.remove()
    const at = ref ? this.childNodes.indexOf(ref) : this.childNodes.length
    assert.ok(at >= 0, 'insertBefore: reference is not a child')
    this.childNodes.splice(at, 0, n)
    n.parentNode = this
    return n
  }
  remove() {
    if (!this.parentNode) return
    this.parentNode.childNodes.splice(this.parentNode.childNodes.indexOf(this), 1)
    this.parentNode = null
  }
  contains(n) { for (; n; n = n.parentNode) if (n === this) return true; return false }
  get textContent() { return this.childNodes.map(n => n.textContent).join('') }
  set textContent(v) { this.replaceChildren(...(v === '' ? [] : [new Text(v)])) }
  append(...kids) { for (const k of kids) this.appendChild(typeof k === 'object' ? k : new Text(k)) }
  replaceChildren(...kids) {
    for (const n of [...this.childNodes]) n.remove()
    for (const k of kids) assert.ok(!Array.isArray(k), 'replaceChildren was given an array')
    this.append(...kids)
  }
  /** Dispatch with bubbling; EventTarget alone does not walk parents. */
  fire(type, init = {}) {
    const e = new Event(type, { cancelable: true })
    let stopped = false
    e.stopPropagation = () => { stopped = true }
    Object.defineProperty(e, 'target', { value: this })
    for (const [k, v] of Object.entries({ button: 0, buttons: 0, key: '', ...init })) Object.defineProperty(e, k, { value: v })
    for (let n = this; n && !stopped; n = n.parentNode) n.deliver?.(e)
    return Object.assign(e, { stopped })
  }
  listeners = {}
  addEventListener(type, fn) { (this.listeners[type] ??= new Set()).add(fn) }
  removeEventListener(type, fn) { this.listeners[type]?.delete(fn) }
  deliver(e) { for (const fn of [...this.listeners[e.type] ?? []]) fn.call(this, e) }
}
class Text extends Node {
  nodeType = 3
  constructor(v) { super(); this.data = String(v) }
  get textContent() { return this.data }
}
class Fragment extends Node { nodeType = 11 }
class Style {
  map = new Map()
  setProperty(k, v) { this.map.set(k, String(v)) }
  removeProperty(k) { this.map.delete(k) }
  getPropertyValue(k) { return this.map.get(k) ?? '' }
}
class Element extends Node {
  nodeType = 1
  attrs = new Map()
  style = new Style()
  value = ''
  constructor(tag) { super(); this.localName = tag.toLowerCase() }
  get children() { return this.childNodes.filter(n => n.nodeType === 1) }
  getAttribute(k) { return this.attrs.get(k) ?? null }
  setAttribute(k, v) { this.attrs.set(k, String(v)) }
  removeAttribute(k) { this.attrs.delete(k) }
  hasAttribute(k) { return this.attrs.has(k) }
  toggleAttribute(k, on) { if (on) this.setAttribute(k, ''); else this.removeAttribute(k) }
  get className() { return this.getAttribute('class') ?? '' }
  set className(v) { this.setAttribute('class', v) }
  get classList() {
    const list = () => this.className.split(/\s+/).filter(Boolean)
    return {
      contains: c => list().includes(c),
      add: (...c) => { this.className = [...new Set([...list(), ...c])].join(' ') },
      remove: (...c) => { this.className = list().filter(x => !c.includes(x)).join(' ') },
      toggle(c, on = !list().includes(c)) { if (on) this.add(c); else this.remove(c); return on },
    }
  }
  get dataset() {
    const name = k => `data-${k.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}`
    return new Proxy({}, {
      get: (_, k) => this.attrs.get(name(k)),
      set: (_, k, v) => { this.setAttribute(name(k), v); return true },
    })
  }
  matches(sel) { return sel.split(',').some(x => compound(this, x)) }
  closest(sel) { for (let n = this; n; n = n.parentNode) if (n.nodeType === 1 && n.matches(sel)) return n; return null }
  querySelectorAll(sel) { return this.children.flatMap(n => [...(n.matches(sel) ? [n] : []), ...n.querySelectorAll(sel)]) }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null }
  getBoundingClientRect() { layoutReads++; return { left: 0, top: 0, width: 0, height: 0 } }
  focus() { document.activeElement = this }
  getContext() {
    const log = this.painted ??= []
    return new Proxy({}, {
      get: (t, k) => (k in t ? t[k] : k === 'measureText' ? s => ({ width: s.length * 8 }) : /^create\w+Gradient$/.test(k) ? () => ({ addColorStop() {} }) : (...a) => { log.push([k, ...a]) }),
      set: (t, k, v) => { t[k] = v; return true },
    })
  }
}
for (const k of ['offsetWidth', 'offsetHeight', 'clientWidth', 'clientHeight', 'scrollWidth', 'scrollHeight', 'scrollTop', 'scrollLeft']) {
  Object.defineProperty(Element.prototype, k, { get() { layoutReads++; return this[`_${k}`] ?? 0 }, set(v) { this[`_${k}`] = v } })
}
const frames = []
Object.assign(globalThis, {
  document: Object.assign(new Node(), {
    createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag),
    createTextNode: t => new Text(t), createDocumentFragment: () => new Fragment(),
    documentElement: new Element('html'), body: new Element('body'), activeElement: null, visibilityState: 'visible',
  }),
  getComputedStyle: el => { layoutReads++; return { overflowY: el._overflow ?? 'visible', overflowX: 'visible', getPropertyValue: () => '' } },
  requestAnimationFrame: fn => frames.push(fn), cancelAnimationFrame() {},
  addEventListener() {}, removeEventListener() {},
})
const paintFrames = () => { for (const fn of frames.splice(0)) fn() }
const tick = () => new Promise(r => setImmediate(r))
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await tick() }

const icons = await import(new URL('icons.js', DIR))
const ev = await import(new URL('events.js', DIR))
const at = await import(new URL('attention.js', DIR))
const em = await import(new URL('embeds.js', DIR))
const fl = await import(new URL('fleet.js', DIR))
const { changedRange, renderLiveMarkdown, isPromptLabel } = await import(new URL('md_editor.js', DIR))
const { createModifierTracker } = await import(new URL('modifiers.js', DIR))
const R = Object.fromEntries(await Promise.all(RENDERERS.map(async x => [x, await import(new URL(`embeds/${x}.js`, DIR))])))

// ---------------------------------------------------------------------------------------- static
test('every engine file passes node --check', async () => {
  const run = promisify(execFile)
  await Promise.all(JS.map(f => run(process.execPath, ['--check', fileURLToPath(new URL(f, DIR))])))
})

test('engines load nothing from another origin', () => {
  for (const f of [...JS, ...CSS]) {
    const urls = (read(f).match(/https?:\/\/[^\s'"`)]+/g) ?? []).filter(u => u !== 'http://www.w3.org/2000/svg')
    // The feedback link opens only on request. The page never fetches it.
    assert.deepEqual(urls, f === 'feedback.js' ? ['https://github.com/jens-hj/flesh/issues'] : [], f)
    for (const [, from] of read(f).matchAll(/^import .* from '([^']+)'/gm)) assert.match(from, /^\.\.?\//, f)
  }
})

const splitTop = text => text.split(/,(?![^(]*\))/)
const shadowBlurs = css => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(?:^|[\s;{])(box-shadow|text-shadow)\s*:\s*([^;}]+)/g)]
  .flatMap(([, prop, value]) => splitTop(value).map(x => {
    const lengths = x.replace(/[a-z-]+\([^)]*\)/gi, ' ').match(/-?\d*\.?\d+(?:px|em|rem)?(?=\s|$)/g) ?? []
    return { prop, value: x.trim(), blur: Number.parseFloat(lengths[2] ?? '0') }
  }))
test('CSS shadows are hard-edged: 0px blur, no blurred drop-shadow', () => {
  assert.equal(shadowBlurs('a{box-shadow: 0 4px 12px rgba(0,0,0,.3)}')[0].blur, 12, 'the check itself must catch a blur')
  for (const f of CSS) {
    const css = cssAt(read(f)), shadows = shadowBlurs(css)
    if (f !== 'feedback.css') assert.ok(shadows.length > 0, `${f} has shadows to check`) // it sits flat in the sidebar
    for (const x of shadows) assert.equal(x.blur, 0, `${f}: ${x.prop}: ${x.value}`)
    assert.doesNotMatch(css, /drop-shadow|[^-]blur\(/, f)
  }
  for (const f of JS) assert.doesNotMatch(read(f), /shadowBlur|boxShadow/, f)
})

const block = (css, selector) => {
  const at = css.indexOf(`${selector} {`)
  assert.ok(at >= 0, `missing block ${selector}`)
  return Object.fromEntries([...css.slice(at, css.indexOf('}', at)).matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(m => [m[1], m[2]]))
}
const lum = hex => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
const THEMES = {
  'dark-flesh': ':root', 'light-flesh': 'html[data-theme="light"]',
  'dark-business': 'html[data-style="business"]', 'light-business': 'html[data-theme="light"][data-style="business"]',
}
test('all four themes define the same tokens; code and terminal colours reach 4.5:1', () => {
  const css = read('embeds.css'), names = Object.keys(block(css, ':root')).sort()
  const term = read('embeds/terminal.js')
  const low = []
  for (const [theme, selector] of Object.entries(THEMES)) {
    const t = block(css, selector)
    assert.deepEqual(Object.keys(t).sort(), names, theme)
    for (const k of names.filter(n => n.startsWith('--tk-') || n === '--fe-del-fg')) {
      const c = contrast(t[k], t['--fe-code'])
      if (c < 4.5) low.push(`${theme} ${k} ${c.toFixed(2)}`)
    }
    const ansi = new RegExp(`'${theme}': \\[([^\\]]+)\\]`).exec(term)[1].match(/#[0-9a-f]{6}/g)
    assert.equal(ansi.length, 16)
    ansi.forEach((hex, i) => {
      const c = contrast(hex, t['--fe-code'])
      if (i !== 0 && i !== 8 && c < 4.5) low.push(`${theme} ansi${i} ${hex} ${c.toFixed(2)}`)
    })
  }
  assert.deepEqual(low, [])
})

test('icons use the shared stroke widths and valid paths', () => {
  for (const [kind, d] of Object.entries(icons.ICONS)) {
    const svg = icons.icon(kind)
    assert.equal(svg.getAttribute('stroke-width'), '1.35')
    assert.equal(icons.icon(kind, 12).getAttribute('stroke-width'), '1.25')
    assert.ok(d.length > 0 && !/NaN|undefined/.test(d), kind)
  }
})

// ---------------------------------------------------------------------------------------- events
test('SSE parser survives any chunk split, CRLF and multi-line data', () => {
  const wire = ': hb\n\nid: 7\nevent: note\ndata: {"a":\ndata: 1}\n\r\ndata:x\r\n\r\ndata: é\n\n'
  const want = [{ id: '7', event: 'note', data: '{"a":\n1}' }, { id: '7', event: 'message', data: 'x' }, { id: '7', event: 'message', data: 'é' }]
  for (let size = 1; size <= wire.length; size++) {
    const got = []
    const p = ev.createSseParser(f => got.push(f))
    for (let i = 0; i < wire.length; i += size) p.push(wire.slice(i, i + size))
    assert.deepEqual(got, want, `chunk size ${size}`)
  }
})

test('backoff stays inside 0.5-15 s', () => {
  for (let a = 0; a < 40; a++) for (const r of [0, 0.5, 0.999]) {
    const d = ev.backoffDelay(a, () => r)
    assert.ok(d >= 500 && d <= 15000, `attempt ${a}: ${d}`)
  }
})

/** Fake daemon: `routes[path]` answers JSON routes, `/api/events` opens a stream the test writes to. */
function daemon(routes = {}) {
  const calls = [], streams = [], timers = new Map()
  let nextTimer = 1
  const json = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) })
  const apiFetch = async (url, opts = {}) => {
    calls.push(url)
    const { pathname, searchParams } = new URL(url, 'http://x')
    if (routes[pathname]) { const out = await routes[pathname](searchParams, calls.filter(c => c.startsWith(pathname)).length); if (out) return json(...out) }
    if (pathname !== '/api/events') return json(404, {})
    let ctl
    const body = new ReadableStream({ start(c) { ctl = c } })
    opts.signal.addEventListener('abort', () => { try { ctl.error(new Error('aborted')) } catch {} })
    const enc = new TextEncoder()
    streams.push({
      opts, raw: bytes => ctl.enqueue(bytes), close: () => ctl.close(),
      send: (type, seq, d = {}, more = {}) => ctl.enqueue(enc.encode(`id: ${seq}\nevent: ${type}\ndata: ${JSON.stringify({ v: 1, epoch: 'E1', seq, prev_seq: seq - 1, type, d, ...more })}\n\n`)),
    })
    return { ok: true, status: 200, body }
  }
  const env = {
    setTimeout: (fn, ms) => { timers.set(nextTimer, { fn, ms }); return nextTimer++ }, clearTimeout: t => timers.delete(t),
    random: () => 0, now: () => 0, document: null, window: null,
  }
  const elapse = max => { for (const [id, t] of [...timers]) if (t.ms <= max) { timers.delete(id); t.fn() } }
  const log = { events: [], snapshots: [], resyncs: [], status: [] }
  const make = opts => ev.createEventStream({
    apiFetch, env, onEvent: e => log.events.push(e), onSnapshot: s => log.snapshots.push(s),
    onResync: r => log.resyncs.push(r), onStatus: s => log.status.push(s), ...opts,
  })
  const seqs = () => log.events.filter(e => e.type !== 'hello' && !e.eph).map(e => e.seq)
  return { calls, streams, log, make, seqs, elapse, env }
}
const boot = head => () => [200, { epoch: 'E1', head_seq: head, snapshot: {} }]
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i)
const durable = seq => ({ epoch: 'E1', seq, prev_seq: seq - 1, type: 'message_final', d: {} })

/** A daemon whose worker takes the only queued message, seen through a client that shows `shown.queue`. */
function queueClient() {
  const server = { queue: ['msg'], is_running: false }, shown = { queue: [] }
  let rpcs = 0, release = () => {}
  const applied = [], loads = []
  const request = ev.createRefresher({
    version: () => rpcs,
    load: () => { const snap = structuredClone(server); return new Promise(ok => { loads.push(() => ok(snap)); release = loads.at(-1) }) },
    apply: (snap, mode) => { applied.push(mode.full); Object.assign(shown, snap) },
  })
  return {
    shown, applied, loads, request, land: async () => { release(); await settle() },
    claim() { Object.assign(server, { queue: [], is_running: true }) },
    startRpc() { rpcs++; const reply = structuredClone(server); return () => { Object.assign(shown, reply); rpcs++; request() } },
  }
}

test('a started message leaves the queue whether the event or the send reply lands first', async () => {
  for (const eventFirst of [true, false]) {
    const c = queueClient()
    const reply = c.startRpc()
    if (eventFirst) { c.claim(); c.request(); reply() } else { reply(); c.claim(); c.request() }
    assert.deepEqual(c.shown.queue, ['msg'], 'the reply still lists the message')
    for (let i = 0; i < 4; i++) await c.land()
    assert.deepEqual(c.shown, { queue: [], is_running: true }, `eventFirst ${eventFirst}`)
  }
})

test('the composer shows an attachment reference as a short label', () => {
  const plain = html => html.replace(/<span class="fmd-hide">.*?<\/span>/g, '').replace(/<[^>]+>/g, '')
  for (const [text, label] of [['[IMG #8] look', 'IMG #8 look'], ['see [FILE #12]', 'see FILE #12'], ['why [QTE #3]?', 'why QTE #3?']]) {
    const html = renderLiveMarkdown(text)
    assert.ok(html.includes('fmd-tok-rose'))
    assert.ok(plain(html).startsWith(label), plain(html))
    assert.ok(html.replace(/<[^>]+>/g, '').startsWith(text), 'the overlay keeps every character of the text')
  }
  assert.ok(!renderLiveMarkdown('[IMG 8] [x]').includes('fmd-tok-rose'))
})

test('a change by the app replaces only the part of the text that differs', () => {
  for (const [from, to] of [['why [QTE #1] now', 'why now'], ['[QTE #1] a [QTE #1]', 'a'], ['same', 'same'], ['', 'x'], ['aaa', 'aa']]) {
    const [start, end, text] = changedRange(from, to)
    assert.equal(from.slice(0, start) + text + from.slice(end), to)
    assert.ok(start <= end && end <= from.length)
  }
  const [start, end, text] = changedRange('why [QTE #1] now', 'why now')
  assert.deepEqual([end - start, text], [9, ''])
})

test('the composer is found under every text it can show while empty', () => {
  const app = readFileSync(new URL('../pkg/ui/app.blood', import.meta.url), 'utf8')
  const phone = readFileSync(new URL('../pkg/ui/phone.blood', import.meta.url), 'utf8')
  const block = /let ph = if is_mobile[\s\S]*?\n {24}}\n/.exec(app)?.[0], hints = /fn phone_hint\([\s\S]*?\n}\n/.exec(phone)?.[0]
  const labels = [...(block ?? '').matchAll(/^\s+"(.+)"$/gm), ...(hints ?? '').matchAll(/(?:return|long =|else {) "(.+?)"(?= }|$)/gm)].map(m => m[1])
  assert.equal(labels.length, 7)
  for (const label of labels) assert.ok(isPromptLabel(label), label)
  assert.ok(!isPromptLabel('Search projects...') && !isPromptLabel(undefined))
})

test('Ctrl/Cmd is held from its keydown to its keyup, whatever the event flags say', () => {
  const m = createModifierTracker()
  const after = (type, key, flags = {}) => { m.sync({ type, key, ctrlKey: false, metaKey: false, ...flags }); return m.held }
  // Firefox on Wayland: a modifier's own events carry the state from before the event
  for (const [key, flag] of [['Control', 'ctrlKey'], ['Meta', 'metaKey']]) {
    assert.equal(after('keydown', key), true)
    assert.equal(after('keydown', key, { [flag]: true }), true) // key repeat
    assert.equal(after('keydown', 'Enter', { [flag]: true }), true)
    assert.equal(after('keyup', key, { [flag]: true }), false)
    // Everywhere else
    assert.equal(after('keydown', key, { [flag]: true }), true)
    assert.equal(after('keyup', key), false)
  }
  // A keyup lost to another window is corrected by the next event
  after('keydown', 'Control')
  assert.equal(after('pointermove', undefined), false)
  after('keydown', 'Control')
  m.reset()
  assert.equal(m.held, false)
})

test('refresher runs one fetch at a time, keeps a full request and recovers from errors', async () => {
  const c = queueClient()
  c.request(); c.request({ full: true }); c.request()
  assert.equal(c.loads.length, 1)
  await c.land()
  await c.land()
  await c.land()
  assert.equal(c.loads.length, 2, 'requests during a fetch cause one more')
  assert.ok(c.applied.includes(true), 'the full request is not downgraded')
})

test('refresher retries a failed or hung fetch without a new request', async () => {
  const { env, elapse } = daemon()
  const answers = [() => Promise.reject(new Error('offline')), () => new Promise(() => {}), () => Promise.resolve(1)]
  const seen = []
  const request = ev.createRefresher({ env, version: () => 0, load: () => answers.shift()(), apply: (s, m) => seen.push([s, m.full]) })
  request({ full: true })
  for (let i = 0; i < 4; i++) { await settle(); elapse(60_000) }
  await settle()
  assert.deepEqual(seen, [[1, true]])
  // A daemon that stays away does not wedge it
  let up = false
  const down = ev.createRefresher({ env, version: () => 0, load: async () => { if (!up) throw new Error('down'); return 2 }, apply: s => seen.push(s) })
  down()
  for (let i = 0; i < 12; i++) { await settle(); elapse(60_000) }
  up = true
  down()
  await settle()
  assert.equal(seen.at(-1), 2)
})

test('a nudge from the daemon is no event, and a reply passes in order', async () => {
  const dm = daemon({ '/api/bootstrap': boot(10) })
  dm.make().start()
  await settle()
  const [st] = dm.streams
  st.send('hello', 10, { head_seq: 10 })
  st.send('reply', 10, { logs: ['All done.'] }, { eph: true, run_id: 'r1' })
  st.raw(new TextEncoder().encode('event: nudge\ndata: \n\n'))
  st.send('a2ui_delta', 11)
  await settle()
  assert.deepEqual(dm.log.events.map(e => e.type), ['hello', 'reply', 'a2ui_delta'])
  assert.equal(dm.log.resyncs.length, 0)
})

test('late text of a finished run is dropped, text of the next run is not', async () => {
  const dm = daemon({ '/api/bootstrap': boot(10) })
  dm.make().start()
  await settle()
  const [st] = dm.streams
  const text = (run_id, seq) => st.send('stream_delta', seq, { text: run_id }, { eph: true, run_id })
  st.send('hello', 10, { head_seq: 10 })
  text('r1', 10)
  st.send('thread_update', 11, { thread: { status: 'running' } }, { run_id: 'r1' })
  text('r1', 11)
  st.send('thread_update', 12, { thread: { status: 'idle' } }, { run_id: 'r1' })
  text('r1', 12)
  text('r2', 12)
  await settle()
  assert.deepEqual(dm.log.events.filter(e => e.eph).map(e => e.d.text), ['r1', 'r1', 'r2'])
})

test('a replay that never answers is given up and dialled again', async () => {
  const dm = daemon({
    '/api/bootstrap': boot(10),
    '/api/events/replay': (q, n) => n === 1 ? new Promise(() => {}) : [200, { epoch: 'E1', head_seq: 11, next_seq: 11, events: [durable(11)] }],
  })
  dm.make().start()
  await settle()
  dm.streams[0].send('hello', 11, { head_seq: 11 })
  await settle()
  for (let i = 0; i < 2; i++) { dm.elapse(20_000); await settle() }
  assert.equal(dm.streams.length, 2)
  dm.streams[1].send('hello', 11, { head_seq: 11 })
  await settle(12)
  assert.deepEqual(dm.seqs(), [11])
})

test('a silent running turn is refetched, an active or idle one is not', () => {
  let t = 0, on = true, n = 0
  const w = ev.createTurnWatch({ running: () => on, refresh: () => n++, quietMs: 15, now: () => t })
  t = 14; w.check(); assert.equal(n, 0)
  w.touch(); t = 28; w.check(); assert.equal(n, 0)
  t = 29; w.check(); w.check(); assert.equal(n, 1)
  t = 44; w.check(); assert.equal(n, 2)
  on = false; t = 99; w.check(); assert.equal(n, 2)
})

test('hello ahead of the cursor: replay pages, then drain live frames once each', async () => {
  let release
  const gate = new Promise(r => { release = r })
  const dm = daemon({
    '/api/bootstrap': boot(10),
    '/api/events/replay': async (q, n) => {
      if (n === 1) await gate
      assert.equal(q.get('epoch'), 'E1')
      const since = Number(q.get('since')), until = Math.min(since + 2, Number(q.get('until')))
      return [200, { epoch: 'E1', head_seq: 14, next_seq: until, events: range(since + 1, until).map(durable) }]
    },
  })
  const s = dm.make()
  s.start()
  await settle()
  dm.streams[0].send('hello', 14, { head_seq: 14 })
  await settle()
  assert.equal(s.mode, 'replay')
  for (const n of [13, 14, 15]) dm.streams[0].send('message_final', n) // 13 and 14 overlap the replay
  dm.streams[0].send('stream_delta', 15, { text: 'hi' }, { eph: true })
  await settle()
  assert.deepEqual(dm.seqs(), [], 'live frames wait for the replay')
  release()
  await settle(12)
  assert.deepEqual(dm.seqs(), [11, 12, 13, 14, 15])
  assert.equal(dm.log.events.filter(e => e.eph).length, 1, 'ephemeral frame is neither dropped nor repeated')
  assert.equal(s.cursor, 15)
  assert.equal(s.mode, 'live')
  assert.equal(dm.log.status.filter(x => x.state === 'live').length, 1)
  s.stop()
})

test('ephemeral frames never move the cursor; duplicates are dropped', async () => {
  const dm = daemon({ '/api/bootstrap': boot(5) })
  const s = dm.make()
  s.start()
  await settle()
  dm.streams[0].send('hello', 5, { head_seq: 5 })
  dm.streams[0].send('stream_delta', 5, { text: 'a' }, { eph: true })
  dm.streams[0].send('message_final', 6)
  dm.streams[0].send('message_final', 6)
  await settle()
  assert.deepEqual(dm.seqs(), [6])
  assert.equal(dm.log.events.filter(e => e.eph).length, 1)
  assert.equal(s.cursor, 6)
  s.stop()
})

test('replay 410 and a new epoch both resync through a fresh bootstrap', async () => {
  for (const how of ['410', 'epoch']) {
    const dm = daemon({ '/api/bootstrap': (_, n) => [200, { epoch: n === 1 ? 'E1' : 'E2', head_seq: n === 1 ? 3 : 1, snapshot: {} }], '/api/events/replay': () => [410, {}] })
    const s = dm.make()
    s.start()
    await settle()
    if (how === '410') dm.streams[0].send('hello', 9, { head_seq: 9 })
    else dm.streams[0].send('hello', 3, { head_seq: 3 }, { epoch: 'E9' })
    await settle(12)
    assert.deepEqual(dm.log.resyncs, [{ scope: 'all', reason: how === '410' ? 'gone' : 'epoch' }])
    assert.equal(dm.log.snapshots.length, 2)
    assert.equal(s.epoch, 'E2')
    assert.equal(s.cursor, 1)
    assert.ok(dm.streams[0].opts.signal.aborted, 'the old stream is closed')
    s.stop()
  }
})

test('an unexplained gap resyncs; a hole in a thread-filtered stream replays instead', async () => {
  const run = async getQuery => {
    const dm = daemon({ '/api/bootstrap': boot(1), '/api/events/replay': q => [200, { epoch: 'E1', next_seq: Number(q.get('until')), events: [] }] })
    const s = dm.make({ getQuery })
    s.start()
    await settle()
    dm.streams[0].send('hello', 1, { head_seq: 1 })
    dm.streams[0].send('message_final', 8)
    await settle(12)
    s.stop()
    return dm
  }
  const plain = await run()
  assert.deepEqual(plain.log.resyncs, [{ scope: 'all', reason: 'gap' }])
  const thread = await run(() => ({ thread: 't1' }))
  assert.deepEqual(thread.log.resyncs, [])
  assert.deepEqual(thread.seqs(), [8])
  assert.ok(thread.calls.some(c => c.startsWith('/api/events/replay?thread=t1&since=1&until=7')))
})

test('404 falls back to polling and stops; 401 stops as unauthorized', async () => {
  for (const [code, state] of [[404, 'fallback'], [401, 'unauthorized']]) {
    const dm = daemon({ '/api/bootstrap': () => [code, {}] })
    const s = dm.make()
    s.start()
    await settle()
    dm.elapse(20000)
    await settle()
    const hit = dm.log.status.find(x => x.state === state)
    assert.ok(hit)
    if (code === 404) assert.equal(hit.fallbackToPolling, true)
    assert.equal(dm.calls.length, 1, 'no retry')
    s.stop()
  }
})

test('a dropped stream redials with backoff and keeps the cursor; silence trips the watchdog', async () => {
  const dm = daemon({ '/api/bootstrap': boot(2) })
  const s = dm.make()
  s.start()
  await settle()
  dm.streams[0].send('hello', 2, { head_seq: 2 })
  dm.streams[0].send('message_final', 3)
  await settle()
  dm.streams[0].close()
  await settle()
  assert.equal(dm.streams.length, 1)
  const wait = dm.log.status.at(-1)
  assert.equal(wait.state, 'reconnecting')
  assert.ok(wait.delay >= 500)
  dm.elapse(15000)
  await settle()
  assert.equal(dm.streams.length, 2)
  assert.equal(dm.log.snapshots.length, 1, 'reconnect does not bootstrap again')
  assert.equal(s.cursor, 3)
  dm.elapse(45000) // no bytes at all
  await settle()
  assert.equal(dm.log.status.at(-1).reason, 'silent')
  s.stop()
})

test('multi-byte text split across network chunks decodes intact', async () => {
  const dm = daemon({ '/api/bootstrap': boot(0) })
  const s = dm.make()
  s.start()
  await settle()
  dm.streams[0].send('hello', 0, { head_seq: 0 })
  const bytes = new TextEncoder().encode(`data: ${JSON.stringify({ ...durable(1), d: { text: 'blød 🩸' } })}\n\n`)
  for (const b of bytes) dm.streams[0].raw(new Uint8Array([b]))
  await settle(40)
  assert.equal(dm.log.events.at(-1).d.text, 'blød 🩸')
  s.stop()
})

function pageRig(keepHidden) {
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' }), window = new EventTarget()
  const dm = daemon({ '/api/bootstrap': boot(1) })
  const { env } = dm
  const s = dm.make({ topics: ['notify'], keepHidden, env: { ...env, document, window } })
  const show = state => { document.visibilityState = state; document.dispatchEvent(new Event('visibilitychange')) }
  return { ...dm, s, show, fire: type => window.dispatchEvent(new Event(type)), aborted: i => dm.streams[i].opts.signal.aborted }
}

test('by default a hidden tab pauses its stream and redials when shown', async () => {
  const p = pageRig()
  p.s.start()
  await settle()
  p.show('hidden')
  assert.ok(p.aborted(0))
  assert.equal(p.log.status.at(-1).state, 'paused')
  p.fire('online')
  p.elapse(15000)
  await settle()
  assert.equal(p.streams.length, 1, 'nothing dials while hidden')
  p.show('visible')
  await settle()
  assert.equal(p.streams.length, 2)
  p.s.stop()
})

test('keepHidden streams through hiding and retries there; pagehide still aborts until pageshow', async () => {
  const p = pageRig(true)
  p.s.start()
  await settle()
  p.streams[0].send('hello', 1, { head_seq: 1 })
  p.show('hidden')
  p.streams[0].send('notify', 2, { notifications: [] })
  await settle()
  assert.equal(p.aborted(0), false)
  assert.deepEqual(p.seqs(), [2], 'events arrive while hidden')
  p.streams[0].close()
  await settle()
  assert.equal(p.log.status.at(-1).state, 'reconnecting')
  p.show('hidden') // must not skip the backoff
  await settle()
  assert.equal(p.streams.length, 1)
  p.elapse(15000)
  await settle()
  assert.equal(p.streams.length, 2, 'a drop is retried while hidden')
  p.fire('online')
  await settle()
  assert.equal(p.streams.length, 3)
  assert.ok(p.aborted(1))
  p.fire('pagehide')
  assert.ok(p.aborted(2))
  assert.equal(p.log.status.at(-1).state, 'paused')
  p.fire('online')
  p.s.setTopics(['notify', 'prompt_event'])
  p.elapse(15000)
  await settle()
  assert.equal(p.streams.length, 3, 'nothing dials between pagehide and pageshow')
  p.fire('pageshow')
  await settle()
  assert.equal(p.streams.length, 4)
  assert.equal(p.log.snapshots.length, 1, 'the cursor survives')
  p.s.stop()
  p.fire('pageshow')
  p.show('visible')
  await settle()
  assert.equal(p.streams.length, 4, 'stop removes the listeners')
})

// ------------------------------------------------------------------------------------- attention
/** One browser: tabs share storage, channel and clock. `locked` tabs have autoplay blocked. */
function browser({ channel = true } = {}) {
  const data = new Map(), channels = new Set(), tabs = []
  const b = { data, tabs, now: 1e12 }
  const storage = { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)) }
  class Channel {
    constructor(name) { this.name = name; channels.add(this) }
    postMessage(m) { for (const c of channels) if (c !== this && c.name === this.name) setImmediate(() => c.onmessage?.({ data: structuredClone(m) })) }
    close() { channels.delete(this) }
  }
  b.tab = ({ locked = false, permission = 'granted', sw, constructorThrows = false, ...opts } = {}) => {
    const t = { locked, notes: [], shown: [], swShown: [], contexts: 0, focused: 0, peaks: [], window: new EventTarget() }
    t.window.focus = () => t.focused++
    const param = () => ({ setValueAtTime(v) { assert.ok(v > 0) }, exponentialRampToValueAtTime(v) { assert.ok(v > 0); t.peaks.push(v) } })
    const node = more => ({ connect() {}, disconnect() {}, ...more })
    class AudioContext {
      state = 'suspended'
      currentTime = 0
      destination = {}
      constructor() { t.contexts++; t.ctx = this }
      resume() { return t.locked ? new Promise(() => {}) : Promise.resolve().then(() => { this.state = 'running' }) }
      async suspend() { this.state = 'suspended' }
      async close() { this.state = 'closed' }
      createGain() { return node({ gain: param() }) }
      createBiquadFilter() { return node({ frequency: {} }) }
      createOscillator() {
        const osc = node({ frequency: {}, start: () => t.notes.push(osc.frequency.value), stop: () => setImmediate(() => osc.onended()) })
        return osc
      }
    }
    class Notification {
      static permission = permission
      static async requestPermission() { return Notification.permission = t.answer ?? 'granted' }
      constructor(title, o) { if (constructorThrows) throw new TypeError('Illegal constructor'); this.close = () => { this.closed = true }; t.shown.push({ title, ...o, n: this }) }
    }
    const reg = { showNotification: async (title, o) => { t.swShown.push({ title, ...o }) } }
    const serviceWorker = sw === 'ready' ? { ready: Promise.resolve(reg) } : sw === 'never' ? { ready: new Promise(() => {}) } : undefined
    const env = {
      storage, BroadcastChannel: channel ? Channel : undefined, AudioContext, Notification, serviceWorker, window: t.window,
      setTimeout: (fn, ms) => setTimeout(fn, ms / 10), now: () => b.now, random: () => (tabs.length + 1) / 100,
    }
    t.a = at.createAttention({ ...opts, env })
    tabs.push(t)
    return t
  }
  b.close = () => tabs.forEach(t => t.a.destroy())
  return b
}

test('attention: preferences are opt-in, per device, clamped and shared between tabs', async () => {
  const b = browser(), one = b.tab(), two = b.tab()
  assert.deepEqual(one.a.getPrefs(), { sound: false, notify: false, volume: 0.22 })
  assert.equal(await one.a.play('done'), false)
  assert.equal(await one.a.showDesktopNotification({ title: 'x' }), false)
  assert.equal(one.contexts, 0, 'no audio context until sound is on')
  one.a.setPrefs({ sound: true, volume: 9 })
  assert.deepEqual(two.a.getPrefs(), { sound: true, notify: false, volume: 1 })
  assert.deepEqual(JSON.parse(b.data.get('flesh.attention.v1')), { sound: true, notify: false, volume: 1 })
  b.data.set('flesh.attention.v1', '{broken')
  assert.equal(two.a.getPrefs().sound, false)
  b.close()
  const env = { storage: null, BroadcastChannel: undefined, AudioContext: undefined, Notification: undefined, serviceWorker: undefined, window: undefined }
  const bare = at.createAttention({ env })
  assert.equal(bare.setPrefs({ notify: true }).notify, true, 'works without storage')
  assert.equal(bare.setPrefs({ notify: false }).notify, false)
  assert.equal(await bare.enableNotifications(), false)
})

test('attention: three distinct tones within the volume, one cooldown per kind, audio released', async () => {
  const b = browser(), t = b.tab()
  t.a.setPrefs({ sound: true })
  const heard = []
  for (const kind of ['needs_you', 'done', 'failed']) {
    t.notes.length = 0
    assert.equal(await t.a.play(kind), true, `${kind} has its own cooldown`)
    heard.push(t.notes.join())
    assert.equal(t.notes.length, 2)
  }
  assert.equal(new Set(heard).size, 3)
  assert.ok(Math.max(...t.peaks) <= 0.22)
  await settle()
  assert.equal(t.ctx.state, 'suspended', 'an idle context does not hold the audio device')
  assert.equal(await t.a.play('done'), false)
  b.now += 1499
  assert.equal(await t.a.play('done'), false)
  b.now += 1
  assert.deepEqual(await Promise.all([t.a.play('done'), t.a.play('done')]), [true, false])
  assert.equal(await t.a.play('toString'), false)
  b.now += 5000
  t.a.setPrefs({ volume: 0 })
  assert.equal(await t.a.play('done'), false)
  assert.equal(t.contexts, 1)
  b.close()
})

test('attention: several tabs make one sound, with and without BroadcastChannel', async () => {
  for (const channel of [true, false]) {
    const b = browser({ channel }), tabs = [b.tab(), b.tab(), b.tab()]
    tabs[0].a.setPrefs({ sound: true, notify: true })
    for (let round = 0; round < 3; round++) {
      b.now += 10000
      const played = await Promise.all(tabs.map(t => t.a.play('needs_you')))
      assert.equal(played.filter(Boolean).length, 1, `channel ${channel}`)
      assert.equal(await tabs[round].a.play('needs_you'), false, 'a late tab stays quiet')
      const shown = await Promise.all(tabs.map(t => t.a.showDesktopNotification({ title: 'T', body: `b${round}`, tag: 'x' })))
      assert.equal(shown.filter(Boolean).length, 1)
    }
    assert.equal(b.data.has('flesh.attention.claims.v1'), true)
    assert.ok(!b.data.get('flesh.attention.claims.v1').includes('b2'), 'notification text is not stored')
    b.close()
  }
})

test('attention: a tab with blocked autoplay hands over; a gesture unlocks it', async () => {
  const b = browser(), locked = b.tab({ locked: true })
  locked.a.setPrefs({ sound: true })
  assert.equal(await locked.a.play('failed'), false)
  const open = b.tab()
  assert.equal(await locked.a.play('failed'), false)
  await new Promise(r => setTimeout(r, 30))
  assert.equal(open.notes.length, 2, 'the other tab plays it')
  b.now += 10000
  locked.locked = false
  locked.window.dispatchEvent(new Event('pointerup'))
  await settle()
  assert.equal(await locked.a.play('failed'), true)
  b.close()
})

test('attention: notifications prefer the service worker and fall back to the constructor', async () => {
  const run = async opts => {
    const b = browser(), t = b.tab(opts)
    t.a.setPrefs({ notify: true })
    const ok = await t.a.showDesktopNotification({ title: 'Build', body: 'broke', tag: 'n1', level: 'error' })
    b.close()
    return { ok, t }
  }
  const sw = await run({ sw: 'ready', constructorThrows: true })
  assert.ok(sw.ok)
  assert.equal(sw.t.swShown[0].tag, 'n1')
  assert.equal(sw.t.swShown[0].requireInteraction, true)
  assert.deepEqual(sw.t.swShown[0].actions.map(x => x.action), ['open', 'dismiss'])
  for (const opts of [{}, { sw: 'never' }, { sw: 'ready', preferServiceWorker: false }]) {
    const { ok, t } = await run(opts)
    assert.ok(ok)
    assert.equal(t.swShown.length, 0)
    assert.equal(t.shown[0].actions, undefined, 'the constructor rejects actions')
    t.shown[0].n.onclick()
    assert.equal(t.focused, 1)
    assert.ok(t.shown[0].n.closed)
  }
  assert.equal((await run({ constructorThrows: true })).ok, false)
  assert.equal((await run({ sw: 'ready', permission: 'default' })).ok, false)
  const b = browser(), t = b.tab({ permission: 'default' })
  assert.equal(await t.a.enableNotifications(), true)
  assert.equal(t.a.getPrefs().notify, true)
  t.answer = 'denied'
  assert.equal(await t.a.enableNotifications(), false)
  assert.equal(t.a.getPrefs().notify, false)
  b.close()
})

test('alert tracker: reports only what is new, and only the end of a main run', () => {
  const t = at.createAlertTracker()
  const kinds = e => t.next(e).map(x => x.kind)
  t.seed({ user_prompts: [{ id: 'p1', status: 'pending' }, { id: 'p0', status: 'answered' }], notifications: [{ id: 'n1', seq: 4, level: 'error' }] })
  const prompt = (...pending_ids) => ({ type: 'prompt_event', thread_id: 'th', d: { pending_ids } })
  assert.deepEqual(kinds(prompt('p1')), [], 'seeded')
  assert.deepEqual(kinds(prompt('p1', 'p2')), ['needs_you'])
  assert.deepEqual(kinds(prompt('p2')), [])
  const notify = (...notifications) => ({ type: 'notify', d: { notifications } })
  assert.deepEqual(kinds(notify({ id: 'n1', seq: 4, level: 'error' })), [])
  assert.deepEqual(kinds(notify({ id: 'n4', seq: 7, level: 'info' }, { id: 'n3', seq: 6, level: 'warning' }, { id: 'n2', seq: 5, level: 'error', dismissed: true })), ['', 'needs_you'])
  t.seed({ notifications: [] }) // daemon restart
  assert.deepEqual(kinds(notify({ id: 'm1', seq: 1, level: 'success' })), ['done'])
  const run = (status, more = {}, run_id = 'r') => ({ type: 'thread_update', thread_id: 'th', run_id, d: { thread: { id: 'th', kind: 'main', status, title: 'Fix', ...more } } })
  assert.deepEqual(kinds(run('running')), [])
  assert.deepEqual(kinds(run('queued')), [], 'more work follows')
  assert.deepEqual(kinds(run('idle', {}, '')), [], 'a rename is not a finished run')
  assert.deepEqual(kinds(run('idle', { kind: 'subagent' })), [])
  assert.deepEqual(t.next(run('idle')), [{ kind: 'done', title: 'Fix', body: 'Run finished', tag: 'run:th', level: 'success' }])
  assert.equal(t.next(run('idle', { agents_working: 2, agents_queued: 1 }))[0].body, 'New reply, 3 agents are not done yet')
  assert.equal(t.next(run('idle', { agents_working: 1 }))[0].body, 'New reply, 1 agent is not done yet')
  assert.equal(t.next(run('failed', { agents_working: 1 }))[0].body, 'Run failed, 1 agent is not done yet')
  assert.deepEqual(kinds(run('failed')), ['failed'])
  // An agent below that its provider refused: its thread stays quiet, the chat that gets the reason speaks
  assert.deepEqual(kinds(run('failed', { kind: 'subagent' })), [])
  assert.equal(t.next(run('idle', { agents_working: 0, agents_queued: 0 }))[0].body, 'Run finished')
  assert.deepEqual(kinds({ type: 'thread_update', run_id: 'r', d: { revision: 3 } }), [])
})

test('service worker: network-first fetch, notification actions and an empty push', async () => {
  const on = {}, log = { fetched: [], focused: [], opened: [], shown: [] }
  let windows = []
  const client = (url, more = {}) => ({ url: `http://x${url}`, frameType: 'top-level', focused: false, visibilityState: 'hidden', async focus() { if (more.stuck) throw new Error('refused'); log.focused.push(url + (more.name ?? '')) }, ...more })
  const self = {
    addEventListener: (type, fn) => { on[type] = fn }, skipWaiting() {},
    clients: { claim() {}, matchAll: async o => { assert.ok(o.includeUncontrolled); return windows }, openWindow: async url => { log.opened.push(url) } },
    registration: { showNotification: async (title, o) => { log.shown.push({ title, ...o }) } },
  }
  vm.runInNewContext(readFileSync(new URL('../sw.js', DIR), 'utf8'), { self, URL, fetch: req => { log.fetched.push(req.method) } })
  on.fetch({ request: { method: 'POST' }, respondWith: () => assert.fail('POST is left alone') })
  on.fetch({ request: { method: 'GET' }, respondWith() {} })
  assert.deepEqual(log.fetched, ['GET'])
  const click = async action => {
    let done, closed = false
    on.notificationclick({ action, notification: { close() { closed = true } }, waitUntil: p => { done = p } })
    assert.ok(closed)
    await done
  }
  windows = [client('/')]
  await click('dismiss')
  assert.deepEqual([log.focused, log.opened], [[], []])
  windows = [client('/api/previews/1'), client('/', { frameType: 'nested', name: '#frame' }), client('/', { name: '#hidden' }), client('/', { name: '#visible', visibilityState: 'visible' })]
  await click('open')
  await click('')
  assert.deepEqual(log.focused, ['/#visible', '/#visible'])
  windows = [client('/api/previews/1')]
  await click('')
  windows = [client('/', { stuck: true })]
  await click('open')
  assert.deepEqual(log.opened, ['/', '/'])
  let shown
  on.push({ data: null, waitUntil: p => { shown = p } })
  await shown
  assert.equal(log.shown[0].title, 'FLESH')
  assert.equal(log.shown[0].body, 'An agent needs your attention')
  assert.deepEqual(Array.from(log.shown[0].actions, x => x.action), ['open', 'dismiss'])
})

// ---------------------------------------------------------------------------------------- embeds
const surface = (slotId, rect = [10, 20, 300, 200], more = {}) => ({ slotId, visible: true, overlay: false, rect, radii: [12, 12, 12, 12], clip: [0, 0, 0, 0], ...more })
const desc = (slot, kind = 'stub', more = {}) => ({ slot, kind, rev: 1, thread_id: 't', surface_id: 's', component_id: `c${slot}`, props: {}, ...more })
function hostRig(mods = {}, opts = {}) {
  const log = { mounted: [], destroyed: [], updated: [], resized: [], events: [], bubbled: [], right: [], measured: [] }
  const stub = extra => ({
    mount(root, ctx) {
      log.mounted.push(ctx.slot)
      return { update: d => log.updated.push(d.rev), destroy: () => log.destroyed.push(ctx.slot), resize: (w, h) => log.resized.push([w, h]), ...extra?.view }
    }, ...extra,
  })
  const container = new Element('div')
  const host = em.createEmbedHost({
    container, onEvent: e => log.events.push(e), onMeasured: (...a) => log.measured.push(a), onRightClick: e => log.right.push(e),
    onScrollBubble: e => log.bubbled.push(e), graceMs: 20,
    renderers: { stub: async () => stub(), html: async () => stub({ keepAlive: true }), terminal: async () => stub({ keepAlive: true, fill: true }), ...mods }, ...opts,
  })
  return { host, container, log, at: slot => container.children.find(x => x.dataset.slot === String(slot)) }
}
const S1 = em.EMBED_SLOT_MIN

test('embed host mounts only described slots at or above 0x10000, never the fleet slot', async () => {
  assert.equal(em.EMBED_SLOT_MIN, 0x10000)
  assert.equal(em.FLEET_SLOT, 0xF0001)
  const { host, container, log } = hostRig()
  const ids = [9001, 9002, 9003, 0xffff, S1, S1 + 1, S1 + 2, em.FLEET_SLOT, em.FEEDBACK_SLOT]
  host.sync({ surfaces: ids.map(i => surface(i)) }, 1, { descriptors: ids.filter(i => i !== S1 + 2).map(i => desc(i)) })
  await settle()
  assert.deepEqual(container.children.map(x => Number(x.dataset.slot)), [S1, S1 + 1])
  assert.deepEqual(log.mounted, [S1, S1 + 1])
  host.destroy()
  assert.equal(container.children.length, 0)
})

test('sync writes translate3d, clip-path and radii, scaled, without layout reads', async () => {
  const { host, at, log } = hostRig()
  const descriptors = [desc(S1)]
  const frame = clip => ({ surfaces: [surface(S1, [10, 20, 300, 200], { clip, radii: [12, 12, 0, 0] })] })
  layoutReads = 0
  host.sync(frame([0, 0, 0, 0]), 1.5, { descriptors })
  await settle()
  const css = k => at(S1).style.getPropertyValue(k)
  assert.equal(css('transform'), 'translate3d(15px, 30px, 0)')
  assert.equal(css('width'), '450px')
  assert.equal(css('height'), '300px')
  assert.equal(css('border-radius'), '18px 18px 0px 0px')
  assert.equal(css('clip-path'), 'none')
  host.sync(frame([10, 60, 300, 100]), 1.5, { descriptors })
  assert.equal(css('clip-path'), 'inset(60px 0px 90px 0px)')
  assert.deepEqual(log.resized, [], 'a clip change is not a resize')
  assert.equal(layoutReads, 0)
  const writes = []
  const { setProperty } = at(S1).style
  at(S1).style.setProperty = (...a) => writes.push(a)
  host.sync(frame([10, 60, 300, 100]), 1.5, { descriptors })
  assert.deepEqual(writes, [], 'an unchanged frame writes nothing')
  at(S1).style.setProperty = setProperty
  host.destroy()
})

test('Edit Mode and modal frames toggle inert', () => {
  const { host, at } = hostRig()
  const descriptors = [desc(S1), desc(S1 + 1)]
  const frame = { surfaces: [surface(S1), surface(S1 + 1, undefined, { overlay: true })] }
  const inert = () => [S1, S1 + 1].map(i => at(i).hasAttribute('inert'))
  host.sync(frame, 1, { descriptors })
  assert.deepEqual(inert(), [false, false])
  host.sync(frame, 1, { descriptors, editMode: true })
  assert.deepEqual(inert(), [true, true])
  assert.equal(at(S1).style.getPropertyValue('pointer-events'), 'none')
  host.sync({ ...frame, modal: true }, 1, { descriptors })
  assert.deepEqual(inert(), [true, false], 'an embed inside the modal stays usable')
  host.sync(frame, 1, { descriptors })
  assert.deepEqual(inert(), [false, false])
  host.destroy()
})

test('off-screen embeds unmount after the grace period; html and terminal stay mounted', async () => {
  const { host, at, log } = hostRig()
  const descriptors = [desc(S1), desc(S1 + 1, 'html'), desc(S1 + 2, 'terminal')]
  const shown = { surfaces: [S1, S1 + 1, S1 + 2].map(i => surface(i)) }
  host.sync(shown, 1, { descriptors })
  await settle()
  const kept = at(S1 + 1)
  host.sync({ surfaces: [] }, 1, { descriptors })
  assert.equal(at(S1).style.getPropertyValue('display'), 'none')
  host.sync(shown, 1, { descriptors }) // back within the grace period
  await new Promise(r => setTimeout(r, 40))
  assert.deepEqual(log.destroyed, [])
  host.sync({ surfaces: [] }, 1, { descriptors })
  await new Promise(r => setTimeout(r, 40))
  assert.deepEqual(log.destroyed, [S1])
  host.sync(shown, 1, { descriptors })
  assert.equal(at(S1 + 1), kept, 'the same element comes back')
  host.sync({ surfaces: [] }, 1, { descriptors: [] }) // descriptor removed: now it may go
  await new Promise(r => setTimeout(r, 40))
  assert.equal(log.destroyed.length, 4)
  host.destroy()
})

test('rev changes update in place; resize reaches the renderer', async () => {
  const { host, log } = hostRig()
  host.sync({ surfaces: [surface(S1)] }, 1, { descriptors: [desc(S1)] })
  await settle()
  host.sync({ surfaces: [surface(S1)] }, 1, { descriptors: [desc(S1)] })
  assert.deepEqual(log.updated, [], 'same rev is ignored')
  host.sync({ surfaces: [surface(S1, [10, 20, 320, 200])] }, 1, { descriptors: [desc(S1, 'stub', { rev: 2 })] })
  assert.deepEqual(log.updated, [2])
  assert.deepEqual(log.resized, [[320, 200]])
  assert.deepEqual(log.mounted, [S1])
  host.destroy()
})

test('input contract: right button bubbles, wheel hands off at the edge, keys stay local', async () => {
  const { host, at, log } = hostRig()
  host.sync({ surfaces: [surface(S1)] }, 1, { descriptors: [desc(S1)] })
  await settle()
  const body = at(S1).querySelector('.flesh-embed-body')
  assert.equal(body.fire('pointerdown', { button: 2 }).stopped, false)
  assert.equal(body.fire('pointerdown', { button: 0 }).stopped, true)
  assert.equal(log.events.at(-1).type, 'activate')
  const menu = body.fire('contextmenu', { clientX: 5, clientY: 6 })
  assert.ok(menu.defaultPrevented)
  assert.deepEqual([log.right[0].slot, log.right[0].clientX], [S1, 5])
  Object.assign(body, { _overflow: 'auto', _scrollHeight: 500, _clientHeight: 100, _scrollTop: 0 })
  body.fire('wheel', { deltaX: 0, deltaY: 30, deltaMode: 0 })
  assert.equal(log.bubbled.length, 0, 'the embed can scroll down itself')
  body.fire('wheel', { deltaX: 0, deltaY: -30, deltaMode: 0 })
  assert.deepEqual([log.bubbled[0].kind, log.bubbled[0].dy], ['wheel', -30])
  assert.equal(body.fire('keydown', { key: 'a' }).stopped, true)
  assert.equal(body.fire('keydown', { key: 'k', ctrlKey: true }).stopped, false, 'app shortcuts get through')
  assert.equal(body.fire('keydown', { key: 'c', ctrlKey: true }).stopped, true, 'copy stays in the embed')
  host.destroy()
})

test('unknown kinds and failing renderers show a message instead of throwing', async () => {
  const { host, at } = hostRig({ bad: async () => { throw new Error('404') } })
  host.sync({ surfaces: [surface(S1), surface(S1 + 1)] }, 1, { descriptors: [desc(S1, 'nope'), desc(S1 + 1, 'bad')] })
  await settle()
  assert.match(at(S1).textContent, /Unsupported embed: nope/)
  assert.match(at(S1 + 1).textContent, /Could not load/)
  host.destroy()
})

// ------------------------------------------------------------------------------------- renderers
function mountIn(mod, props, more = {}) {
  const root = new Element('div'), events = []
  const ctx = { slot: S1, state: {}, width: 900, height: 400, uiScale: 1, apiFetch: async () => ({ ok: false, status: 500 }), emit: e => events.push(e), measured() {}, descriptor: desc(S1, 'x', { props }), ...more }
  return { root, events, ctx, view: mod.mount(root, ctx) }
}

test('html: sandbox and CSP isolate the document', () => {
  assert.equal(R.html.SANDBOX, 'allow-scripts')
  assert.equal(R.html.keepAlive, true)
  const csp = Object.fromEntries(R.html.CSP.split(';').map(x => x.trim()).filter(Boolean).map(x => [x.split(' ')[0], x.split(' ').slice(1)]))
  assert.deepEqual(csp['default-src'], ["'none'"])
  assert.deepEqual(csp['connect-src'], ["'none'"])
  assert.deepEqual(csp['frame-src'], ["'none'"])
  assert.deepEqual(csp['form-action'], ["'none'"])
  for (const [k, v] of Object.entries(csp)) for (const src of v) assert.match(src, /^('none'|'unsafe-inline'|data:|blob:)$/, `${k} ${src}`)
  const { root, view } = mountIn(R.html, { html: '<!DOCTYPE html><img src="https://evil.example/x"><h1>Hi</h1>' })
  const frame = root.querySelector('iframe')
  assert.equal(frame.getAttribute('sandbox'), 'allow-scripts')
  assert.doesNotMatch(frame.getAttribute('sandbox'), /same-origin|top-navigation|popups|forms|modals/)
  assert.equal(frame.getAttribute('src'), null)
  const doc = frame.getAttribute('srcdoc')
  assert.ok(doc.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy"'))
  assert.ok(doc.indexOf('Content-Security-Policy') < doc.indexOf('evil.example'))
  assert.equal(doc.match(/<!doctype/gi).length, 1)
  frame.fire('load')
  assert.ok(root.querySelector('iframe'))
  frame.fire('load') // the document navigated itself
  assert.equal(root.querySelector('iframe'), null)
  assert.match(root.textContent, /was stopped/)
  view.destroy()
})

test('html: height reports need our frame and nonce, and are clamped', () => {
  const win = {}, msg = (over = {}, source = win) => ({ source, data: { type: 'flesh:resize', nonce: 'n', height: 500, ...over } })
  assert.equal(R.html.frameHeight(msg(), win, 'n'), 500)
  assert.equal(R.html.frameHeight(msg({}, {}), win, 'n'), 0)
  assert.equal(R.html.frameHeight(msg({ nonce: 'z' }), win, 'n'), 0)
  assert.equal(R.html.frameHeight(msg({ height: 9 }), win, 'n'), 120)
  assert.equal(R.html.frameHeight(msg({ height: 1e6 }), win, 'n'), 1200)
  assert.equal(R.html.frameHeight(msg({ height: '500' }), win, 'n'), 0)
  const css = R.html.themeCss({ getPropertyValue: k => (k === '--fg' ? '#fff' : k === '--ok' ? 'red}</style><script>' : '') }, false)
  assert.equal(css, ':root{color-scheme:dark;--fg:#fff}')
})

// The attacks themselves run in real browsers: scripts/test-components.mjs
test('component: the frame holds only our own code, behind a policy with a number of its own', async () => {
  const { frameDocument, frameCsp } = await import(new URL('embeds/component_frame.js', DIR))
  const csp = frameCsp('abc')
  assert.doesNotMatch(csp, /https?:|\*|unsafe-eval|script-src[^;]*unsafe-inline|same-origin/)
  assert.match(csp, /^default-src 'none'; script-src 'nonce-abc';/)
  const doc = frameDocument('abc')
  assert.ok(doc.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy"'))
  assert.equal(doc.match(/<script/g).length, 1)
  assert.equal(doc.match(/<\/script/g).length, 1, 'our own code cannot close its tag')
  const props = { name: 'burn', owner: '', hash: 'h1', project: 'p1', inputs: { a: 1 }, text: 'plain' }, asked = []
  const apiFetch = async url => { asked.push(url); return { ok: true, json: async () => ({ hash: 'h1', script: '</script>evil', style: 'x', paused: false }) } }
  const { root, view } = mountIn(R.component, props, { apiFetch })
  await settle()
  const frame = root.querySelector('iframe')
  assert.equal(frame.getAttribute('sandbox'), 'allow-scripts')
  assert.equal(frame.getAttribute('src'), null)
  assert.doesNotMatch(frame.getAttribute('srcdoc'), /evil/, "the component's code is not in the document")
  assert.deepEqual(asked, ['/api/components/code?owner=&name=burn&project=p1'])
  view.destroy()
  assert.equal(root.querySelector('iframe'), null)
})

test('component: the frame gets only the fonts that the page uses itself', () => {
  const face = (family, src) => ({ type: 5, style: { getPropertyValue: k => ({ 'font-family': `"${family}"`, src, 'font-weight': '400' })[k] ?? '' } })
  const sheets = [{ href: 'http://flesh/fonts/fonts.css', cssRules: [face('Inter', "url('/fonts/inter.woff2') format('woff2')"), face('Syne', 'url(/fonts/syne.woff2)'), { type: 1 }] }, { get cssRules() { throw new Error('foreign') } }]
  assert.deepEqual(R.component.fontRules(':root{--font:"Inter",sans-serif}', sheets), [{ family: 'Inter', url: 'http://flesh/fonts/inter.woff2', weight: '400', style: 'normal', range: 'U+0-10FFFF' }])
})

test('component: a place that a frame reports stays inside its card', () => {
  const box = { left: 100, top: 50, width: 300, height: 200 }
  assert.deepEqual(R.component.placeIn(box, 20, 30), [120, 80])
  assert.deepEqual(R.component.placeIn(box, -500, 9999), [100, 250])
  assert.deepEqual(R.component.placeIn(box, 'x', NaN), [100, 50])
  assert.deepEqual(R.component.placeIn(box, Infinity, undefined), [400, 50])
})

test('component: a page counts as lost when it is gone or does not answer', async () => {
  // `alive` are the pages that answer the question on the channel
  const lost = async (notes, held, alive = []) => {
    const line = { postMessage: () => { for (const here of alive) line.onmessage({ data: { here } }) } }
    return R.component.lostPages(Object.entries(notes), held && new Set(held), line, 30)
  }
  const on = { projects: ['p1', 'p2'] }
  assert.deepEqual(await lost({ a: on }, []), [['a', ['p1', 'p2'], false]], 'gone')
  assert.deepEqual(await lost({ a: on, b: on }, ['a', 'b'], ['a']), [['b', ['p1', 'p2'], false]], 'there, but it hangs')
  assert.deepEqual(await lost({ a: on, b: on }, null, ['a']), [['b', ['p1', 'p2'], false]], 'a browser that cannot say who is there')
  // A phone may drop a page in the background
  assert.deepEqual(await lost({ a: { ...on, hidden: true } }, []), [['a', [], false]])
  assert.deepEqual(await lost({ a: { ...on, hidden: true } }, ['a']), [])
  assert.deepEqual(await lost({ a: null, b: { projects: 'x' }, c: { projects: [1, 'p'] } }, []), [['a', [], false], ['b', [], false], ['c', ['p'], false]])
  // Only a page that is gone can have been ended by signing out. One that hangs has not
  const calm = { ...on, settled: true }
  assert.deepEqual(await lost({ a: calm, b: calm, c: { ...on, settled: 1 } }, ['b']), [['a', ['p1', 'p2'], true], ['c', ['p1', 'p2'], false], ['b', ['p1', 'p2'], false]])
  assert.deepEqual(await lost({ a: calm }, null), [['a', ['p1', 'p2'], true]])
  const { excused } = R.component, at = 1_000_000_000, minute = 60_000
  assert.deepEqual([null, 0, 'x', at, at - 5000, at - minute, at - 59 * minute, at - 60 * minute, at + minute].map(last => excused(last, at)), [true, true, true, true, true, false, false, true, true])
})

test('component: nothing runs where a crash would go unnoticed, or before the daemon has looked', async () => {
  assert.equal(R.component.oldWindow({}), false)
  assert.equal(R.component.oldWindow({ __fleshIpcNonce: 'x' }), true)
  assert.equal(R.component.oldWindow({ __fleshIpcNonce: 'x', __fleshSaysGoodbye: true }), false)
  for (const paused of [true, undefined, 'no']) {
    const { root, view } = mountIn(R.component, { name: 'burn', owner: '', hash: 'h1', project: 'p1' }, { apiFetch: async () => ({ ok: true, json: async () => ({ hash: 'h1', script: '', style: '', paused }) }) })
    await settle()
    assert.equal(root.querySelector('iframe'), null)
    view.destroy()
  }
})

test('component: a press needs the right shape, an action, a visible part, the user and some time', () => {
  const ok = { action: true, visible: true, last: 0, now: 1000, activation: { isActive: true } }
  const allowed = (m, more) => R.component.pressAllowed(m, { ...ok, ...more })
  assert.equal(allowed({ press: true }), true)
  assert.equal(allowed({ press: true }, { activation: undefined }), true, 'a browser that cannot tell')
  for (const m of [null, 'press', { press: 1 }, { press: 'true' }, { press: true, action: 'run_command' }, [true]]) assert.equal(allowed(m), false)
  for (const more of [{ action: false }, { action: 'yes' }, { visible: false }, { now: 300 }, { activation: { isActive: false } }]) assert.equal(allowed({ press: true }, more), false)
})

test('component: opening an agent needs a plain handle, a visible part, the user and some time', () => {
  const ok = { visible: true, last: 0, now: 1000, activation: { isActive: true } }
  const allowed = (m, more) => R.component.openAllowed(m, { ...ok, ...more })
  assert.equal(allowed({ agent: 'proof-reader-2' }), true)
  for (const m of [null, {}, { agent: '' }, { agent: 7 }, { agent: ['x'] }, { agent: 'a b' }, { agent: '../x' }, { agent: 'x'.repeat(65) }, { agent: 'x', press: true }, { agent: 'x', surface_id: 'y' }]) assert.equal(allowed(m), false)
  for (const more of [{ visible: false }, { now: 300 }, { activation: { isActive: false } }]) assert.equal(allowed({ agent: 'x' }, more), false)
})

const PATCH = `diff --git a/src/a.js b/src/a.js
index 1..2 100644
--- a/src/a.js
+++ b/src/a.js
@@ -10,4 +10,5 @@ function a() {
 const x = 1
---- not a header
-const y = 2
+const y = 3
+const z = 4
+++ also not a header
 return x
diff --git a/old.txt b/new.txt
similarity index 90%
rename from old.txt
rename to new.txt
@@ -1 +1 @@
-a
+b
\\ No newline at end of file
diff --git a/gone.md b/gone.md
deleted file mode 100644
--- a/gone.md
+++ /dev/null
@@ -3,2 +0,0 @@
-one
-two
`
test('diff: parses files, hunks, renames, deletes and header look-alikes', () => {
  const files = R.diff.parsePatch(PATCH)
  assert.deepEqual(files.map(f => [f.path, f.status, f.adds, f.dels]), [['src/a.js', 'modified', 3, 2], ['new.txt', 'renamed', 1, 1], ['gone.md', 'deleted', 0, 2]])
  assert.deepEqual(files[0].hunks[0].rows.map(r => [r.t, r.o, r.n]), [[' ', 10, 10], ['-', 11, 0], ['-', 12, 0], ['+', 0, 11], ['+', 0, 12], ['+', 0, 13], [' ', 13, 14]])
  assert.equal(files[1].hunks[0].rows[1].noEol, true)
  assert.deepEqual(R.diff.parsePatch('garbage'), [])
})

test('diff: hunk and line Cite payloads', () => {
  const files = R.diff.parsePatch(PATCH)
  assert.deepEqual(R.diff.hunkCite(files[2], files[2].hunks[0]), { type: 'cite', kind: 'hunk', path: 'gone.md', line_start: 3, line_end: 4, side: 'old', text: '-one\n-two' })
  const { root, events } = mountIn(R.diff, { patch: PATCH })
  root.querySelectorAll('.fd-hunk-head')[0].querySelector('.fe-cite').fire('click')
  assert.deepEqual([events[0].path, events[0].line_start, events[0].line_end, events[0].side], ['src/a.js', 10, 14, 'new'])
  const no = root.querySelectorAll('.fc-no[data-side="new"]')
  no[1].fire('pointerdown')
  no[2].fire('pointerover', { buttons: 1 })
  root.querySelector('.fe-head').querySelector('.fe-cite').fire('click')
  assert.deepEqual(events.at(-1), { type: 'cite', kind: 'hunk', path: 'src/a.js', line_start: 11, line_end: 12, side: 'new', text: 'const y = 3\nconst z = 4' })
})

test('diff: split view, whitespace toggle and viewed state', () => {
  const ws = 'diff --git a/w b/w\n--- a/w\n+++ b/w\n@@ -1,2 +1,2 @@\n-a  b\n-c\n+a b\n+d\n'
  const { root, view, events, ctx } = mountIn(R.diff, { patch: ws, view: 'split' })
  assert.equal(root.querySelectorAll('.is-split').length, 2)
  view.resize(500, 400)
  assert.equal(root.querySelectorAll('.is-split').length, 0, 'narrow slots stack')
  assert.equal(root.querySelectorAll('.is-del').length, 2)
  root.querySelector('[aria-label="Hide whitespace changes"]').fire('click')
  assert.equal(root.querySelectorAll('.is-del').length, 1)
  root.querySelector('input').fire('change')
  assert.deepEqual(events.at(-1), { type: 'viewed', path: 'w', viewed: true })
  assert.equal(root.querySelectorAll('.fd-row').length, 0, 'a viewed file folds')
  assert.ok(ctx.state.viewed.w)
})

test('file: rows, highlighting, keyboard range and Cite payload', () => {
  const { root, events } = mountIn(R.file, { path: 'src/x.rs', text: 'fn main() {\n    let s = "hi"; // yo\n}\n' })
  assert.equal(root.querySelectorAll('.fc-row').length, 3)
  assert.equal(root.querySelector('.tk-string').textContent, '"hi"')
  assert.equal(root.querySelector('.tk-comment').textContent, '// yo')
  assert.equal(root.querySelectorAll('.fc-code')[1].textContent, '    let s = "hi"; // yo', 'tokens never change the text')
  const code = root.querySelector('.fc')
  code.fire('keydown', { key: 'ArrowDown' })
  code.fire('keydown', { key: 'ArrowDown', shiftKey: true })
  code.fire('keydown', { key: 'Enter' })
  assert.deepEqual(events, [{ type: 'cite', kind: 'file', path: 'src/x.rs', line_start: 1, line_end: 2, text: 'fn main() {\n    let s = "hi"; // yo' }])
})

test('file: fetches through apiFetch and reports a missing file', async () => {
  const urls = []
  const reply = r => ({ apiFetch: async u => { urls.push(u); return r } })
  const ok = mountIn(R.file, { path: 'a b.md' }, reply({ ok: true, status: 200, json: async () => ({ text: 'x\ny' }) }))
  const bad = mountIn(R.file, { path: 'no' }, reply({ ok: false, status: 404 }))
  await settle()
  assert.equal(urls[0], '/api/files/read?path=a+b.md&thread=t')
  assert.equal(ok.root.querySelectorAll('.fc-row').length, 2)
  assert.match(bad.root.textContent, /File not found/)
})

test('table: numeric sort, blanks last, filter', () => {
  const t = R.table.normalizeTable({ columns: ['name', 'n'], rows: [['b', '10'], ['a', '9'], ['c', '']] })
  assert.deepEqual(t.columns.map(c => c.align), ['left', 'right'])
  assert.deepEqual(R.table.sortRows(t.data, 1, 1).map(r => r[0]), ['a', 'b', 'c'])
  assert.deepEqual(R.table.sortRows(t.data, 1, -1).map(r => r[0]), ['b', 'a', 'c'])
  const { root } = mountIn(R.table, { columns: ['name', 'n'], rows: [['b', 10], ['a', 9]] })
  root.querySelectorAll('.ft-sort')[1].fire('click')
  assert.deepEqual(root.querySelector('tbody').children.map(r => r.textContent), ['a9', 'b10'])
  const input = root.querySelector('.ft-filter')
  input.value = 'B'
  input.fire('input')
  assert.deepEqual(root.querySelector('tbody').children.map(r => r.textContent), ['b10'])
})

test('chart: every type draws finite geometry; ticks cover the data; pie folds its tail', () => {
  const ticks = R.chart.niceTicks(3, 97)
  assert.ok(ticks[0] <= 3 && ticks.at(-1) >= 97)
  const pie = R.chart.pieParts(R.chart.normalizeChart({ type: 'pie', series: [{ values: range(1, 9) }] }))
  assert.equal(pie.length, 6)
  assert.equal(pie.reduce((n, p) => n + p.value, 0), 45)
  assert.equal(new Set(pie.map(p => p.slot)).size, 6, 'no colour repeats')
  for (const type of ['line', 'area', 'bar', 'pie']) {
    for (const series of [[{ name: 'A', values: [1, null, -3] }, { name: 'B', values: [2, 5, 4] }], [{ name: 'Z', values: [0, 0] }], []]) {
      const { root } = mountIn(R.chart, { type, x: ['a', 'b', 'c'], series })
      for (const n of root.querySelectorAll('path')) assert.doesNotMatch(n.getAttribute('d'), /NaN|undefined|Infinity/, `${type} ${n.getAttribute('d')}`)
      // A pie cannot show series A, whose total is negative.
      if (series.length > 1) assert.equal(root.querySelectorAll('.fch-key').length, type === 'pie' ? 1 : 2, type)
    }
  }
})

test('image: local sources only', () => {
  const allowed = R.image.imageUrl({ path: 'a.png' }, 't')
  assert.match(allowed, /^\/api\//)
  for (const src of ['https://evil.example/x.png', '//evil.example/x.png', 'javascript:alert(1)']) {
    assert.doesNotMatch(String(R.image.imageUrl({ src, url: src }, 't') || ''), /evil|javascript/, src)
  }
})

test('terminal: full and delta RowWire patching, colours, grid size, keys', () => {
  const t = R.terminal, scr = t.createScreen()
  assert.equal(scr.delta({ gen: 1, dirty_rows: [] }), false, 'a delta before the first full frame is refused')
  scr.full({ gen: 1, rows: 3, cols: 6, cursor: { r: 0, c: 2, shape: 0, blink: true, vis: true }, scroll: { len: 0, off: 0, vp: 3 }, lines: [{ runs: [[0, 2, 'ab', 0, 0, 0, 0]] }, { runs: [[0, 4, '日本', 0, 0, 0, 0]] }, {}] })
  assert.deepEqual(scr.take(), [0, 1, 2])
  assert.equal(scr.text(0).join(''), 'ab    ')
  assert.deepEqual(scr.text(1).slice(0, 5), ['日', '', '本', '', ' '], 'wide glyphs keep column indices')
  assert.equal(scr.delta({ gen: 2, cursor: { r: 2, c: 1 }, dirty_rows: [{ i: 1, runs: [[0, 1, 'z', 0, 0, 0, 0]] }] }), true)
  assert.deepEqual(scr.take().sort(), [0, 1, 2], 'changed row plus old and new cursor rows')
  assert.equal(scr.text(1).join('').trim(), 'z')
  assert.equal(scr.text(0).join('').trim(), 'ab', 'untouched rows survive')
  assert.equal(scr.cursor.blink, true, 'partial cursor updates merge')
  assert.equal(scr.delta({ gen: 3, dirty_rows: [{ i: 9 }] }), false, 'an out-of-range row asks for a full frame')
  const ansi = Array.from({ length: 16 }, (_, i) => `a${i}`)
  assert.equal(t.unpackColor(0, ansi, 'dflt'), 'dflt')
  assert.equal(t.unpackColor((1 << 24) | 3, ansi, ''), 'a3')
  assert.equal(t.unpackColor((2 << 24) | 196, ansi, ''), '#ff0000')
  assert.equal(t.unpackColor((2 << 24) | 232, ansi, ''), '#080808')
  assert.equal(t.unpackColor(3 * 2 ** 24 + 0x0a0b0c, ansi, ''), '#0a0b0c')
  assert.deepEqual(t.gridSize(816, 376, { w: 8, h: 18 }), { rows: 20, cols: 100 })
  assert.deepEqual(t.gridSize(1, 1, { w: 8, h: 18 }), { rows: 2, cols: 8 })
  assert.equal(t.keyRequest({ key: 'a' }), null)
  assert.deepEqual(t.keyRequest({ key: 'c', ctrlKey: true }), { key: 'c', mods: { shift: false, ctrl: true, alt: false }, action: 'press' })
  assert.equal(t.keyRequest({ key: '@', ctrlKey: true, altKey: true, getModifierState: () => true }), null, 'AltGr types text')
})

test('terminal: paints a stream, sends its size and keys, and never runs a proposed command itself', async () => {
  const posts = []
  let ctl
  const apiFetch = async (url, opts) => {
    if (opts.method === 'POST') { posts.push([url, JSON.parse(opts.body)]); return { ok: true, status: 200, json: async () => ({ id: 'new' }) } }
    return { ok: true, status: 200, body: new ReadableStream({ start(c) { ctl = c } }) }
  }
  const { root, view, events } = mountIn(R.terminal, { terminalId: 'x/1' }, { apiFetch, width: 816, height: 376 })
  await settle()
  const send = (event, data) => ctl.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
  send('full', { gen: 1, rows: 24, cols: 80, cursor: { r: 0, c: 0, shape: 0, vis: true }, scroll: { len: 0, off: 0, vp: 24 }, lines: [{ runs: [[0, 5, 'hello', 0, 0, 0, 0]] }] })
  await settle()
  paintFrames()
  assert.ok(root.querySelector('canvas').painted.some(c => c[0] === 'fillText' && c[1] === 'hello'))
  assert.deepEqual(posts[0], ['/api/terminal/x%2F1/resize', { rows: 20, cols: 100, xpixel: 800, ypixel: 360 }])
  const input = root.querySelector('textarea')
  input.fire('keydown', { key: 'Enter' })
  input.value = 'ls'
  input.fire('input')
  await settle()
  assert.deepEqual(posts.slice(1).map(p => p[1]), [{ key: { key: 'Enter', mods: { shift: false, ctrl: false, alt: false }, action: 'press' } }, { text: 'ls' }])
  send('exit', { exit_code: 3 })
  await settle()
  assert.equal(events.at(-1).exit_code, 3)
  view.destroy()

  posts.length = 0
  const offer = mountIn(R.terminal, { command: 'rm -rf /' }, { apiFetch })
  await settle()
  assert.deepEqual(posts, [])
  offer.root.querySelector('.fe-cite').fire('click')
  await settle()
  assert.equal(posts[0][0], '/api/terminal/open')
  assert.equal(posts[0][1].command, 'rm -rf /')
  offer.view.destroy()
})

// ----------------------------------------------------------------------------------------- fleet
const work = (id, harness_id, model_id, status, more = {}) => ({ id, harness_id, model_id, status, count: 1, title: `Task ${id}`, cpu_pm: 120, ram_mib: 512, elapsed_s: 90, project_id: 'p', agent_id: `ag-${id}`, thread_id: `th-${id}`, ...more })
const HOST = { cpu_pm: 420, ram_used_mib: 20480, ram_total_mib: 65536, disk_used_mib: 900000, disk_total_mib: 1000000, gpu_pm: 930, vram_used_mib: 9000, vram_total_mib: 24576, gpu_temp_c: 71, cpu_temp_c: 60 }
const FLEET = {
  machines: [
    { machine_id: 'a', hostname: 'alpha', state: 'online', is_local: true, form: 'desktop', host: HOST, workloads: [
      work('1', 'claude', 'opus', 'running'), work('2', 'antigravity', 'opus', 'waiting'), work('3', 'codex', 'astra', 'queued'), work('4', 'opencode', 'qwen', 'failed'), work('5', 'claude', 'opus', 'idle')] },
    { machine_id: 'b', hostname: 'beta', state: 'stale', age_ms: 65000, form: 'laptop', host: {}, workloads: [work('6', 'claude', 'opus', 'running', { count: 3 }), work('7', 'my-acp', '', 'waiting')] },
    { machine_id: 'c', hostname: 'gamma', state: 'legacy', form: 'server', host: { ...HOST, gpu_pm: -1 }, workloads: [work('8', 'codex', 'astra', 'running'), work('9', 'codex', 'astra', 'idle')] },
  ],
}
const OFFLINE = { machine_id: 'd', hostname: 'delta', state: 'offline', host: {}, workloads: [work('10', 'claude', 'opus', 'running')] }

test('fleet: 3 machines and 9 workloads give one incoming wire per visible row', () => {
  for (const expanded of [[], ['a', 'c']]) {
    const g = fl.buildFleetGraph(FLEET, { expanded })
    const into = key => g.wires.filter(w => w.to === key).length
    assert.equal(g.rows.size, expanded.length ? 9 : 7)
    for (const key of g.rows.keys()) assert.equal(into(key), 1, key)
    for (const m of g.models) assert.equal(into(m.key), 1, m.key)
    assert.equal(new Set(g.wires.map(w => w.key)).size, g.wires.length)
  }
})

test('fleet: a model shared by two harnesses becomes two nodes', () => {
  const g = fl.buildFleetGraph(FLEET)
  assert.deepEqual(g.models.filter(m => m.id === 'opus').map(m => m.harness).sort(), ['h|antigravity', 'h|claude'])
  assert.deepEqual(g.harnesses.map(x => x.lane), ['claude', 'antigravity', 'codex', 'opencode', 'acp'])
  const claude = g.harnesses[0]
  assert.deepEqual([claude.active, claude.total], [4, 5], 'counts include grouped agents')
  assert.equal(g.models.find(m => m.harness === 'h|my-acp').name, 'Default model')
  const on = fl.relatedKeys(g, 'm|claude|opus')
  assert.ok(on.has('h|claude') && on.has('w|a|1') && on.has('w|b|6') && on.has('x|b'))
  assert.ok(!on.has('w|a|2') && !on.has('m|antigravity|opus'))
})

test('fleet: offline machines keep a header and contribute no work', () => {
  const g = fl.buildFleetGraph({ machines: [...FLEET.machines, OFFLINE] })
  const card = g.machines.at(-1)
  assert.equal(card.headerOnly, true)
  assert.deepEqual([card.rows.length, card.total], [0, 0])
  assert.equal(g.harnesses[0].total, 5)
})

test('fleet: layout has no overlaps and wires end on their ports', () => {
  assert.equal(fl.columnsFor(891), null)
  assert.equal(fl.columnsFor(892).compact, true)
  assert.equal(fl.columnsFor(1107).compact, true)
  assert.equal(fl.columnsFor(1108).compact, false)
  const g = fl.buildFleetGraph(FLEET)
  for (const width of [892, 1108, 1600]) {
    const l = fl.layoutFleet(g, width)
    for (const list of [g.harnesses, g.models, g.machines]) {
      const boxes = list.map(n => l.rects.get(n.key)).sort((a, b) => a.y - b.y)
      boxes.forEach((b, i) => { assert.ok(b.y >= 0 && b.x + b.w <= width); if (i) assert.ok(b.y >= boxes[i - 1].y + boxes[i - 1].h) })
      assert.ok(l.height >= boxes.at(-1).y + boxes.at(-1).h)
    }
    for (const w of l.wires) {
      assert.doesNotMatch(w.d, /NaN|undefined/)
      const [x1, y1] = w.d.split(', ').at(-1).split(' ').map(Number)
      const card = g.machines.find(m => [...m.rows, m.idle?.key].includes(w.to))
      const to = l.rects.get(w.to), at = card ? l.rects.get(card.key) : null
      assert.deepEqual([x1, y1], at ? [at.x - fl.SIZE.port, at.y + to.y + to.h / 2] : [to.x - fl.SIZE.port, to.y + to.h / 2], w.key)
    }
  }
})

test('fleet: CSS sizes match the numbers the wires are computed from', () => {
  const css = cssAt(read('fleet.css'))
  const height = (sel, prop = 'height') => Number(new RegExp(`${sel.replace(/[.]/g, '\\.')} \\{[^}]*?[ ;]${prop}: (\\d+)px`).exec(css)[1])
  assert.equal(height('.flesh-fleet .ff-head'), fl.SIZE.header)
  assert.equal(height('.ff-progress'), fl.SIZE.progress)
  assert.equal(height('\n.ff-meters'), fl.SIZE.meters)
  assert.equal(height('\n.ff-port'), fl.SIZE.port * 2)
  assert.match(css, /\.ff-machine \{[^}]*border-radius: 28px[^}]*box-shadow: 0 6px 0 2px/)
  assert.match(css, /\.ff-node \{[^}]*border-radius: 18px[^}]*box-shadow: 0 4px 0 1px/)
  assert.match(css, /not\(\.is-on\) \{ opacity: 0\.22; \}/)
})

test('fleet: meters report tone, and unknown values stay blank', () => {
  const m = Object.fromEntries(fl.meters(HOST).map(x => [x.label, x]))
  assert.deepEqual([m.CPU.tone, m.DISK.tone, m.GPU.tone, m.HEAT.text], ['vital', 'warn', 'danger', '71°'])
  assert.deepEqual(fl.meters({}).map(x => [x.pct, x.text]), Array(6).fill([-1, '—']))
})

function fleetRig(width, snapshot = FLEET) {
  const events = [], container = new Element('div')
  const view = fl.createFleetView({ container, onEvent: e => events.push(e) })
  view.update(snapshot)
  const sync = w => view.sync({ surfaces: [surface(em.FLEET_SLOT, [0, 0, w, 800])] })
  layoutReads = 0
  sync(width)
  return { view, events, sync, root: view.el, byKey: k => view.el.querySelectorAll('[data-key]').find(x => x.dataset.key === k) }
}
test('fleet: a full-access machine can take a project before it has workloads', () => {
  const { view, byKey } = fleetRig(1200, { machines: [{ ...FLEET.machines[0], is_local: false, projects_ready: true, workloads: [] }] })
  assert.equal(byKey('x|a').querySelector('.ff-state').textContent, 'READY')
  view.destroy()
})

test('fleet view: draws every state, expands idle rows, jumps and pins', () => {
  const { view, events, root, byKey } = fleetRig(1200)
  assert.equal(layoutReads, 0)
  assert.equal(root.querySelectorAll('.ff-row').length, 7)
  assert.deepEqual([...new Set(root.querySelectorAll('.ff-row').map(r => r.dataset.status))].sort(), ['failed', 'queued', 'running', 'waiting'])
  assert.equal(byKey('x|b').querySelector('.ff-state').textContent, 'STALE 1m')
  assert.equal(root.querySelectorAll('.ff-wire').length, view.graph.wires.length)
  byKey('i|a').fire('click')
  assert.deepEqual(events.at(-1), { type: 'expand', machine_id: 'a', expanded: true })
  assert.equal(byKey('w|a|5').dataset.status, 'idle')
  byKey('w|b|6').fire('click')
  assert.deepEqual(events.at(-1), { type: 'jump', machine_id: 'b', project_id: 'p', agent_id: 'ag-6', thread_id: 'th-6' })
  byKey('h|codex').fire('click')
  assert.deepEqual(events.at(-1), { type: 'pin', key: 'h|codex' })
  assert.ok(byKey('w|c|8').classList.contains('is-on') && !byKey('w|a|1').classList.contains('is-on'))
  root.fire('keydown', { key: 'Escape' })
  assert.deepEqual(events.at(-1), { type: 'pin', key: '' })
  view.destroy()
})

test('fleet view: an update click only affects its machine and can be taken back while waiting', () => {
  const mesh = structuredClone(FLEET)
  const first = mesh.machines[0]
  Object.assign(first, { version: '0.2.0', hostname: 'desk-01', update: { phase: 'ready', available: true, target: '0.2.1' } })
  const { view, events, byKey } = fleetRig(1200, mesh)
  const button = byKey('x|a').querySelector('.ff-update')
  assert.equal(button.getAttribute('title'), 'Update desk-01 to v0.2.1')
  button.fire('click')
  first.update = { phase: 'waiting', note: 'Updates when its agents are done' }
  view.update(structuredClone(mesh))
  assert.equal(button.textContent, 'Cancel')
  button.fire('click')
  assert.deepEqual(events, [{ type: 'one', machine_id: 'a' }, { type: 'cancel', machine_id: 'a' }])
  view.destroy()
})

test('fleet view: updates reuse elements; narrow widths stack with inline paths', () => {
  const { view, sync, root, byKey } = fleetRig(1200)
  const row = byKey('w|a|1')
  const next = structuredClone(FLEET)
  next.machines[0].workloads[0].cpu_pm = 990
  next.machines[1].workloads.length = 1
  view.update(next)
  assert.equal(byKey('w|a|1'), row)
  assert.match(row.textContent, /CPU 99%/)
  assert.equal(byKey('w|b|7'), undefined)
  assert.equal(byKey('h|my-acp'), undefined, 'a harness with no work leaves')
  sync(600)
  assert.ok(root.classList.contains('is-stacked'))
  assert.equal(root.querySelectorAll('.ff-wire').length, 0)
  assert.equal(row.style.getPropertyValue('top'), '')
  assert.match(row.querySelector('.ff-lane').textContent, /Claude Code › opus/)
  view.sync({ surfaces: [] })
  assert.equal(root.style.getPropertyValue('display'), 'none')
  view.destroy()
})

// ------------------------------------------------------------------------------- attached images
test('attached images: shown whole, never blown up, never taller than the room', async () => {
  const { zoomHeight, fitRect, mixRect } = await import(new URL('attachments.js', DIR))
  assert.equal(zoomHeight(308, 87, 780, 360), 87)
  assert.equal(zoomHeight(1600, 800, 800, 600), 400)
  assert.equal(zoomHeight(1600, 1200, 800, 360), 360)
  assert.equal(zoomHeight(0, 0, 800, 360), 0)
  assert.deepEqual(fitRect([10, 20, 800, 360], 1600, 1200), [10, 20, 480, 360])
  assert.deepEqual(mixRect([0, 0, 36, 36], [10, 40, 436, 236], 0.5), [5, 20, 236, 136])
})
test('attached images: their slots are not taken for embeds', () => {
  assert.equal(em.isEmbedSlot(0x10010), true)
  assert.equal(em.isEmbedSlot(em.THUMB_SLOT_BASE + 20), false)
  assert.equal(em.isEmbedSlot(em.ZOOM_SLOT_BASE + 20), false)
  assert.equal(em.isEmbedSlot(em.FEEDBACK_SLOT), false)
})
test('glyph widths: as many per face as Blood expects', async () => {
  const { textAdvances } = await import(new URL('render.js', DIR))
  const all = textAdvances({ font: '', measureText: () => ({ width: 60 }) })
  const perFace = Number(/const MD_GLYPHS: u64 = (\d+)/.exec(readFileSync(new URL('../pkg/ui/markdown.blood', import.meta.url), 'utf8'))[1])
  assert.equal(all.length, 6 * perFace)
  assert.equal(all[0], 0.6)
})
test('the label of a small button keeps the tails of its letters', async () => {
  const { paintRun } = await import(new URL('render.js', DIR))
  const clips = [], state = { measureText: t => ({ width: t.length * 6, actualBoundingBoxAscent: 9 }), rect: (...r) => clips.push(r), fillText: (...t) => { state.at = t[2] } }
  const ink = new Proxy(state, { get: (o, k) => o[k] ?? (() => {}), set: (o, k, v) => { o[k] = v; return true } })
  // "Try again" as the goal bar sends it: 12.5 px text in a box of 12 px
  paintRun(ink, { text: 'Try again', face: 0, size: 12.5, align: 1, ink: '#fff', x: 100, y: 721, w: 60, h: 12, bounds: [0, 0, 0, 0] }, 1)
  const [, top, , height] = clips.at(-1)
  assert.ok(top + height >= state.at + 12.5 * 0.25, `cut at ${top + height}, the baseline is ${state.at}`)
  assert.ok(top <= state.at - 9, 'cut at the top')
})

// ---------------------------------------------------------------------------------- feedback
test('an open page loads a new version once, when nothing is lost, and returns to the same chat', async () => {
  const { createPageRefresh } = await import(new URL('fresh.js', DIR))
  const kept = new Map(), store = { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) }
  let version = 'a', clock = 0, point = '', loads = 0
  const make = () => createPageRefresh({ build: async () => version, resumePoint: () => point, reload: () => loads++, store, hidden: () => false, now: () => clock })
  const page = make()
  assert.equal(page.start(), '')
  await page.check(); clock = 60000; point = 'chat'
  assert.equal(page.tick(), false, 'same version')
  version = 'b'; await page.check(); page.touch()
  assert.equal(page.tick(), false, 'the user is busy')
  clock += 9000; point = ''
  assert.equal(page.tick(), false, 'half finished text')
  point = 'chat'
  assert.equal(page.tick(), true); assert.equal(loads, 1)
  const again = make()
  assert.equal(again.start(), 'chat')
  assert.equal(make().start(), '', 'the place is used once')
  version = 'c'; await again.check(); version = 'b'; clock += 9000
  assert.equal(again.tick(), true, 'the next version loads too'); assert.equal(loads, 2)
})

test('feedback: the GitHub address stays short enough and whole', async () => {
  const { issueUrl, MARK } = await import(new URL('feedback.js', DIR))
  const short = new URL(issueUrl('Tabs & "more"', 'Line one\nline #2 + % 🩸'))
  assert.equal(short.origin + short.pathname, 'https://github.com/jens-hj/flesh/issues/new')
  assert.equal(short.searchParams.get('title'), 'Tabs & "more"')
  assert.equal(short.searchParams.get('body'), `Line one\nline #2 + % 🩸\n\n${MARK}`)
  const long = new URL(issueUrl('title', '🩸'.repeat(5000)))
  assert.ok(long.href.length <= 7500)
  assert.equal(long.searchParams.get('title'), 'title')
  assert.equal(long.searchParams.has('body'), false)
})

test('a menu that opens beside the pointer picks nothing until the pointer moves', async () => {
  const win = globalThis.window, memory = new WebAssembly.Memory({ initial: 1 })
  const slices = ['Steer now', 'Edit', 'Select', 'Remove'].map(label => ({ label, action: label, danger: false, icon: 'edit', confirm: false, subs: [] }))
  const state = new TextEncoder().encode(JSON.stringify({ open: true, title: 'Queue #2', cx: 1257, cy: 400, px: 1257, py: 400, slices }))
  const read = (_, ptr) => { new Uint8Array(memory.buffer, ptr).set(state); return state.length }
  globalThis.window = {
    innerWidth: 1300, innerHeight: 860, addEventListener() {}, removeEventListener() {},
    __fleshWasm: { handle: 1, exports: { memory, blood_alloc: () => 16, blood_free() {}, flesh_get_radial_state: read, flesh_is_radial_open: () => 1 } },
  }
  try {
    const { createRadialOverlay } = await import(new URL('radial_overlay.js', DIR))
    const surface = new Element('canvas')
    const pick = (...moves) => {
      const menu = createRadialOverlay(surface)
      menu.sync()
      assert.ok(menu.isOpen())
      for (const at of moves) menu.onMove(...at)
      const got = menu.commit(...(moves.at(-1) ?? [1257, 400]))
      menu.destroy()
      return got
    }
    assert.equal(pick(), '')
    assert.equal(pick([1260, 402]), '')
    assert.equal(pick([1267, 400]), 'Edit')
    assert.equal(pick([1267, 400], [1257, 400]), 'Edit')
  } finally { globalThis.window = win; frames.length = 0 }
})

test('a tooltip stays whole inside the window, and beside its button', async () => {
  const { placeTooltip } = await import(new URL('tooltip.js', DIR))
  assert.deepEqual(placeTooltip(600, 800, 200, 28, 1300, 860), [500, 764])
  assert.deepEqual(placeTooltip(30, 800, 200, 28, 1300, 860), [10, 764]) // left edge
  assert.deepEqual(placeTooltip(1280, 800, 200, 28, 1300, 860), [1090, 764]) // right edge
  assert.deepEqual(placeTooltip(600, 20, 200, 28, 1300, 860), [500, 54]) // no room above
  for (const x of [0, 26, 200, 389]) for (const y of [0, 40, 400, 799]) {
    const [left, top] = placeTooltip(x, y, 370, 60, 390, 800)
    assert.ok(left >= 10 && left + 370 <= 380 && top >= 8 && top + 60 <= 792, `${x},${y}: ${left},${top}`)
  }
})

test('a tooltip is the last thing in the page, above the text fields', async () => {
  const win = globalThis.window, memory = new WebAssembly.Memory({ initial: 1 })
  let tip = { text: 'Attach files', x: 300, y: 700 }
  const read = (_, ptr) => { const b = new TextEncoder().encode(tip ? JSON.stringify(tip) : ''); new Uint8Array(memory.buffer, ptr).set(b); return b.length }
  globalThis.window = { __fleshWasm: { handle: 1, exports: { memory, blood_alloc: () => 16, blood_free() {}, flesh_get_tooltip: read } } }
  try {
    const { createTooltip } = await import(new URL('tooltip.js', DIR))
    const surface = new Element('div')
    surface.append(new Element('canvas'), new Element('textarea'))
    const view = createTooltip(surface), el = surface.children.at(-1)
    view.sync(1, 1300, 860)
    assert.equal(el.className, 'flesh-tip')
    assert.equal(el.textContent, 'Attach files')
    assert.equal(el.style.display, 'block')
    tip = null
    view.sync(1, 1300, 860)
    assert.equal(el.style.display, 'none')
    view.destroy()
    assert.equal(surface.children.length, 2)
  } finally { globalThis.window = win }
  const css = readFileSync(new URL('../index.html', DIR), 'utf8'), plate = /\.flesh-tip \{[^}]*\}/.exec(css)[0]
  assert.ok(Number(/z-index: (\d+)/.exec(plate)[1]) > 0)
  // Opaque in every theme, with a hard shadow
  const fills = [...css.matchAll(/--tip-bg: (.*);/g)].map(m => m[1]), shades = [...css.matchAll(/--tip-shade: (.*);/g)].map(m => m[1])
  assert.equal(fills.length, 4)
  for (const fill of fills) assert.match(fill, /^#[0-9a-f]{6}$/)
  assert.equal(shades.length, 4)
  assert.match(plate, /box-shadow: 0 calc\(4px \* var\(--ui-scale, 1\)\) 0 0 var\(--tip-shade\);/)
})

// WebKitGTK stretches the picture of an element with a scale(), so its text goes soft; so does text between two pixels
const atRealSize = (el, [x, y, w, h], s, dpr, where) => {
  const at = /^translate3d\(([-\d.]+)px, ?([-\d.]+)px, ?0\)$/.exec(el.style.transform)
  assert.ok(at, `${where}: ${el.style.transform}`)
  for (const [got, want] of [[at[1], x], [at[2], y]]) {
    assert.ok(Math.abs(got * dpr - Math.round(got * dpr)) < 0.02, `${where}: ${got} is between two pixels`)
    assert.ok(Math.abs(got - want * s) <= 0.51 / dpr, `${where}: ${got} is not at ${want * s}`)
  }
  assert.ok(Math.abs(parseFloat(el.style.width) - w * s) <= 1.01 / dpr && Math.abs(parseFloat(el.style.height) - h * s) <= 1.01 / dpr, `${where}: ${el.style.width} x ${el.style.height}`)
}
const everySize = run => {
  const old = globalThis.devicePixelRatio
  try {
    for (const dpr of [1, 1.25, 1.5, 2]) for (const s of [0.75, 0.9, 1, 1.1, 1.25, 1.5, 2]) for (const [w, h] of [[2560, 1440], [1301, 861], [390, 801]]) {
      globalThis.devicePixelRatio = dpr
      run([14.5, h / s - 100, w / s - 37.25, 58.75], s, dpr, `${w}x${h}, ${s * 100}%, pixel ratio ${dpr}`)
    }
  } finally { globalThis.devicePixelRatio = old }
}

test('the composer lies on whole pixels and is never stretched', async () => {
  const { createMarkdownPromptOverlay } = await import(new URL('md_editor.js', DIR)), { ROLE } = await import(new URL('abi.js', DIR))
  const surface = new Element('div'), view = createMarkdownPromptOverlay(surface, null)
  everySize((rect, s, dpr, where) => {
    view.sync({ controls: [{ id: 1n, role: ROLE.textField, flags: 0, name: 'Ask anything', rect }] }, s)
    const style = {}
    for (const k of ['transform', 'width', 'height']) style[k] = view.wrap.style[k] ?? view.wrap.style.getPropertyValue(k)
    atRealSize({ style }, rect, s, dpr, where)
  })
})

test('other text fields and buttons lie on whole pixels and are never stretched', async () => {
  document.getElementById ??= () => null // host.js looks for its page when it loads
  const { semantics } = await import(new URL('host.js', DIR)), { ROLE } = await import(new URL('abi.js', DIR))
  const surface = new Element('div'), boxes = [new Element('div'), new Element('div')]
  surface.append(...boxes)
  let scale = 1
  const sync = semantics(...boxes, () => {}, () => {}, null, () => scale)
  everySize((rect, s, dpr, where) => {
    scale = s
    const at = (id, role, flags) => ({ id, role, flags, name: `c${id}`, value: '', rect })
    sync({ controls: [at(1n, ROLE.textField, 0), at(2n, ROLE.button, 0)], focus: 0n }, false)
    assert.equal(boxes[0].children.length, 2)
    for (const el of boxes[0].children) atRealSize(el, rect, s, dpr, where)
    for (const box of boxes) assert.ok(!box.style.transform)
  })
})

test('the tooltip is at its real size and stays inside the window at every interface size', async () => {
  const { createTooltip } = await import(new URL('tooltip.js', DIR)), win = globalThis.window, memory = new WebAssembly.Memory({ initial: 1 })
  let tip
  const read = (_, ptr) => { const b = new TextEncoder().encode(JSON.stringify(tip)); new Uint8Array(memory.buffer, ptr).set(b); return b.length }
  globalThis.window = { __fleshWasm: { handle: 1, exports: { memory, blood_alloc: () => 16, blood_free() {}, flesh_get_tooltip: read } } }
  try {
    const surface = new Element('div'), view = createTooltip(surface), el = surface.children[0]
    everySize((rect, s, dpr, where) => {
      const w = (rect[0] + rect[2] + 22.75), h = rect[1] + 100
      el.offsetWidth = Math.round(120 * s); el.offsetHeight = Math.round(28 * s)
      for (const x of [20, w / 2, w - 20]) {
        tip = { text: 'Attach files', x, y: h - 55 }
        view.sync(s, w, h)
        const tw = el.offsetWidth / s, th = el.offsetHeight / s
        el.style.width = `${el.offsetWidth}px`; el.style.height = `${el.offsetHeight}px`
        const near = [Math.max(10, Math.min(x - tw / 2, w - tw - 10)), h - 55 - th - 8, tw, th]
        atRealSize(el, near, s, dpr, where)
      }
    })
  } finally { globalThis.window = win }
})

test('nothing on the page is stretched, so no text goes soft in the Linux app', () => {
  const css = [readFileSync(new URL('../index.html', DIR), 'utf8').replace(/@keyframes [^{]*\{(?:[^{}]*\{[^}]*\})*\s*\}/g, '')] // they end at scale(1)
  const files = readdirSync(DIR, { recursive: true }).filter(f => /\.(js|css)$/.test(f))
  for (const [name, text] of [['index.html', css[0]], ...files.map(f => [f, readFileSync(new URL(f, DIR), 'utf8')])]) {
    const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$|\s\/\/ .*$/gm, '')
    // A component writes its own sizes, so its frame gets one zoom. That lays the text out anew and leaves it sharp
    const own = name === 'embeds/component.js' ? 'body{zoom:${size = ctx.uiScale ?? 1}}' : ''
    const found = code.replace(own, '').split('\n').filter(l => /(?<![.\w])(?:scale(?:3d|X|Y)?|matrix(?:3d)?)\(|(?:^|[\s;{'"])(?:zoom|scale)\s*:\s*[^;]*(?:var\(|\$\{|\d)|style\.(?:zoom|scale)\b/.test(l))
    assert.deepEqual(found, [], `${name}: use var(--ui-scale) and surfaceStyle instead`)
  }
})

test('the composer measures its height in window points at every interface size', async () => {
  const { createMarkdownPromptOverlay } = await import(new URL('md_editor.js', DIR)), { ROLE } = await import(new URL('abi.js', DIR))
  const win = globalThis.window, sent = [], memory = new WebAssembly.Memory({ initial: 1 })
  globalThis.window = { __fleshWasm: { handle: 1, exports: { memory, blood_alloc: () => 16, blood_free() {}, flesh_set_prompt: (_, ptr, n, h) => sent.push(h) } } }
  try {
    const view = createMarkdownPromptOverlay(new Element('div'), null), ta = view.textarea
    const at = s => view.sync({ controls: [{ id: 1n, role: ROLE.textField, flags: 0, name: 'Ask anything', rect: [10, 10, 500, 100] }] }, s)
    ta.value = 'three lines'
    for (const s of [1, 0.75, 1.5]) {
      ta.scrollHeight = Math.round(77 * s)
      at(s)
      const h = sent.at(-1)
      assert.ok(h * s >= ta.scrollHeight && h < 80, `${s}: ${h}`)
    }
    const n = sent.length
    at(1.5)
    assert.equal(sent.length, n) // nothing changed
  } finally { globalThis.window = win }
})

/** Toasts on a clock that only `pass` moves. */
async function withToasts(run) {
  const { createToasts, createUndoToast } = await import(new URL('toasts.js', DIR))
  const real = [globalThis.setTimeout, globalThis.clearTimeout], timers = new Map(), page = new Node()
  let now = 0, n = 0
  globalThis.setTimeout = (fn, ms) => { timers.set(++n, { fn, at: now + ms }); return n }
  globalThis.clearTimeout = id => timers.delete(id)
  const pass = ms => {
    for (const end = now + ms; ;) {
      const [id, t] = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0] ?? []
      if (!t) { now = end; return }
      now = t.at; timers.delete(id); t.fn()
    }
  }
  const host = page.appendChild(new Element('div')), closed = [], toasts = createToasts({ host, onClose: id => closed.push(id) })
  const hide = on => { document.hidden = on; document.fire('visibilitychange') }
  try { await run({ createUndoToast, toasts, host, closed, pass, hide }) } finally { [globalThis.setTimeout, globalThis.clearTimeout] = real; document.hidden = false }
}

test('a toast leaves by itself, but not while someone is at it or the page is hidden', () => withToasts(({ toasts, host, closed, pass, hide }) => {
  const cards = () => host.children.length
  toasts.show({ id: 'n1', title: 'Built' })
  toasts.show({ id: 'bad', level: 'error', title: 'Broken' })
  toasts.show({ id: 'warn', level: 'warning', title: 'Careful' })
  pass(8900); assert.equal(cards(), 3)
  pass(300); assert.equal(cards(), 2)
  assert.deepEqual(closed, ['n1'])
  pass(1e6); assert.equal(cards(), 2) // errors and warnings wait to be closed
  toasts.close('bad', false); toasts.close('warn'); pass(200)
  assert.deepEqual([cards(), closed], [0, ['n1', 'warn']])

  const go = (enter, leave) => {
    toasts.show({ id: 'l', local: true, title: 'x', ms: 12000, action: { label: 'Undo', run() {} } })
    pass(11900); enter(host.children[0]); pass(60000)
    assert.equal(cards(), 1)
    leave(host.children[0]); pass(11900); assert.equal(cards(), 1)
    pass(300); assert.equal(cards(), 0)
  }
  go(c => c.fire('pointerenter', { pointerType: 'mouse' }), c => c.fire('pointerleave'))
  go(() => hide(true), () => hide(false))
  const button = c => c.querySelector('.flesh-toast-action')
  const byKeys = el => { el.matches = sel => sel === ':focus-visible' || Element.prototype.matches.call(el, sel); el.fire('focusin') }
  go(c => { byKeys(button(c)) }, c => button(c).fire('focusout', { relatedTarget: null }))
  // From one of its buttons to the other is still there
  toasts.show({ id: 'l', local: true, title: 'x', action: { label: 'Undo', run() {} } })
  const c = host.children[0]
  byKeys(button(c)); button(c).fire('focusout', { relatedTarget: c.querySelector('.flesh-toast-close') })
  pass(60000); assert.equal(cards(), 1)
  c.querySelector('.flesh-toast-close').onclick(); pass(200)
  // A finger that lifted, or a click, does not hold it
  toasts.show({ id: 'l', local: true, title: 'x', action: { label: 'Undo', run() {} } })
  host.children[0].fire('pointerenter', { pointerType: 'touch' }); button(host.children[0]).fire('focusin')
  pass(9200)
  assert.deepEqual([cards(), closed], [0, ['n1', 'warn']]) // the daemon hears nothing of a local one
}))

test('there is one undo toast, once for each change', () => withToasts(({ createUndoToast, toasts, host, closed, pass }) => {
  let notice = null, pressed = 0
  const sync = createUndoToast({ toasts, read: () => notice, press: () => pressed++ })
  const text = () => host.children.map(c => c.querySelector('.flesh-toast-title').textContent + '|' + (c.querySelector('.flesh-toast-text')?.textContent ?? '') + '|' + c.querySelector('.flesh-toast-action').textContent)
  sync(); assert.deepEqual(text(), [])
  notice = { id: '1', title: 'This workspace was reset', body: '', action: 'Undo' }
  sync(); sync()
  assert.deepEqual(text(), ['This workspace was reset||Undo'])
  const card = host.children[0]
  card.querySelector('.flesh-toast-action').onclick()
  assert.equal(pressed, 1)
  // Undone while it is open: the same toast says so and starts its time anew
  pass(11000)
  notice = { id: '2', title: 'The earlier workspace is back', body: '', action: 'Redo' }
  sync(); pass(11000)
  assert.deepEqual([text(), host.children[0] === card], [['The earlier workspace is back||Redo'], true])
  notice = { id: '3', title: 'This workspace now uses the template Minimal', body: 'Your other tabs were left alone', action: 'Undo' }
  sync()
  assert.deepEqual(text(), ['This workspace now uses the template Minimal|Your other tabs were left alone|Undo'])
  // Closed: the next polls do not bring it back
  card.querySelector('.flesh-toast-close').onclick(); sync(); pass(500); sync()
  assert.deepEqual(text(), [])
  // The next change does, even while the last one still fades, and leaving the project takes it along
  notice = { ...notice, id: '4' }; sync()
  toasts.close('workspace-undo'); notice = { ...notice, id: '5' }; sync()
  assert.equal(host.children.length, 1)
  pass(200); assert.equal(host.children.length, 1)
  const last = notice
  notice = null; sync(); pass(200); assert.deepEqual(text(), [])
  notice = last; sync(); assert.deepEqual(text(), [])
  assert.deepEqual(closed, [])
}))

const SIZES = [0.75, 1, 1.5, 2]
/** `[selector, declarations]` of every rule, also those inside @media. */
const rulesOf = css => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => [m[1].trim().replace(/\s+/g, ' '), m[2]])
// Drawings with a viewBox grow as a whole, and one pixel hides text that only screen readers get
const OWN_SIZE = /^\.(ff-wire|fch-(label|line|dot|slice))\b|^\.flesh-sr$/

test('text and boxes of real elements follow the interface size', () => {
  const page = /<style>([\s\S]*?)<\/style>/g, html = read('../index.html')
  const inPage = rulesOf([...html.matchAll(page)].map(m => m[1]).join('\n'))
    .filter(([sel]) => /flesh-|\.fmd-|#access input|#drop-overlay|#error/.test(sel))
  assert.ok(inPage.length > 40)
  const off = []
  for (const [file, rules] of [['index.html', inPage], ...CSS.map(f => [f, rulesOf(read(f))])]) {
    for (const [sel, body] of rules) {
      if (OWN_SIZE.test(sel)) continue
      const text = body.replace(/max\(16px, /g, '(') // iOS zooms the page into smaller fields
      const lengths = s => cssAt(text, s).match(/-?[\d.]+px/g)?.map(parseFloat) ?? []
      const full = lengths(1)
      for (const s of SIZES) lengths(s).forEach((v, i) => { if (Math.abs(v - full[i] * s) > 0.001) off.push(`${file} ${sel}: ${full[i]}px is ${v}px at ${s * 100}%`) })
    }
  }
  assert.deepEqual(off, [])
})

test('icons, status marks and the Cite button follow the interface size', async () => {
  const { createStatusMarks } = await import(new URL('status_marks.js', DIR))
  const { createTextSelectionOverlay } = await import(new URL('selection.js', DIR))
  for (const size of [12, 14]) for (const s of SIZES) assert.equal(cssAt(icons.icon('close', size).style.getPropertyValue('width'), s), `${size * s}px`)
  const old = globalThis.devicePixelRatio, layer = new Element('div')
  layer.ownerDocument = document
  try {
    for (const dpr of [1, 1.25, 2]) for (const s of SIZES) {
      globalThis.devicePixelRatio = dpr
      const marks = createStatusMarks({ under: layer, over: layer, read: () => [0], win: { devicePixelRatio: dpr, performance, requestAnimationFrame() {}, cancelAnimationFrame() {}, clearTimeout() {}, setTimeout() {} } })
      const mark = marks.mark()
      layer.append(mark.el)
      mark.el.isConnected = true
      mark.set('settled')
      marks.sync({ surfaces: [] }, s)
      assert.ok(Math.abs(parseFloat(mark.el.style.width) - 14 * s) <= 0.51 / dpr, `${s}: ${mark.el.style.width}`)
      assert.equal(mark.el.width, Math.round(parseFloat(mark.el.style.width) * dpr), 'one canvas pixel for each screen pixel')
      marks.destroy()
    }
  } finally { globalThis.devicePixelRatio = old }
  assert.doesNotMatch(read('selection.js'), /<svg width=/)
  assert.equal(typeof createTextSelectionOverlay, 'function')
})

test('fleet view: cards, text and wires grow together, also while it is open', () => {
  const { view, root, byKey } = fleetRig(1200), old = globalThis.devicePixelRatio
  const at = (el, k) => parseFloat(el.style.getPropertyValue(k))
  try {
    for (const dpr of [1, 1.25, 2]) for (const width of [1200, 960]) for (const s of [...SIZES, 1]) {
      globalThis.devicePixelRatio = dpr
      view.sync({ surfaces: [surface(em.FLEET_SLOT, [0, 0, width, 800])] }, s)
      const where = `${width} at ${s * 100}%, pixel ratio ${dpr}`, near = (a, b, what, px = 1) => assert.ok(Math.abs(a - b) <= px / dpr, `${where}: ${what} ${a}, not ${b}`)
      assert.equal(root.classList.contains('is-stacked'), false, where)
      assert.equal(root.classList.contains('is-compact'), width < 1108, `${where}: columns depend on the room in window points`)
      const want = fl.layoutFleet(view.graph, width), svg = root.querySelector('.ff-wires')
      assert.equal(svg.getAttribute('viewBox'), `0 0 ${want.width} ${want.height}`)
      near(Number(svg.getAttribute('width')), want.width * s, 'wires')
      near(Number(svg.getAttribute('height')), want.height * s, 'wires')
      for (const [key, r] of want.rects) for (const [k, v] of [['left', r.x], ['top', r.y], ['width', r.w], ['height', r.h]]) {
        const got = at(byKey(key), k)
        near(got, v * s, `${key} ${k}`)
        assert.ok(Math.abs(got * dpr - Math.round(got * dpr)) < 0.02, `${where}: ${key} is between two pixels`)
      }
      for (const w of view.layout.wires) {
        const [x, y] = w.d.split(', ').at(-1).split(' ').map(v => v * s), card = view.graph.machines.find(m => [...m.rows, m.idle?.key].includes(w.to))
        const to = byKey(w.to), box = card ? byKey(card.key) : to
        near(x, at(box, 'left') - fl.SIZE.port * s, `${w.key} end`, 1.5)
        near(y, (card ? at(box, 'top') : 0) + at(to, 'top') + at(to, 'height') / 2, `${w.key} end`, 1.5)
      }
      byKey('i|a').fire('click') // folds the idle rows in or out
    }
  } finally { globalThis.devicePixelRatio = old; view.destroy() }
})

test('embeds get the interface size, and report their height again when it changes', async () => {
  const seen = [], sent = [], old = globalThis.ResizeObserver
  let watch
  globalThis.ResizeObserver = class { constructor(fn) { watch = fn } observe(el) { queueMicrotask(() => watch([{ target: el, borderBoxSize: [{ blockSize: 300 }] }])) } unobserve() {} disconnect() {} }
  try {
    const host = em.createEmbedHost({
      container: new Element('div'), onEvent() {}, onMeasured: (slot, h16) => sent.push(h16 / 16),
      renderers: { table: async () => ({ mount: (root, ctx) => ({ resize: () => seen.push(ctx.uiScale) }) }) },
    })
    // The same pixels each time: 900 / s window points across
    for (const s of SIZES) { host.sync({ surfaces: [surface(S1, [0, 0, 900 / s, 400 / s])] }, s, { descriptors: [desc(S1, 'table', {})] }); await settle() }
    assert.deepEqual(seen, SIZES.slice(1))
    assert.deepEqual(sent.map(v => Math.round(v)), SIZES.map(s => Math.round(300 / s)))
    host.destroy?.()
  } finally { globalThis.ResizeObserver = old }
})

test('a card fits its measured content and keeps its size when scrolled between pixels', async () => {
  const slot = 0x10010, old = globalThis.devicePixelRatio, natural = 201.75
  try {
    for (const dpr of [1, 1.25, 1.5, 2]) for (const s of [...SIZES, 1.25]) {
      globalThis.devicePixelRatio = dpr
      const { host, log } = hostRig({ table: async () => ({ mount(root, ctx) {
        ctx.measured(natural - 1)
        ctx.measured(natural)
        ctx.measured(natural - 1)
        return {}
      } }) })
      const descriptors = [desc(slot, 'table')]
      const rect = [281, 143, 301.25, 200]
      const sync = () => host.sync({ surfaces: [surface(slot, rect)] }, s, { descriptors })
      sync()
      await settle()
      assert.equal(log.measured.length, 2, 'accept small increases without bouncing back')
      rect[3] = log.measured.at(-1)[1] / 16
      sync()
      const { w, h } = em.surfaceStyle(surface(slot, rect), s, dpr)
      assert.ok(h >= natural && h < natural + 1 / dpr + 0.01)
      assert.ok(w <= rect[2] * s && w > rect[2] * s - 1 / dpr)
      log.resized.length = 0
      for (let i = 0; i < 32; i++) {
        rect[0] += 1 / 16
        rect[1] -= 1 / 16
        sync()
      }
      assert.deepEqual(log.resized, [], `scrolling resized a card at scale ${s} and pixel ratio ${dpr}`)
      host.destroy()
    }
  } finally { globalThis.devicePixelRatio = old }
})

test('a chart draws in window points, and its picture grows', () => {
  for (const s of SIZES) {
    const { root } = mountIn(R.chart, { type: 'line', height: 200, series: [{ name: 'a', values: [1, 2, 3] }] }, { width: 600 * s, uiScale: s })
    const svg = root.querySelector('.fch-svg')
    assert.equal(svg.getAttribute('viewBox'), '0 0 600 200')
    assert.deepEqual([svg.getAttribute('width'), svg.getAttribute('height')].map(Number), [600 * s, 200 * s])
  }
})

test('a terminal fits as many cells at every interface size, in larger letters', async () => {
  for (const s of SIZES) {
    const cell = { w: 8 * s, h: 18 * s }
    assert.deepEqual(R.terminal.gridSize(816 * s, 376 * s, cell, 8 * s), { rows: 20, cols: 100 })
  }
  assert.doesNotMatch(read('embeds/terminal.js').replace(/^const FONT_PX.*$/m, ''), /FONT_PX(?! \* (ctx\.uiScale|LINE))/)
})

test('an HTML preview keeps its own sizes', () => {
  const style = { getPropertyValue: k => (k === '--cite-shadow' ? '0 calc(4px * 1.5) 0 calc(2px * 1.5) rgba(0, 0, 0, 0.42)' : '') }
  assert.match(R.html.themeCss(style, false), /--cite-shadow:0 4px 0 2px rgba\(0, 0, 0, 0\.42\)/)
})

test('fleet: idle placeholders from older peers never create a provider or inflate counts', () => {
  const g = fl.buildFleetGraph({ machines: [{ ...FLEET.machines[0], workloads: [
    work('empty', '', '', 'idle'), work('old', 'claude', '', 'archived'),
    work('idle', 'codex', '', 'idle'), work('busy', '', '', 'running'),
  ] }] }, { expanded: ['a'] })
  assert.equal(g.rows.size, 2)
  assert.ok(g.rows.has('w|a|busy') && g.rows.has('w|a|idle'))
  assert.equal(g.machines[0].total, 2)
})

test('embeds: modal option makes custom embeds inert and blocks frame menu while open', async () => {
  let menuCtx = null
  const menus = []
  const container = new Element('div')
  const host = em.createEmbedHost({
    container,
    onFrameMenu: at => menus.push(at),
    renderers: { component: async () => ({ fill: true, mount: (root, ctx) => { menuCtx = ctx; return {} } }) },
  })
  const d = [desc(S1, 'component', { name: 'progress' })]
  const f = { modal: false, surfaces: [surface(S1, [100, 100, 400, 470])] }
  host.sync(f, 1, { descriptors: d })
  await settle()
  const el = container.children[0]
  assert.equal(el.hasAttribute('inert'), false)
  menuCtx.menu({ clientX: 200, clientY: 200 })
  assert.equal(menus.length, 1)

  // Opening the radial menu passes modal: true even when frame.modal is false
  host.sync(f, 1, { modal: true, descriptors: d })
  assert.equal(el.hasAttribute('inert'), true)
  assert.equal(el.style.getPropertyValue('pointer-events'), 'none')
  menuCtx.menu({ clientX: 150, clientY: 200 })
  assert.equal(menus.length, 1, 'frame menu must not re-fire while embed is inert')

  // Closing the radial menu restores interactivity
  host.sync(f, 1, { modal: false, descriptors: d })
  assert.equal(el.hasAttribute('inert'), false)
  assert.equal(el.style.getPropertyValue('pointer-events'), 'auto')
  host.destroy()
})

for (const timing of ['mesh before paint', 'paint before collection', 'editing a queued message'])
test('drafts: trap during ' + timing + ' restores only the last collected draft', async () => {
  const { createDrafts } = await import(new URL('drafts.js', DIR))
  const store = new Map(), released = [], saved = []
  const env = {
    now: () => 1000,
    setTimeout: () => 1,
    clearTimeout() {},
    id: () => 'line-1',
    store: {
      get length() { return store.size },
      key: i => [...store.keys()][i] ?? null,
      getItem: k => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k),
    },
    locks: {
      request: (name, _opts, fn) => {
        const p = fn({})
        if (p && typeof p.then === 'function') p.then(() => released.push(name))
        return Promise.resolve()
      },
    },
  }
  let wasmDead = false, active = '', changed = [], restored
  const make = () => createDrafts({
    env,
    apiFetch: async (path, opts) => {
      if (path === '/api/drafts/save') { saved.push(JSON.parse(opts.body)); return { ok: false, status: 503 } }
      return { ok: true, status: 200, json: async () => ({ rev: 0, shown: { line: '', n: 0, at: 0, draft: { text: '', attachments: [], citations: [] } }, others: [], missing: [], marks: [] }) }
    },
    read: () => {
      if (wasmDead) throw Error('WASM is dead')
      return JSON.stringify({ local: 'm1', active, open: active + '|main/alpha', changed: changed.splice(0), swap: false })
    },
    push(name, json) {
      if (wasmDead) throw Error('WASM is dead')
      if (name === 'flesh_draft_arrived' && JSON.parse(json).draft) restored = JSON.parse(json)
    },
    settled: () => 0,
    field: () => null,
  })
  const drafts = make()
  await drafts.start()
  const draft = { text: 'Original draft', attachments: [], citations: [] }
  changed.push({ key: '|main/alpha', draft })
  drafts.refresh()
  await settle()
  if (timing === 'mesh before paint') {
    active = 'm2'
    drafts.refresh()
  }
  const copies = [...store], requests = saved.length
  wasmDead = true
  // The field may already belong to another chat or contain a queue edit.
  drafts.preserve(timing === 'mesh before paint' ? draft.text : timing === 'paint before collection' ? 'Other machine' : 'Waiting 2')
  await settle()
  assert.deepEqual([...store], copies)
  assert.equal(saved.length, requests)
  assert.equal(released.length, 1)
  active = ''
  wasmDead = false
  const reload = make()
  await reload.start()
  reload.preserve()
  assert.equal(restored.key, '|main/alpha')
  assert.deepEqual(restored.draft, draft)
  assert.ok(saved.every(s => s.machine === 'm1' && s.draft.text === draft.text))
})
