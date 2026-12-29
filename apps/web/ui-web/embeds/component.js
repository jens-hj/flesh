// A custom component of the workspace, in a locked frame. Threat model: its code is untrusted.
//   * The frame has an opaque origin and holds only FLESH's own code (component_frame.js). The component's code runs in a
//     worker inside it and answers with text. It never gets this page, its key, its storage or the network.
//   * The page talks to the frame through one MessagePort, handed over on the first load. A second load tears it down.
//   * The only thing a frame can ask for is "the user pressed me". What that does was decided by the workspace.
//   * It can still be slow or use a lot of memory. When a page ends without saying goodbye, the part that was to blame
//     waits for a start, by the user or by an agent (`components.start`). See "Ends without a goodbye".
import { h, icon } from '../icons.js'
import { SANDBOX } from './html.js'
import { frameDocument, runtime } from './component_frame.js'

export const fill = true
const PRESS_GAP_MS = 400

/** Names a component may use for colours and fonts, and the page's own names for them. */
export const THEME_VARS = Object.freeze({
  fg: '--fg', muted: '--fg-muted', dim: '--fg-subtle', bg: '--bg-app', card: '--fe-card', raised: '--ctl-bg', line: '--ctl-border', accent: '--fmd-accent',
  good: '--ok', warn: '--warn', bad: '--danger', font: '--flesh-font-body', display: '--flesh-font-display', mono: '--flesh-font-mono',
})
/** What a component hears about the theme, and the CSS for it. Nothing in it can close the tag. */
export function componentTheme(el = document.documentElement, style = getComputedStyle(document.querySelector('.flesh-embeds') ?? el)) {
  const mode = el.dataset.theme === 'light' ? 'light' : 'dark'
  const vars = Object.entries(THEME_VARS).map(([name, from]) => [name, style.getPropertyValue(from).trim()])
    .filter(([, value]) => value && !/[<>{};]/.test(value)).map(([name, value]) => `--${name}:${value}`)
  return { css: `:root{color-scheme:${mode};${vars.join(';')}}`, theme: { mode, style: el.dataset.style === 'business' ? 'business' : 'flesh' } }
}

// The frame cannot fetch, so the page hands it the fonts it uses itself, as bytes
const fontBytes = new Map() // address -> promise of the bytes
export function fontRules(css, sheets = document.styleSheets ?? []) {
  const out = []
  for (const sheet of sheets) {
    let rules
    try { rules = sheet.cssRules } catch { continue }
    for (const { type, style } of rules) {
      if (type !== 5) continue
      const get = name => style.getPropertyValue(name).trim(), family = get('font-family').replace(/["']/g, ''), url = /url\(["']?([^"')]+)/.exec(get('src'))?.[1]
      if (url && css.includes(family)) out.push({ family, url: new URL(url, sheet.href ?? location.href).href, weight: get('font-weight') || '400', style: get('font-style') || 'normal', range: get('unicode-range') || 'U+0-10FFFF' })
    }
  }
  return out
}
async function fontData({ url, ...rule }) {
  if (!fontBytes.has(url)) fontBytes.set(url, fetch(url).then(r => { if (!r.ok) throw new Error(String(r.status)); return r.arrayBuffer() }))
  try { return { ...rule, data: await fontBytes.get(url) } } catch { fontBytes.delete(url); return null }
}

// ---- Ends without a goodbye. Every page with parts keeps a note in localStorage of what it runs and whose drawing is
// going on, and a Web Lock for as long as it lives. A page that is closed or loaded again takes its note away. A note that
// is left behind by a page that is gone, or that shows a drawing without an end, names the part to blame.
const NOTE = 'flesh.parts.', OFF = 'flesh.parts-off', TIMES = 'flesh.parts-times', ODD = 'flesh.parts-odd'
const TURN_MS = 3000, STUCK_MS = 6000, TRIED_MS = 600_000, HOUR_MS = 3_600_000, TICK_MS = 30_000
const PAGE = NOTE + Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('')
const store = {
  get(key) { try { return JSON.parse(localStorage.getItem(key)) } catch { return null } },
  set(key, value) { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(value)) } catch {} },
}
const running = new Map() // hash -> how many of it this page shows
let busy = '', left = false
// An older desktop window closes without a word, so there only an unfinished drawing counts
const sure = () => !globalThis.__fleshIpcNonce || !!globalThis.__fleshSaysGoodbye
const jot = () => { if (!left) store.set(PAGE, running.size ? { run: [...running.keys()], busy, hidden: !!document.hidden, sure: sure(), at: Date.now() } : null) }
function goodbye() { left = true; store.set(PAGE, null) }

