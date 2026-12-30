// Everything that runs inside the locked frame of a custom component (design: apps/daemon/CUSTOM_COMPONENTS.md).
// `bridge` is FLESH's own code in the frame. `runtime` starts the worker in which the component's code runs.
// Both are sent as text, so neither may use anything from outside itself.
//
// The worker turns its HTML into a plain tree and sends that as text. The bridge counts what is in it, and only then
// builds it. The browser never parses HTML or CSS of the component.
//
// In Firefox and WebKit this frame shares its thread with the page: what the browser does here holds up all of FLESH.
// So a drawing is made only of what is on a list (component_rules.js), and there is a limit on how much of it. What is
// allowed takes well under a tenth of a second, however it is put together. Each was measured, see the design.

import { rulebook } from './component_rules.js'

export const LIMITS = Object.freeze({
  text: 100_000, // one drawing, as the worker sends it
  nodes: 1200, depth: 12, chars: 20_000, letters: 400, path: 20_000, // elements and texts, how deep, characters to read, how many different ones, characters of paths
  cells: 2000, columns: 100, span: 20, gridSpan: 12, fields: 60, // tables count what their cells span
  pictures: 20, pixels: 1_000_000, // all its pictures together, unpacked
  cover: 120, area: 40_000_000, far: 20_000, // how many times the drawing may fill the card, or how many pixels, and how large one element may be
  effects: 800, // see `effects`
  moving: 40, movingCover: 4, slowFrame: 45, // more motion than this is turned off
  drawMs: 100, slowMs: 400, slowTimes: 3, stuckMs: 1500, // at most ten drawings a second, and drawing takes a tenth of the time
  perSecond: 120, // messages from the worker
  pingMs: 500, missed: 6, // no answer to that many pings in a row ends it
  holdMs: 2000, // how long a press keeps the next drawing waiting
  value: 400, inline: 800, attribute: 2000, sheet: 40_000, selectors: 300, compounds: 4, tracks: 24, layers: 3, // see component_rules.js
})

/** `<meta>` policy of the frame. The worker inherits it. Pictures are blobs, because only the bridge can make those. */
export const frameCsp = nonce => `default-src 'none'; script-src 'nonce-${nonce}'; worker-src blob:; style-src 'unsafe-inline'; img-src blob:; font-src 'none'; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'`

// Important rules in a layer win over everything a component can write. Boxes with a layout of their own measure their
// content twice or more, so each one inside another multiplies the work: they end some levels down.
const LAID_OUT = 6
const DEEPER = `#root${'>*'.repeat(LAID_OUT + 1)}`
export const FRAME_CSS = `@layer{${DEEPER},${DEEPER} *{display:revert!important}.still *{animation:none!important;transition:none!important}textarea{resize:none!important}}html,body{margin:0;height:100%;background:transparent}body{color:var(--fg);font:14px/1.5 var(--font);overflow:hidden}#root{box-sizing:border-box;height:100%;padding:16px 18px;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin}h1,h2,h3,h4{margin:0;font-family:var(--display);color:var(--fg);line-height:1.25}p{margin:0}code,pre{font-family:var(--mono)}button,input,textarea{font:inherit;color:inherit}progress,input{accent-color:var(--accent)}[data-press],[data-agent],[data-on],button{cursor:pointer}:focus-visible{outline:2px solid var(--accent);outline-offset:2px}`

/** The whole document of the frame. It holds nothing of the component. */
export function frameDocument(nonce) {
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${frameCsp(nonce)}"><meta charset="utf-8"><style>${FRAME_CSS}</style><style id="theme"></style><style id="style"></style><body><div id="root"></div><script nonce="${nonce}">(${bridge})(${JSON.stringify(nonce)},${JSON.stringify(LIMITS)},${rulebook})</script>`
}

