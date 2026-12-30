// A custom component of the workspace, in a locked frame. Threat model: its code is untrusted.
//   * The frame has an opaque origin and holds only FLESH's own code (component_frame.js). The component's code runs in a
//     worker inside it and answers with text. It never gets this page, its key, its storage or the network.
//   * The page talks to the frame through one MessagePort, handed over on the first load. A second load tears it down.
//   * A frame can ask for two things, both only after a real press: "the user pressed me", where the workspace decided what
//     that does, and "open the page of this agent". The second only shows a page, and only of an agent of the project.
//   * It can still be slow or use a lot of memory. When a page ends without saying goodbye, nothing custom starts by
//     itself in that project until the user or an agent starts it (`components.start`). See "Ends without a goodbye".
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

// ---- Ends without a goodbye. A page that shows parts keeps a note in localStorage of the projects they belong to, and a
// Web Lock for as long as it lives. When it is closed or loaded again it takes the note away. A note whose page is gone,
// or does not answer, means that FLESH crashed or hangs. Which part it was cannot be known, so the page does not guess:
// it tells the daemon, and there everything custom in that project waits for a start (`ComponentPause`).
// Browsers also end a page without a word when the user signs out. So an end is excused once an hour if everything on the
// page had been running for a while: what stops FLESH at every start does not get that far, or is back within the hour.
const NOTE = 'flesh.parts.', EXCUSED = 'flesh.partsExcused', ANSWER_MS = 6000, SILENT = 8, TICK_MS = 1000, SETTLED_MS = 60_000, AGAIN_MS = 3_600_000
const PAGE = NOTE + Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('')
const store = {
  get(key) { try { return JSON.parse(localStorage.getItem(key)) } catch { return null } },
  set(key, value) { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(value)) } catch {} },
}
const running = new Map() // project -> how many parts of it this page shows
const ran = new Set() // what this page has started: project and hash
let left = false, line = null, settling = 0, settled = false
// Only a phone ends pages in the background without a word. A hidden tab of a computer that is gone has crashed or hung
const phone = () => globalThis.matchMedia?.('(pointer: coarse)').matches === true
const jot = () => { if (!left) store.set(PAGE, running.size ? { projects: [...running.keys()], hidden: !!document.hidden && phone(), settled } : null) }
/** Code that this page has not run before may be what stops it. */
function begin(project, hash) {
  const key = `${project} ${hash}`
  if (ran.has(key)) return
  ran.add(key)
  settled = false
  clearTimeout(settling)
  settling = setTimeout(() => { settled = true; jot() }, SETTLED_MS)
  settling.unref?.() // for the tests, which run outside a browser
}
/** Whether the end of a settled page is excused, when the last one was at `last`. Tabs that went together count as one. */
export const excused = (last, now) => !(last > 0 && last + SETTLED_MS <= now && now < last + AGAIN_MS)
function goodbye() { left = true; store.set(PAGE, null) }
/** An older desktop window closes without a word, so nothing could tell a crash in it from the user closing it. */
export const oldWindow = (g = globalThis) => !!g.__fleshIpcNonce && !g.__fleshSaysGoodbye