/** Which parts to blame for a page that ended like this, and why: `drawing` is certain, `running` is a guess. */
export function toBlame({ run = [], busy, hidden, sure }, times, odd, now) {
  if (busy) return { off: [busy], why: 'drawing' }
  if (hidden || !sure || !run.length) return { off: [] } // a phone may drop a page in the background
  const fresh = run.filter(hash => !(times?.[hash] >= TRIED_MS))
  if (fresh.length) return { off: fresh, why: 'running' }
  // They have all run for long. The computer may just have been switched off, but not twice in an hour
  return now - (odd ?? 0) < HOUR_MS ? { off: run, why: 'running' } : { off: [], odd: now }
}
async function lookBack() {
  const locks = globalThis.navigator?.locks
  if (locks) await new Promise(ok => { locks.request(PAGE, () => { ok(); return new Promise(() => {}) }).catch(ok) })
  const alive = new Set(locks ? (await locks.query()).held.map(l => l.name) : [])
  let keys = []
  try { keys = Object.keys(localStorage).filter(key => key.startsWith(NOTE) && key !== PAGE) } catch {}
  for (const key of keys) {
    const note = store.get(key)
    if (alive.has(key)) { if (!(note?.busy && !note.hidden && Date.now() - note.at > STUCK_MS)) continue } else store.set(key, null)
    const { off, why, odd } = toBlame(note ?? {}, store.get(TIMES), store.get(ODD), Date.now())
    if (odd) store.set(ODD, odd)
    if (off.length) store.set(OFF, { ...store.get(OFF), ...Object.fromEntries(off.map(hash => [hash, why])) })
  }
  addEventListener('pagehide', goodbye)
  addEventListener('pageshow', e => { if (e.persisted) { left = false; jot() } })
  document.addEventListener('visibilitychange', jot)
  globalThis.__fleshLeaving = goodbye // the desktop window calls this before it closes
  const tick = setInterval(() => {
    if (document.hidden) return
    const times = store.get(TIMES) ?? {}, young = [...running.keys()].filter(hash => !(times[hash] >= TRIED_MS))
    if (!young.length) return
    for (const hash of young) times[hash] = (times[hash] ?? 0) + TICK_MS
    store.set(TIMES, Object.fromEntries(Object.entries(times).slice(-200)))
  }, TICK_MS)
  tick.unref?.() // for the tests, which run outside a browser
}
let looked = null
const ready = () => (looked ??= lookBack().catch(() => {}))
const turnOn = hash => { const { [hash]: _, ...rest } = store.get(OFF) ?? {}; store.set(OFF, Object.keys(rest).length ? rest : null) }

// One part draws at a time. In Firefox and WebKit a drawing can hold up this page too, and then the note says whose it was
const queue = []
let turn = null, turnTimer = 0
function next() {
  if (turn || !queue.length) return
  turn = queue.shift()
  busy = turn.hash()
  jot()
  turn.go()
  const mine = turn
  // Late timers all come at once after a pause, so its answer gets a moment to arrive
  turnTimer = setTimeout(() => { turnTimer = setTimeout(() => { if (turn === mine) { release(mine); if (!document.hidden) mine.stuck() } }, 150) }, TURN_MS)
}
function takeTurn(who) {
  if (turn === who) who.go()
  else if (!queue.includes(who)) { queue.push(who); next() }
}
function release(who) {
  const at = queue.indexOf(who)
  if (at >= 0) queue.splice(at, 1)
  if (turn !== who) return
  clearTimeout(turnTimer)
  turn = null
  busy = ''
  jot()
  next()
}