export function bridge(nonce, L, rulebook) {
  'use strict'
  // Taken before the component draws anything, so that no name or id in it can stand in for them
  const root = document.getElementById('root'), themeTag = document.getElementById('theme'), styleTag = document.getElementById('style')
  const create = document.createElementNS.bind(document), text = document.createTextNode.bind(document), body = document.body, fonts = document.fonts
  const active = Object.getOwnPropertyDescriptor(Document.prototype, 'activeElement').get.bind(document)
  const top = parent, HTML = root.namespaceURI, SVG = 'http://www.w3.org/2000/svg'
  const rules = rulebook(L)
  let port = null, worker = null, latest = null, drawn = '', drawing = 0, cost = 0, slow = 0, wanted = null
  let count = 0, since = 0, waiting = 0, ticker = 0, failed = false, shown = false, lines = 0

  let labelled = false
  const say = message => port?.postMessage(message)
  function stop(why, tooSlow = false) {
    if (!worker) return
    worker.terminate()
    worker = null
    clearInterval(ticker)
    clearTimeout(drawing)
    say({ stopped: String(why).slice(0, 300), slow: tooSlow })
  }
  /** For what held up the page. The page tells the daemon, or it would do so again at every start. */
  function stopSlow() {
    root.textContent = '' // painting it would take its time as well
    stop('Drawing it takes too long', true)
  }
  function fail(why) {
    // A worker can put field values in its exception. Only the fact of failure leaves the frame.
    wanted = null
    drawn = ''
    root.textContent = String(why).slice(0, 400) || 'The component did not finish.'
    if (!failed) say({ error: true })
    failed = true
  }

  // ---- Drawing. A tree is a list of texts and of [tag, attributes, ...children]
  class Limit extends Error {}
  const kids = node => node.slice(2), odd = 'It answered with something else than a drawing'
  // Dropping just the type would turn a blocked control into an unlabelled text box.
  const omitInput = /^(color|file|button|image|submit|reset|hidden)$/
  /** Counts all of it before any of it is built. */
  function weigh(tree) {
    let nodes = 0, chars = 0, path = 0, cells = 0, columns = 0, fields = 0, pixels = 0
    let editable = false
    const seen = new Set(), letters = new Set()
    const over = (n, most, why) => { if (n > most) throw new Limit(why) }
    // A character that is not in the usual fonts is looked for in all others, which takes a while for each
    const read = s => {
      over(chars += s.length, L.chars, `It drew more than ${L.chars} characters`)
      for (const c of s) if (c > '\u017f') letters.add(c)
      over(letters.size, L.letters, `It drew more than ${L.letters} different characters`)
    }
    const walk = (list, depth) => {
      over(depth, L.depth, `It puts more than ${L.depth} elements inside each other`)
      for (const n of list) {
        over(++nodes, L.nodes, `It drew more than ${L.nodes} elements`)
        if (typeof n === 'string') { read(n); continue }
        if (!Array.isArray(n) || typeof n[0] !== 'string' || n[1] === null || typeof n[1] !== 'object') throw new Limit(odd)
        const tag = n[0].toLowerCase(), given = Object.fromEntries(Object.entries(n[1]).map(([name, v]) => [name.toLowerCase(), String(v)]))
        const long = name => given[name]?.length ?? 0, spans = name => Math.min(Math.max(1, Math.floor(+given[name]) || 1), L.span)
        for (const name of ['value', 'placeholder', 'alt']) if (long(name)) read(given[name])
        over(path += long('d') + long('points'), L.path, 'Its shapes have too many points')
        if (tag === 'td' || tag === 'th') over(cells += spans('colspan') * spans('rowspan'), L.cells, 'Its tables have too many cells')
        if (tag === 'col') over(columns += spans('span'), L.columns, 'Its tables have too many columns')
        if (tag === 'input' || tag === 'textarea') {
          over(++fields, L.fields, `It drew more than ${L.fields} fields`)
          // Use the same normalized attributes for the cue and for the actual element.
          const type = tag === 'input' ? (given.type ?? '').toLowerCase() : ''
          if (tag === 'input') n[1] = { ...given, type }
          if (!omitInput.test(type) && !/^(checkbox|radio|range)$/.test(type) && given.disabled == null && given.readonly == null) editable = true
        }
        if (tag === 'img' && given.src && !seen.has(given.src)) {
          over(seen.add(given.src).size, L.pictures, `It drew more than ${L.pictures} pictures`)
          over(pixels += rules.picture(given.src).pixels, L.pixels, 'Its pictures are too large')
        }
        walk(kids(n), depth + 1)
      }
    }
    if (!Array.isArray(tree)) throw new Limit(odd)
    walk(tree, 1)
    rules.keep(seen)
    return editable
  }
  /** What this node may become there, or null. */
  function kind(n, at) {
    if (typeof n === 'string') return { text: n }
    const tag = rules.element(n[0], at)
    if (tag === 'input' && omitInput.test(n[1].type)) return null
    return tag ? { tag, ns: at.svg || tag === 'svg' ? SVG : HTML } : null
  }
  function attributes({ tag, ns }, given) {
    const out = new Map()
    for (const [key, v] of Object.entries(given)) {
      const one = rules.attribute(tag, ns === SVG, key, String(v))
      if (one) out.set(one[0], one[1])
    }
    if (tag === 'button') out.set('type', 'button')
    if (tag === 'input' || tag === 'textarea') out.set('autocomplete', 'off')
    return out
  }
  function dress(el, want, given) {
    const next = attributes(want, given)
    for (const name of el.getAttributeNames()) if (!next.has(name)) { el.removeAttribute(name); if (name === 'checked') el.checked = false }
    for (const [name, value] of next) {
      if (el.getAttribute(name) === value) continue
      el.setAttribute(name, value)
      // What the user is typing stays
      if (name === 'value' && 'value' in el && el !== active()) el.value = value
      if (name === 'checked') el.checked = true
    }
  }
  const inside = (want, at) => ({ svg: want.ns === SVG, table: at.table || want.tag === 'table' })
  function build(node, want, at) {
    if (want.text !== undefined) return text(want.text)
    const el = create(want.ns, want.tag)
    dress(el, want, node[1])
    morph(el, kids(node), inside(want, at))
    return el
  }
  function morph(el, list, at) {
    let i = 0
    for (const node of list) {
      const want = kind(node, at), have = el.childNodes[i]
      if (!want) continue
      i++
      if (!have) el.appendChild(build(node, want, at))
      else if (want.text !== undefined ? have.nodeType !== 3 : have.localName !== want.tag || have.namespaceURI !== want.ns) el.replaceChild(build(node, want, at), have)
      else if (want.text !== undefined) { if (have.data !== want.text) have.data = want.text }
      else { dress(have, want, node[1]); morph(have, kids(node), inside(want, at)) }
    }
    while (el.childNodes.length > i) el.removeChild(el.lastChild)
    if (el.localName === 'textarea' && el !== active() && el.value !== el.textContent) el.value = el.textContent
  }

  // ---- What it covers. Painting comes after this, and nothing can stop it then. So everything that is laid out counts,
  // also what lies outside the card or cannot be seen: it could still move or scroll into view
  const style = getComputedStyle, SHAPE = /^(path|rect|circle|ellipse|line|polyline|polygon|text|tspan)$/
  function covered(el, w, h) {
    const r = el.getBoundingClientRect()
    let more = 0
    if (el.namespaceURI === SVG && SHAPE.test(el.localName)) {
      const { stroke, strokeWidth, vectorEffect } = style(el), m = stroke === 'none' ? null : el.getScreenCTM()
      if (m) more = parseFloat(strokeWidth) * (vectorEffect === 'non-scaling-stroke' ? 1 : Math.sqrt(Math.abs(m.a * m.d - m.b * m.c))) * 2 || 0
    }
    if (Math.max(r.width, r.height) + more > L.far) throw new Limit('It drew something far too large')
    return r.width + more && r.height + more ? Math.min(r.width + more, w) * Math.min(r.height + more, h) : 0
  }
  /** Boxes that cost far more to paint than their size says: each of these makes the browser draw it apart from the rest. */
  function effects(el) {
    const s = style(el), broken = /dotted|dashed|double/
    return (s.opacity < 1) + (s.transform !== 'none') + (s.overflowX !== 'visible') + (s.getPropertyValue('box-shadow') !== 'none') + (s.backgroundImage.split('gradient(').length - 1) + (broken.test(s.borderTopStyle + s.borderRightStyle + s.borderBottomStyle + s.borderLeftStyle) ? 4 : 0) + (broken.test(s.outlineStyle) ? 4 : 0)
  }
  // A card that is still unfolding is low, and would seem full at once
  const card = () => [Math.max(innerWidth, 300), Math.max(innerHeight, 200)]
  /** Rows and grids with a ratio of their own inside each other are measured over and over, so there it does not count. */
  function flatten() {
    for (const el of root.getElementsByTagName('*')) {
      const s = style(el)
      if (/flex|grid/.test(s.display) && s.aspectRatio !== 'auto') el.style.setProperty('aspect-ratio', 'auto', 'important')
    }
  }
  function spread() {
    flatten()
    const [w, h] = card(), most = Math.min(L.cover * w * h, L.area)
    let sum = 0, extra = 0
    for (const el of root.getElementsByTagName('*')) {
      const more = effects(el)
      if ((sum += covered(el, w, h) * (1 + more)) > most) throw new Limit('It draws too many large things on top of each other')
      if ((extra += more) > L.effects) throw new Limit('It has too many dashed borders, shadows, gradients, or clipped, turned or see-through boxes')
    }
    calm()
  }
  // Motion never ends by itself, so there is less room for it
  let pacing = false
  function calm() {
    if (body.className) return
    const moving = new Set(document.getAnimations().map(a => a.effect?.target).filter(Boolean)), [w, h] = card()
    let sum = 0
    for (const el of moving) sum += covered(el, w, h)
    if (moving.size > L.moving || sum > L.movingCover * w * h) { body.className = 'still'; return }
    if (moving.size && !pacing) { pacing = true; requestAnimationFrame(at => pace(at, [])) }
  }
  /** Turns motion off when the pictures come too slowly. */
  function pace(last, took) {
    requestAnimationFrame(now => {
      if (now - last < 1000) took.push(now - last)
      if (took.length < 40) { pace(now, took); return }
      pacing = false
      if (took.sort((a, b) => a - b)[20] > L.slowFrame) body.className = 'still'
      else setTimeout(measure, 3000)
    })
  }
  // A new size can lay everything out differently
  const measure = () => {
    if (!worker) return
    const at = performance.now()
    try { spread() } catch (e) { stop(e instanceof Limit ? e.message : 'FLESH could not draw what it answered'); return }
    if (performance.now() - at > L.stuckMs) stopSlow()
  }
  addEventListener('resize', () => {
    measure()
    // Opening the keyboard may have shortened the visible frame below the caret.
    const el = active()
    if (el && field(el)) el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  })
  let soon = 0
  for (const name of ['animationstart', 'transitionrun']) root.addEventListener(name, () => { soon ||= setTimeout(() => { soon = 0; measure() }, 0) })

  function draw() {
    drawing = 0
    if (!worker || wanted === null) return
    if (held && performance.now() < held.until) { drawing = setTimeout(draw, 50); return }
    const next = wanted, at = performance.now()
    wanted = null
    if (next !== drawn) {
      try {
        const tree = JSON.parse(next)
        // Wait for the page to reserve the label before displaying the first field.
        const hasFields = weigh(tree)
        if (hasFields && !labelled) {
          wanted = next
          say({ fields: true })
          return
        }
        morph(root, tree, { svg: false, table: false })
        spread()
        // Drop the cue only after the last typing control has left the DOM.
        if (!hasFields && labelled) { labelled = false; say({ fields: false }) }
        drawn = next
      } catch (e) { root.textContent = ''; stop(e instanceof Limit ? e.message : 'FLESH could not draw what it answered'); return }
    }
    cost = performance.now() - at
    // Painting comes later. It counts for how long the next drawing has to wait
    requestAnimationFrame(from => requestAnimationFrame(to => { cost += Math.max(0, to - from - 34) }))
    slow = cost > L.slowMs ? slow + 1 : 0
    if (slow >= L.slowTimes || cost > L.stuckMs) { stopSlow(); return }
    if (failed || !shown) { failed = false; shown = true; say({ drawn: true }) }
  }

  // ---- The worker
  function fromWorker(e) {
    const now = performance.now()
    if (now - since > 1000) { since = now; count = 0 }
    if (++count > L.perSecond) { stop('It sent too many messages'); return }
    const m = e.data
    if (m === null || typeof m !== 'object') return
    if (m.pong === true) { waiting = 0; return }
    if (typeof m.error === 'string') { fail(m.error); return }
    if (typeof m.tree !== 'string') return
    if (m.tree.length > L.text) { stop('It drew too much at once'); return }
    wanted = m.tree
    drawing ||= setTimeout(draw, shown ? Math.max(L.drawMs, cost * 10) : 0)
  }
  function start({ runtime, script, style }) {
    if (worker) return
    const { css, why } = rules.sheet(style)
    if (why) { say({ stopped: why }); return }
    styleTag.textContent = css
    const head = `(${runtime})(${JSON.stringify(L)});\n`
    lines = head.split('\n').length - 1
    const url = URL.createObjectURL(new Blob([head, String(script)], { type: 'text/javascript' }))
    worker = new Worker(url)
    worker.onmessage = fromWorker
    worker.onerror = e => { e.preventDefault(); fail(`${e.message || 'The code did not start'}${e.lineno > lines ? ` (line ${e.lineno - lines})` : ''}`) }
    if (latest) worker.postMessage({ data: latest })
    ticker = setInterval(() => {
      if (waiting >= L.missed) { stop('It did not answer for a few seconds'); return }
      waiting++
      say({ alive: true })
      worker?.postMessage({ ping: true })
    }, L.pingMs)
  }

  const known = new Set()
  function addFonts(list) {
    for (const { family, weight, style, range, data } of list) {
      const key = [family, weight, style, range].join()
      if (known.has(key)) continue
      known.add(key)
      const face = new FontFace(family, data, { weight, style, unicodeRange: range })
      fonts.add(face)
      face.load().catch(() => {})
    }
  }

  // ---- The page. Only the first message with the right number is heard, and only from the page around the frame
  addEventListener('message', function first(e) {
    if (e.source !== top || e.data?.nonce !== nonce || !e.ports[0]) return
    removeEventListener('message', first)
    port = e.ports[0]
    port.onmessage = ({ data: m }) => {
      if (typeof m.theme === 'string') themeTag.textContent = m.theme
      if (m.data) { latest = m.data; worker?.postMessage({ data: m.data }) }
      if (m.start) start(m.start)
      if (m.labelled && !labelled) { labelled = true; if (!drawing) draw() }
      if (m.fonts) addFonts(m.fonts)
    }
  })

  // ---- The user. `isTrusted` is false for everything a script makes up
  const near = (e, name) => { const el = e.target?.closest?.(`[${name}]`); return el && root.contains(el) && !el.disabled ? el : null }
  const field = el => /^(input|textarea)$/.test(el.localName)
  const event = (el, value) => worker?.postMessage({ event: { name: String(el.getAttribute('data-on')).slice(0, 80), value } })
  // Choose the innermost action once, including a press that starts on neither.
  // Expiry of the drawing pause never expires the check on release.
  function action(e) {
    const act = near(e, 'data-press'), on = near(e, 'data-agent'), local = near(e, 'data-on')
    const agent = on && (!act || act === on || !on.contains(act))
    return {
      kind: agent ? 'agent' : act ? 'press' : 'none',
      target: agent ? on.getAttribute('data-agent') : act,
      name: local?.getAttribute('data-on'), value: local?.getAttribute('data-value'),
    }
  }
  const same = (a, b) => a?.kind === b.kind && a.target === b.target && a.name === b.name && a.value === b.value
  let held = null, keyPress = null, forwarding = false
  let menuPress = false
  function hold(e) {
    if (e.isTrusted) menuPress = e.button === 2 || e.pointerType === 'touch' || e.ctrlKey
    if (!e.isTrusted || e.button !== 0 || e.isPrimary === false || (held && e.type === 'mousedown')) return
    forwarding = false
    const start = action(e)
    held = { ...start, pointerType: e.pointerType, until: start.kind === 'none' ? 0 : performance.now() + L.holdMs }
  }
  // After a right-click WebKit leaves out the next pointerdown.
  for (const name of ['pointerdown', 'mousedown']) addEventListener(name, hold)
  addEventListener('pointercancel', () => { held = null })
  for (const name of ['pointerup', 'mouseup']) addEventListener(name, e => {
    const was = held
    if (!was || e.button !== 0) return
    // Click can land on a common ancestor of the two ends of the gesture.
    if (!same(was, action(e))) was.cancelled = true
    setTimeout(() => { if (held === was) held = null }, 400)
  })
  function activate(e, start) {
    // A label forwards a second click to its control without another pointerdown.
    if (!start) return
    const now = action(e)
    if (!same(start, now) || start.cancelled) { e.preventDefault(); return }
    const on = near(e, 'data-on')
    if (on && !field(on)) event(on, String(on.getAttribute('data-value') ?? '').slice(0, L.value))
    if (now.kind === 'press') say({ press: true })
    if (now.kind === 'agent') say({ agent: now.target })
  }
  // The label's default action can send a second trusted click with detail 0
  // (WebKit). Notice the words before propagation can stop. Leave both clicks
  // to the browser, including focus and the control's normal input event.
  root.addEventListener('click', e => {
    if (e.target.closest('button,input,textarea,label')?.localName !== 'label') return
    held = null
    forwarding = true
    setTimeout(() => { forwarding = false }, 0)
  }, true)
  root.addEventListener('click', e => {
    if (!e.isTrusted || forwarding) return
    // Firefox can send a tap's compatibility mouse events to a replacement
    // frame. Only the frame that saw the touch begin may accept its click.
    if (e.pointerType === 'touch' && held?.pointerType !== 'touch') {
      held = null
      e.preventDefault()
      return
    }
    // Assistive clicks have no preceding pointer or key event.
    const start = held ?? (e.detail === 0 ? keyPress?.start ?? action(e) : null)
    held = null
    activate(e, start)
    if (e.detail > 0 && !field(e.target)) say({ leave: true })
  })
  // Native Enter clicks on keydown and Space clicks on keyup. Use the same
  // release check for both, without synthesising clicks or trusting the worker.
  root.addEventListener('keydown', e => {
    if (!e.isTrusted || (e.key !== ' ' && e.key !== 'Enter')) return
    forwarding = false // Space can arrive before the label's timer runs.
    if (e.target.localName === 'button') e.preventDefault()
    else if (!['checkbox', 'radio'].includes(e.target.type)) return
    if (!e.repeat) keyPress = { key: e.key, button: e.target, start: action(e) }
  })
  root.addEventListener('keyup', e => {
    if (!e.isTrusted || keyPress?.key !== e.key) return
    const was = keyPress
    if (was.button.localName !== 'button') {
      // Checkboxes and radios need their default click to change state.
      setTimeout(() => { if (keyPress === was) keyPress = null }, 0)
      return
    }
    e.preventDefault()
    keyPress = null
    if (e.target === was.button && !was.button.disabled) activate(e, was.start)
  })
  root.addEventListener('focusout', () => { keyPress = null })
  addEventListener('blur', () => { keyPress = held = null; menuPress = false })
  root.addEventListener('input', e => {
    const on = near(e, 'data-on')
    if (e.isTrusted && on && field(on)) event(on, on.type === 'checkbox' ? on.checked : String(on.value).slice(0, L.value))
  })
  addEventListener('keydown', e => { if (e.isTrusted && e.key === 'Escape') say({ leave: true }) })
  addEventListener('contextmenu', e => {
    if (!e.isTrusted) return
    // WebKit can deliver contextmenu here after the surface handled both
    // down and up. Only a press that began in this frame opens its menu.
    const here = menuPress
    menuPress = false
    if (field(e.target)) return
    e.preventDefault()
    if (here || e.button !== 2) say({ menu: { x: e.clientX, y: e.clientY } })
  })

  const room = (el, dx, dy) => {
    for (; el && el !== body; el = el.parentNode) {
      const y = Math.abs(dy) >= Math.abs(dx), max = y ? el.scrollHeight - el.clientHeight : el.scrollWidth - el.clientWidth
      if (max <= 1 || !/auto|scroll/.test(getComputedStyle(el)[y ? 'overflowY' : 'overflowX'])) continue
      const at = y ? el.scrollTop : el.scrollLeft
      if ((y ? dy : dx) > 0 ? at < max - 1 : at > 1) return true
    }
    return false
  }
  addEventListener('wheel', e => {
    if (!e.isTrusted || e.ctrlKey || e.metaKey) return
    if (room(e.target, e.deltaX, e.deltaY)) return
    e.preventDefault()
    say({ wheel: { dx: e.deltaX, dy: e.deltaY, mode: e.deltaMode, x: e.clientX, y: e.clientY } })
  }, { passive: false })
  let pan = null
  addEventListener('touchstart', e => { const t = e.touches[0]; pan = e.touches.length === 1 ? { x: t.clientX, y: t.clientY, at: e.timeStamp, on: false, vx: 0, vy: 0 } : null }, { passive: true })
  addEventListener('touchmove', e => {
    if (!pan || e.touches.length !== 1) return
    const t = e.touches[0], dx = pan.x - t.clientX, dy = pan.y - t.clientY, dt = Math.max(1, e.timeStamp - pan.at)
    if (!pan.on && (Math.hypot(dx, dy) < 8 || /^(range)$/.test(e.target.type ?? ''))) return
    if (!pan.on && room(e.target, dx, dy)) { pan = null; return }
    if (e.cancelable) e.preventDefault()
    // The page moves the frame along, so the finger's own place says nothing about the speed
    pan = { x: t.clientX, y: t.clientY, at: e.timeStamp, on: true, vx: dx / dt, vy: dy / dt }
    say({ pan: { phase: 'move', dx, dy, x: t.clientX, y: t.clientY, vx: 0, vy: 0 } })
  }, { passive: false })
  const end = e => { if (pan?.on) say({ pan: { phase: 'end', dx: 0, dy: 0, x: pan.x, y: pan.y, vx: e.type === 'touchend' ? pan.vx : 0, vy: e.type === 'touchend' ? pan.vy : 0 } }); pan = null }
  addEventListener('touchend', end, { passive: true })
  addEventListener('touchcancel', end, { passive: true })
}