/** Which of these pages are gone or hang, as [key, projects, settled and gone]. `held` are those that are sure to live or hang, or null when nobody can say. */
export async function lostPages(notes, held, channel, ms = ANSWER_MS) {
  const lost = [], unsure = new Set()
  for (const [key, note] of notes) {
    // A phone may drop a page in the background without a word. One that is still there writes its note again when it shows
    if (note?.hidden) { if (!held?.has(key)) lost.push([key, []]) } else if (held && !held.has(key)) lost.push([key, note?.projects, note?.settled === true])
    else unsure.add(key)
  }
  if (unsure.size) await new Promise(done => {
    const end = setTimeout(done, ms)
    channel.onmessage = ({ data }) => { if (unsure.delete(data?.here) && !unsure.size) { clearTimeout(end); done() } }
    channel.postMessage({ who: true })
  })
  for (const [key, note] of notes) if (unsure.has(key)) lost.push([key, note?.projects, !held && note?.settled === true])
  return lost.map(([key, projects, settled = false]) => [key, Array.isArray(projects) ? projects.filter(p => typeof p === 'string') : [], settled])
}
async function lookBack(apiFetch) {
  if (!line) {
    line = new BroadcastChannel('flesh.parts')
    const ears = new BroadcastChannel('flesh.parts')
    ears.onmessage = ({ data }) => { if (data?.who && !left) ears.postMessage({ here: PAGE }) }
    line.unref?.(); ears.unref?.() // for the tests, which run outside a browser
    const locks = globalThis.navigator?.locks
    if (locks) await new Promise(ok => { locks.request(PAGE, () => { ok(); return new Promise(() => {}) }).catch(ok) })
    addEventListener('pagehide', goodbye)
    addEventListener('pageshow', e => { if (e.persisted) { left = false; jot() } })
    document.addEventListener('visibilitychange', jot)
    globalThis.__fleshLeaving = goodbye // the desktop window calls this before it closes
  }
  let notes = []
  try { notes = Object.keys(localStorage).filter(key => key.startsWith(NOTE) && key !== PAGE).map(key => [key, store.get(key)]) } catch {}
  if (!notes.length) return
  const held = globalThis.navigator?.locks ? new Set((await navigator.locks.query()).held.map(l => l.name)) : null
  const last = store.get(EXCUSED), now = Date.now(), excuse = excused(last, now)
  for (const [key, projects, wasSettled] of await lostPages(notes, held, line)) {
    if (wasSettled && excuse && projects.length) store.set(EXCUSED, now)
    else for (const project_id of projects) {
      const res = await apiFetch('/api/components', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'ended', project_id }) })
      if (res.status >= 500) throw new Error(`FLESH did not answer (HTTP ${res.status}).`)
    }
    store.set(key, null) // only now: as long as the daemon does not know, nothing may start
  }
}
let looked = null
const ready = apiFetch => (looked ??= lookBack(apiFetch).catch(err => { looked = null; throw err }))

/** A place that a frame reports, kept inside its own area: [left, top] in the window. */
export function placeIn(box, x, y) {
  const within = (v, max) => Math.min(Math.max(Number(v) || 0, 0), max)
  return [box.left + within(x, box.width), box.top + within(y, box.height)]
}
/** True for a press this component may act on: shaped right, wanted, after a real press, and not a burst. */
export function pressAllowed(message, { action, visible, last, now, activation = globalThis.navigator?.userActivation }) {
  return message?.press === true && Object.keys(message).length === 1 && action === true && visible === true
    && now - last >= PRESS_GAP_MS && activation?.isActive !== false
}

/** True for a wish to see the page of an agent. Whether there is one by that name is up to the workspace, and the frame never hears. */
export function openAllowed(message, { visible, last, now, activation = globalThis.navigator?.userActivation }) {
  return typeof message?.agent === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(message.agent) && Object.keys(message).length === 1 && visible === true
    && now - last >= PRESS_GAP_MS && activation?.isActive !== false
}

