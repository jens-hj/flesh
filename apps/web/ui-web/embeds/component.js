// A custom component of the workspace, in a locked frame. Threat model: its code is untrusted.
//   * The frame has an opaque origin and holds only FLESH's own code (component_frame.js). The component's code runs in a
//     worker inside it and answers with text. It never gets this page, its key, its storage or the network.
//   * The page talks to the frame through one MessagePort, handed over on the first load. A second load tears it down.
//   * The only thing a frame can ask for is "the user pressed me". What that does was decided by the workspace.
import { h, icon } from '../icons.js'
import { SANDBOX } from './html.js'
import { frameDocument, runtime } from './component_frame.js'

export const fill = true
const PRESS_GAP_MS = 400
const STARTING = 'flesh.component.starting' // in sessionStorage: hashes that were starting when this tab went down
const SETTLED_MS = 4000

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

const codes = new Map() // hash -> { script, style }
const starting = {
  read() { try { return JSON.parse(sessionStorage.getItem(STARTING)) ?? {} } catch { return {} } },
  set(hash, on) {
    try {
      const all = this.read()
      if (on) all[hash] = 1; else delete all[hash]
      if (Object.keys(all).length) sessionStorage.setItem(STARTING, JSON.stringify(all)); else sessionStorage.removeItem(STARTING)
    } catch {}
  },
}
// What was starting before this page did, so a component that takes the page down does so once
let crashed = null
const crashedBefore = hash => {
  if (!crashed) {
    crashed = starting.read()
    try { sessionStorage.removeItem(STARTING) } catch {}
    globalThis.addEventListener?.('pagehide', () => { try { sessionStorage.removeItem(STARTING) } catch {} })
  }
  return !!crashed[hash]
}

/** True for a press this component may act on: shaped right, wanted, after a real press, and not a burst. */
export function pressAllowed(message, { action, visible, last, now, activation = globalThis.navigator?.userActivation }) {
  return message?.press === true && Object.keys(message).length === 1 && action === true && visible === true
    && now - last >= PRESS_GAP_MS && activation?.isActive !== false
}

export function mount(root, ctx) {
  let d = ctx.descriptor, frame = null, port = null, hash = '', visible = true, last = -PRESS_GAP_MS, sent = '', fonts = '', settled = 0, abort = null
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
  const settle = () => { clearTimeout(settled); settled = 0; if (hash) starting.set(hash, false) }

  function unload() {
    abort?.abort()
    settle()
    if (port) { port.onmessage = null; port.close(); port = null }
    frame?.remove()
    frame = null
    sent = fonts = ''
  }
  function send(force) {
    if (!port) return
    const { css, theme } = componentTheme()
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
    const box = () => frame.getBoundingClientRect()
    if (m.press) {
      const now = performance.now()
      if (!pressAllowed(m, { action: d.props?.action, visible, last, now })) return
      last = now
      ctx.emit({ type: 'press' })
    } else if (m.drawn) clear()
    else if (typeof m.error === 'string') tell(`${name()} has a mistake in it`, m.error)
    else if (typeof m.stopped === 'string') { unload(); tell(`${name()} was stopped`, m.stopped, button('Start again', load)) }
    else if (m.leave) { frame.blur(); globalThis.focus?.() }
    else if (m.menu) { const r = box(); ctx.menu?.({ clientX: r.left + Number(m.menu.x), clientY: r.top + Number(m.menu.y) }) }
    else if (m.wheel) { const r = box(), w = m.wheel; ctx.bubble?.({ kind: 'wheel', dx: +w.dx || 0, dy: +w.dy || 0, deltaMode: +w.mode || 0, clientX: r.left + (+w.x || 0), clientY: r.top + (+w.y || 0) }) }
    else if (m.pan) { const r = box(), p = m.pan; ctx.bubble?.({ kind: 'touch', phase: p.phase === 'end' ? 'end' : 'move', dx: +p.dx || 0, dy: +p.dy || 0, vx: +p.vx || 0, vy: +p.vy || 0, clientX: r.left + (+p.x || 0), clientY: r.top + (+p.y || 0) }) }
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
    starting.set(hash, true)
    settled = setTimeout(settle, SETTLED_MS)
    wrap.insertBefore(mine, note)
  }
  async function load() {
    unload()
    clear()
    const p = d.props ?? {}
    hash = String(p.hash ?? '')
    const mine = abort = new AbortController()
    try {
      let code = codes.get(hash)
      if (!code) {
        const res = await ctx.apiFetch(`/api/components/code?${new URLSearchParams({ owner: p.owner ?? '', name: p.name ?? '' })}`, { signal: mine.signal })
        if (!res.ok) throw new Error(`Its code could not be loaded (HTTP ${res.status}).`)
        code = await res.json()
        if (codes.size > 60) codes.clear()
        if (code.hash === hash) codes.set(hash, code)
      }
      if (!mine.signal.aborted) run(code)
    } catch (err) {
      if (!mine.signal.aborted) tell(`${name()} is not here`, err.message, button('Try again', load))
    }
  }

  if (crashedBefore(String(d.props?.hash ?? ''))) {
    hash = String(d.props.hash)
    tell(`${name()} is paused`, 'The page stopped while it was starting.', button('Start', () => { delete crashed[hash]; load() }))
  } else load()
  return {
    update(next) {
      d = next
      if (String(d.props?.hash ?? '') !== hash) load()
      else send()
    },
    setVisible(on) { visible = on },
    themeChanged: () => send(),
    focus: () => frame?.focus({ preventScroll: true }),
    destroy: unload,
  }
}