/** A place that a frame reports, kept inside its own area: [left, top] in the window. */
export function placeIn(box, x, y) {
  const within = (v, max) => Math.min(Math.max(Number(v) || 0, 0), max)
  return [box.left + within(x, box.width), box.top + within(y, box.height)]
}
const PAUSED = {
  drawing: 'FLESH stopped while it was drawing this.',
  running: 'FLESH stopped while this was running. Something else may be the cause.',
  again: 'It is new, but earlier versions of it stopped FLESH several times.',
}

/** True for a press this component may act on: shaped right, wanted, after a real press, and not a burst. */
export function pressAllowed(message, { action, visible, last, now, activation = globalThis.navigator?.userActivation }) {
  return message?.press === true && Object.keys(message).length === 1 && action === true && visible === true
    && now - last >= PRESS_GAP_MS && activation?.isActive !== false
}

export function mount(root, ctx) {
  let d = ctx.descriptor, frame = null, port = null, hash = '', visible = true, last = -PRESS_GAP_MS, sent = '', fonts = '', begin = null, abort = null, ran = '', counted = '', working = false, resting = false, seen = '', size = 1
  const note = h('div', { class: 'fcu-note' })
  const wrap = h('div', { class: 'fcu' }, note)
  root.append(wrap)

  const button = (label, onClick) => h('button', { type: 'button', class: 'fcu-again', onClick }, icon('refresh', 12), label)
  function tell(title, why, again) {
    note.replaceChildren(...[
      h('strong', {}, title), why ? h('span', {}, why) : null, d.props?.text ? h('span', { class: 'fcu-text' }, d.props.text) : null, again ?? null,
    ].filter(Boolean))
    wrap.classList.add('is-noted')
  }
  const clear = () => { wrap.classList.remove('is-noted'); note.replaceChildren() }
  const name = () => String(d.props?.name ?? 'This component')
  const me = {
    hash: () => ran,
    go() { working = true; if (begin) { const now = begin; begin = null; now() } else port?.postMessage({ go: true }) },
    stuck() { if (!port || !working) return; unload(); tell(`${name()} was stopped`, 'Drawing it takes too long', button('Start again', load)) },
  }
  function count(on) {
    if (counted) { const n = running.get(counted) - 1; if (n > 0) running.set(counted, n); else running.delete(counted) }
    counted = on ? ran : ''
    if (counted) running.set(counted, (running.get(counted) ?? 0) + 1)
    jot()
  }

  function unload() {
    abort?.abort()
    begin = null
    working = false
    release(me)
    if (counted) count(false)
    if (port) { port.onmessage = null; port.close(); port = null }
    frame?.remove()
    frame = null
    sent = fonts = ''
  }
  function send(force) {
    if (!port) return
    const { css: colours, theme } = componentTheme(), css = `${colours}body{zoom:${size = ctx.uiScale ?? 1}}`
    const data = { inputs: d.props?.inputs ?? {}, live: d.props?.live ?? null, theme }
    const next = JSON.stringify([css, data])
    if (!force && next === sent) return
    sent = next
    port.postMessage({ theme: css, data })
    if (css !== fonts) sendFonts(fonts = css, port)
  }
  async function sendFonts(css, to) {
    const list = (await Promise.all(fontRules(css).map(fontData))).filter(Boolean)
    if (to === port) to.postMessage({ fonts: list })
  }
  function hear(m) {
    if (m === null || typeof m !== 'object') return
    const at = ({ x, y }) => placeIn(frame.getBoundingClientRect(), x, y)
    const far = v => Math.min(Math.max(Number(v) || 0, -4000), 4000)
    if (m.press) {
      const now = performance.now()
      if (!pressAllowed(m, { action: d.props?.action, visible, last, now })) return
      last = now
      ctx.emit({ type: 'press' })
    } else if (m.drawn) clear()
    else if (m.ask) takeTurn(me)
    else if (m.idle) { working = false; release(me) }
    // It runs. Its first drawing belongs to the same turn, but the others do not wait for it
    else if (m.begun) { working = false; setTimeout(() => { if (turn === me && !working) release(me) }, 400) }
    else if (typeof m.error === 'string') { if (turn === me && !working) release(me); tell(`${name()} has a mistake in it`, m.error) }
    else if (typeof m.stopped === 'string') { unload(); tell(`${name()} was stopped`, m.stopped, button('Start again', load)) }
    else if (m.leave) { frame.blur(); globalThis.focus?.() }
    else if (m.menu) { const [clientX, clientY] = at(m.menu); ctx.menu?.({ clientX, clientY }) }
    else if (m.wheel) { const w = m.wheel, [clientX, clientY] = at(w); ctx.bubble?.({ kind: 'wheel', dx: far(w.dx), dy: far(w.dy), deltaMode: [0, 1, 2].includes(w.mode) ? w.mode : 0, clientX, clientY }) }
    else if (m.pan) { const p = m.pan, [clientX, clientY] = at(p); ctx.bubble?.({ kind: 'touch', phase: p.phase === 'end' ? 'end' : 'move', dx: far(p.dx), dy: far(p.dy), vx: far(p.vx), vy: far(p.vy), clientX, clientY }) }
  }
  function run(code) {
    const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')
    let loads = 0
    const mine = frame = h('iframe', {
      class: 'fcu-frame', title: d.props?.title || name(), sandbox: SANDBOX, referrerpolicy: 'no-referrer', srcdoc: frameDocument(nonce),
      onLoad: () => {
        if (frame !== mine) return
        if (++loads > 1) { unload(); tell(`${name()} was stopped`, 'It tried to open another page.'); return }
        const channel = new MessageChannel()
        port = channel.port1
        port.onmessage = e => hear(e.data)
        mine.contentWindow.postMessage({ nonce }, '*', [channel.port2])
        send(true)
        begin = () => port?.postMessage({ start: { runtime: String(runtime), script: code.script, style: code.style } })
        takeTurn(me)
      },
    })
    count(true)
    wrap.insertBefore(mine, note)
  }
  const tellDaemon = (action, why = '') => ctx.apiFetch('/api/components', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, name: d.props?.name ?? '', hash, why }),
  }).then(r => r.ok, () => false)
  function rest(why) {
    resting = true
    tell(`${name()} is paused`, PAUSED[why] ?? why, button('Start', async () => {
      clear()
      turnOn(hash)
      await tellDaemon('start')
      load()
    }))
  }
  async function load() {
    unload()
    clear()
    resting = false
    const p = d.props ?? {}
    hash = String(p.hash ?? '')
    seen = String(p.paused ?? '')
    const mine = abort = new AbortController()
    try {
      await ready()
      if (mine.signal.aborted) return
      const why = store.get(OFF)?.[hash]
      if (why) { // the daemon keeps it from now on, so that agents know and can start it again
        rest(why)
        if (await tellDaemon('pause', why)) turnOn(hash)
        return
      }
      const res = await ctx.apiFetch(`/api/components/code?${new URLSearchParams({ owner: p.owner ?? '', name: p.name ?? '' })}`, { signal: mine.signal })
      if (!res.ok) throw new Error(`Its code could not be loaded (HTTP ${res.status}).`)
      const code = await res.json()
      if (mine.signal.aborted) return
      ran = String(code.hash ?? hash)
      if (code.paused) rest(code.paused); else run(code)
    } catch (err) {
      if (!mine.signal.aborted) tell(`${name()} is not here`, err.message, button('Try again', load))
    }
  }

  load()
  return {
    update(next) {
      d = next
      const paused = String(d.props?.paused ?? '')
      // It was paused or started somewhere else
      const turned = paused !== seen && !!paused !== resting
      seen = paused
      if (turned) turnOn(hash)
      if (turned || String(d.props?.hash ?? '') !== hash) load()
      else send()
    },
    setVisible(on) { visible = on },
    themeChanged: () => send(),
    resize() { if (size !== (ctx.uiScale ?? 1)) send() },
    focus: () => frame?.focus({ preventScroll: true }),
    destroy: unload,
  }
}