export function mount(root, ctx) {
  let d = ctx.descriptor, frame = null, port = null, hash = '', visible = true, last = -PRESS_GAP_MS, sent = '', fonts = '', abort = null, counted = null, resting = false, seen = false, silent = 0, ticker = 0, size = 1
  let pendingChanges = 0
  const note = h('div', { class: 'fcu-note' })
  const origin = h('div', { class: 'fcu-origin' }, 'by an agent')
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
  function count(project) {
    if (counted !== null) { const n = running.get(counted) - 1; if (n > 0) running.set(counted, n); else running.delete(counted) }
    counted = project
    if (counted !== null) running.set(counted, (running.get(counted) ?? 0) + 1)
    jot()
  }
  function halt(why) { unload(); tell(`${name()} was stopped`, why, button('Start again', load)) }
  const post = body => ctx.apiFetch('/api/components', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  /** It held up the page while it was drawn, and would do so at every start. So from now on this version waits. */
  function haltSlow(why) {
    const project_id = String(d.props?.project ?? ''), slow = hash
    let told = null
    const tellDaemon = () => (told ??= post({ action: 'slow', project_id, hash: slow }).then(res => { if (!res.ok) throw new Error(`FLESH did not answer (HTTP ${res.status}).`) }).catch(err => { told = null; throw err }))
    unload()
    resting = true
    tell(`${name()} was stopped`, why, button('Start again', () => startAgain(tellDaemon)))
    tellDaemon().catch(() => setTimeout(() => tellDaemon().catch(() => {}), 3000)) // the daemon may be starting
  }
  async function startAgain(first) {
    try {
      await first?.()
      const p = d.props ?? {}, res = await post({ action: 'start', name: p.name ?? '', project_id: p.project ?? '', hash })
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `FLESH did not answer (HTTP ${res.status}).`)
      load()
    } catch (err) { note.children[1].textContent = err.message }
  }

  function unload() {
    abort?.abort()
    clearInterval(ticker)
    if (port) { port.onmessage = null; port.close(); port = null }
    origin.remove()
    frame?.remove()
    frame = null
    pendingChanges = 0
    sent = fonts = ''
    if (counted !== null) count(null)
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
    silent = 0
    const at = ({ x, y }) => placeIn(frame.getBoundingClientRect(), x, y)
    const far = v => Math.min(Math.max(Number(v) || 0, -4000), 4000)
    if (m.cancelledPress && pendingChanges) { pendingChanges--; return }
    if (m.press) {
      if (pendingChanges) return
      const now = performance.now()
      if (!pressAllowed(m, { action: d.props?.action, visible, last, now })) return
      last = now
      ctx.emit({ type: 'press' })
    } else if (m.agent !== undefined) {
      const now = performance.now()
      if (!openAllowed(m, { visible, last, now })) return
      last = now
      ctx.emit({ type: 'open_agent', agent: m.agent })
    } else if (m.fields) {
      wrap.append(origin)
      port.postMessage({ labelled: true })
    } else if (m.fields === false) origin.remove()
    else if (m.drawn) clear()
    else if (m.error === true) tell('This component has a mistake in it.')
    else if (typeof m.stopped === 'string') (m.slow === true ? haltSlow : halt)(m.stopped)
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
        port.postMessage({ start: { runtime: String(runtime), script: code.script, style: code.style } })
      },
    })
    begin(String(d.props?.project ?? ''), hash)
    count(String(d.props?.project ?? '')) // before the frame can do anything
    // Chromium gives the frame a process of its own, so there this page can see that it hangs, and end it
    silent = 0
    ticker = setInterval(() => { if (document.hidden || !visible) silent = 0; else if (++silent > SILENT) halt('It did not answer for a few seconds') }, TICK_MS)
    wrap.insertBefore(mine, note)
  }
  function rest(slow) {
    resting = true
    tell(`${name()} is paused`, slow ? 'Drawing it took too long.' : 'FLESH stopped unexpectedly while custom parts were running.', button('Start', () => startAgain()))
  }
  async function load() {
    unload()
    clear()
    resting = false
    const p = d.props ?? {}
    hash = String(p.hash ?? '')
    seen = p.paused === true
    if (oldWindow()) { tell(`${name()} needs a newer window`, 'This FLESH window is older than FLESH itself and cannot run custom parts safely. Update FLESH and open the window again, or open FLESH in a browser.'); return }
    const mine = abort = new AbortController()
    try {
      await ready(ctx.apiFetch)
      if (mine.signal.aborted) return
      const res = await ctx.apiFetch(`/api/components/code?${new URLSearchParams({ owner: p.owner ?? '', name: p.name ?? '', project: p.project ?? '' })}`, { signal: mine.signal })
      if (!res.ok) throw new Error(`Its code could not be loaded (HTTP ${res.status}).`)
      const code = await res.json()
      if (mine.signal.aborted) return
      hash = String(code.hash ?? hash)
      // `paused` must be there: without it, nobody has checked
      if (code.paused === false) run(code); else rest(code.slow === true)
    } catch (err) {
      if (!mine.signal.aborted) tell(`${name()} is not here`, err.message, button('Try again', load))
    }
  }

  load()
  return {
    update(next) {
      const was = d
      d = next
      const paused = d.props?.paused === true, turned = paused !== seen && paused !== resting // somewhere else
      seen = paused
      // A different workspace action or thread must not inherit an in-flight press.
      if (turned || d.props?.hash !== was.props?.hash || d.props?.project !== was.props?.project ||
          d.thread_id !== was.thread_id || d.props?.bindingKey !== was.props?.bindingKey || d.props?.action !== was.props?.action) return load()
      if (d.props?.actionKey !== was.props?.actionKey) {
        if (!d.props?.bindingKey) return load()
        // The binding is unchanged. Reject queued presses until the frame has
        // cancelled the old gesture, without discarding the worker's local state.
        if (port) { pendingChanges++; port.postMessage({ cancelPress: true }) }
      }
      send()
    },
    setVisible(on) { visible = on },
    themeChanged: () => send(),
    resize() { if (size !== (ctx.uiScale ?? 1)) send() },
    focus: () => frame?.focus({ preventScroll: true }),
    destroy: unload,
  }
}