/** First thing in the worker. The policy already blocks what reaches out; without it a mistake there is not enough. */
export function runtime(L) {
  'use strict'
  const post = self.postMessage.bind(self), listen = self.addEventListener.bind(self), write = JSON.stringify, fail = Error
  // What a component gets to see. Nothing that holds bytes is on it: those are the quick way to use up the memory
  const KEEP = new Set('Object Function Array Number parseFloat parseInt Infinity NaN undefined Boolean String Symbol Date Promise RegExp Error AggregateError EvalError RangeError ReferenceError SyntaxError TypeError URIError JSON Math Intl Map Set WeakMap WeakSet WeakRef BigInt Proxy Reflect Iterator isNaN isFinite decodeURI decodeURIComponent encodeURI encodeURIComponent globalThis self console performance setTimeout clearTimeout setInterval clearInterval queueMicrotask structuredClone atob btoa URL URLSearchParams Event EventTarget addEventListener removeEventListener dispatchEvent constructor'.split(' '))
  for (let o = self; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) for (const name of Object.getOwnPropertyNames(o)) {
    if (KEEP.has(name)) continue
    try { delete o[name] } catch {}
    try { if (name in self) Object.defineProperty(self, name, { value: undefined, writable: false, configurable: false }) } catch {}
  }
  delete URL.createObjectURL

  // ---- HTML to a tree. Forgiving like a browser, but it needs no page
  const VOID = new Set('br hr img input col wbr area base embed link meta source track param'.split(' ')), RAW = new Set('script style iframe noscript template object noembed noframes xmp textarea title'.split(' '))
  const SIGNS = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', middot: '·', bull: '•', hellip: '…', ndash: '–', mdash: '—', times: '×', divide: '÷', minus: '−', larr: '←', rarr: '→', uarr: '↑', darr: '↓', harr: '↔', check: '✓', cross: '✗', copy: '©', reg: '®', trade: '™', deg: '°', plusmn: '±', micro: 'µ', euro: '€', pound: '£', yen: '¥', cent: '¢', sect: '§', para: '¶', laquo: '«', raquo: '»', lsaquo: '‹', rsaquo: '›', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', infin: '∞', ne: '≠', le: '≤', ge: '≥', asymp: '≈', sum: '∑', thinsp: '\u2009', ensp: '\u2002', emsp: '\u2003', shy: '\u00ad', zwnj: '\u200c' }
  const plain = s => s.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]+));?/gi, (all, hex, dec, name) => {
    if (name) return SIGNS[name] ?? all
    const n = hex ? parseInt(hex, 16) : +dec
    return n && n < 0x110000 && !(n >= 0xD800 && n < 0xE000) ? String.fromCodePoint(n) : '\ufffd'
  })
  // Opening one of these ends an open one of those, up to the element named last
  const ENDS = { li: ['li', 'ul ol'], dt: ['dt dd', 'dl'], dd: ['dt dd', 'dl'], td: ['td th', 'tr'], th: ['td th', 'tr'], tr: ['tr td th', 'table'], tbody: ['tr td th thead tbody', 'table'], tfoot: ['tr td th thead tbody', 'table'] }
  const BLOCK = new Set('div p h1 h2 h3 h4 h5 h6 ul ol dl table section article header footer main aside nav figure blockquote pre hr fieldset details'.split(' '))
  function tree(html) {
    const root = ['', {}], open = [root], tag = /<!--[\s\S]*?(?:-->|$)|<![^>]*>|<(\/?)([a-z][^\s\/>]*)/gi, attr = /\s*\/?\s*(?:([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?)?/y
    const put = s => { if (s) open[open.length - 1].push(plain(s)) }
    const within = name => open.some(e => e[0] === name)
    const close = (names, until) => { for (let i = open.length - 1; i > 0; i--) { if (until.includes(open[i][0])) return; if (names.includes(open[i][0])) { open.length = i; if (names.length < 2) return } } }
    let at = 0
    for (let m; (m = tag.exec(html));) {
      put(html.slice(at, m.index))
      at = tag.lastIndex
      if (!m[2]) continue
      const svg = within('svg') && !/^svg$/i.test(m[2]), name = svg ? m[2] : m[2].toLowerCase()
      if (m[1]) { // closes the nearest open one by that name
        const end = html.indexOf('>', at)
        at = tag.lastIndex = end < 0 ? html.length : end + 1
        for (let i = open.length - 1; i > 0; i--) if (open[i][0].toLowerCase() === name.toLowerCase()) { open.length = i; break }
        continue
      }
      const given = {}
      for (attr.lastIndex = at; ;) {
        const a = attr.exec(html)
        at = attr.lastIndex || at
        if (!a?.[1]) break
        if (!(a[1] in given)) Object.defineProperty(given, svg ? a[1] : a[1].toLowerCase(), { value: plain(a[2] ?? a[3] ?? a[4] ?? ''), enumerable: true, configurable: true })
        attr.lastIndex = at
      }
      const alone = html[at - 1] === '/'
      while (at < html.length && html[at] !== '>') at++
      at = tag.lastIndex = Math.min(html.length, at + 1)
      if (!svg) {
        if (BLOCK.has(name)) close(['p'], ['button', 'td', 'th', 'li'])
        if (ENDS[name]) close(ENDS[name][0].split(' '), ENDS[name][1].split(' '))
      }
      const node = [name, given]
      open[open.length - 1].push(node)
      if (!svg && RAW.has(name)) {
        const end = html.toLowerCase().indexOf(`</${name}`, at), stop = end < 0 ? html.length : end
        if (name === 'textarea') node.push(plain(html.slice(at, stop).replace(/^\n/, '')))
        at = tag.lastIndex = stop
        open.push(node)
      } else if (!(svg ? alone : VOID.has(name) || (name === 'svg' && alone))) open.push(node)
    }
    put(html.slice(at))
    return root.slice(2)
  }

  class Html { constructor(text) { this.text = text } toString() { return this.text } }
  const esc = v => String(v).replace(/[&<>"'`]/g, c => `&#${c.charCodeAt(0)};`)
  const put = v => v == null || v === false || v === true ? '' : v instanceof Html ? v.text : Array.isArray(v) ? v.map(put).join('') : esc(v)
  const html = (parts, ...values) => new Html(parts.map((p, i) => i ? put(values[i - 1]) + p : p).join(''))
  const on = new Map(), state = {}
  let view = null, data = null, queued = false
  const why = e => { const s = `${e?.message ?? e}`; return s.length > 400 ? 'It failed with a very long message' : s }
  const context = () => ({ inputs: data.inputs, live: data.live, theme: data.theme, state })
  function draw() {
    queued = false
    if (!view || !data) return
    try {
      const out = view(context())
      if (typeof out?.then === 'function') throw new Error('flesh.render must return html`...` at once, not a promise')
      const drawing = write(tree(put(out)))
      // Copying a huge text to the page would cost more than what it is used for
      if (typeof drawing !== 'string' || drawing.length > L.text) throw new fail(`It drew too much at once: more than ${L.text / 1000} KB`)
      post({ tree: drawing })
    } catch (e) { post({ error: why(e) }) }
  }
  const update = () => { if (!queued) { queued = true; setTimeout(draw, 0) } }
  const flesh = Object.freeze({
    render(fn) { if (typeof fn !== 'function') throw new Error('flesh.render needs a function'); view = fn; update() },
    on(name, fn) { on.set(String(name), fn) },
    update,
  })
  for (const [name, value] of Object.entries({ flesh, html, esc })) Object.defineProperty(self, name, { value })
  listen('message', ({ data: m, isTrusted }) => {
    if (!isTrusted) return
    if (m.ping) { post({ pong: true }); return }
    if (m.data) { data = m.data; update(); return }
    if (!m.event || !data) return
    try { on.get(m.event.name)?.(m.event.value, context()); update() } catch (e) { post({ error: why(e) }) }
  })
  listen('unhandledrejection', e => { e.preventDefault(); post({ error: why(e.reason) }) })
}
