// Everything that runs inside the locked frame of a custom component (design: apps/daemon/CUSTOM_COMPONENTS.md).
// `bridge` is FLESH's own code in the frame. `runtime` starts the worker in which the component's code runs.
// Both are sent as text, so neither may use anything from outside itself.
//
// The worker can only answer with text. The bridge rebuilds that text from lists of allowed tags and attributes,
// so nothing the component writes is ever parsed into the live page of the frame.

export const LIMITS = Object.freeze({
  html: 100_000, nodes: 3000, depth: 40, // one drawing
  drawMs: 100, slowMs: 400, slowTimes: 3, // at most ten drawings a second, and drawing takes a tenth of the time
  perSecond: 120, // messages from the worker
  pingMs: 2000, missed: 2, // no answer to two pings in a row ends it
  value: 2000, // text from an input field
})

/** `<meta>` policy of the frame. The worker inherits it. */
export const frameCsp = nonce => `default-src 'none'; script-src 'nonce-${nonce}'; worker-src blob:; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'`

export const FRAME_CSS = 'html,body{margin:0;height:100%;background:transparent}body{color:var(--fg);font:14px/1.5 var(--font);overflow:hidden}#root{box-sizing:border-box;height:100%;padding:16px 18px;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin}h1,h2,h3,h4{margin:0;font-family:var(--display);color:var(--fg);line-height:1.25}p{margin:0}code,pre{font-family:var(--mono)}button,input,select,textarea{font:inherit;color:inherit}[data-press],[data-on],button{cursor:pointer}:focus-visible{outline:2px solid var(--accent);outline-offset:2px}'

/** The whole document of the frame. It holds nothing of the component. */
export function frameDocument(nonce) {
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${frameCsp(nonce)}"><meta charset="utf-8"><style>${FRAME_CSS}</style><style id="theme"></style><style id="style"></style><body><div id="root"></div><script nonce="${nonce}">(${bridge})(${JSON.stringify(nonce)},${JSON.stringify(LIMITS)})</script>`
}

export function bridge(nonce, L) {
  'use strict'
  // Taken before the component draws anything, so that no name or id in its HTML can stand in for them
  const root = document.getElementById('root'), themeTag = document.getElementById('theme'), styleTag = document.getElementById('style')
  const create = document.createElementNS.bind(document), text = document.createTextNode.bind(document)
  const top = parent, HTML = root.namespaceURI, SVG = 'http://www.w3.org/2000/svg'
  const words = s => new Set(s.split(' '))
  const TAGS = words('div span p br hr h1 h2 h3 h4 h5 h6 b strong i em u s small sub sup code pre kbd samp blockquote ul ol li dl dt dd table caption thead tbody tfoot tr th td colgroup col figure figcaption img section article header footer main aside nav button input select option optgroup textarea label progress meter details summary output fieldset legend time mark abbr bdi bdo wbr')
  const SHAPES = words('svg g path rect circle ellipse line polyline polygon text tspan defs linearGradient radialGradient stop clipPath mask pattern title desc')
  const ANY = words('class id title style role tabindex hidden dir lang')
  const OWN = {
    img: words('src alt width height'), td: words('colspan rowspan'), th: words('colspan rowspan scope'), col: words('span'), ol: words('start reversed type'), li: words('value'),
    input: words('type value checked min max step placeholder name disabled readonly maxlength'), textarea: words('rows cols placeholder name disabled readonly maxlength'),
    select: words('name multiple disabled size'), option: words('value selected disabled label'), optgroup: words('label disabled'), button: words('disabled'), fieldset: words('disabled'),
    progress: words('value max'), meter: words('value min max low high optimum'), details: words('open'), time: words('datetime'), label: words('for'),
  }
  const SVG_OWN = words('viewBox preserveAspectRatio width height x y x1 y1 x2 y2 cx cy r rx ry fx fy d points transform fill fill-opacity fill-rule stroke stroke-width stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset stroke-opacity stroke-miterlimit opacity offset stop-color stop-opacity gradientUnits gradientTransform spreadMethod clip-path clip-rule clipPathUnits mask maskUnits maskContentUnits patternUnits patternContentUnits patternTransform text-anchor dominant-baseline font-size font-weight font-family letter-spacing dx dy rotate pathLength vector-effect')
  const INPUTS = words('text number range checkbox radio search color date time')
  let port = null, worker = null, latest = null, drawn = '', drawing = 0, cost = 0, slow = 0, wanted = null
  let count = 0, since = 0, waiting = 0, ticker = 0, failed = '', shown = false, lines = 0

  const say = message => port?.postMessage(message)
  function stop(why) {
    if (!worker) return
    worker.terminate()
    worker = null
    clearInterval(ticker)
    clearTimeout(drawing)
    say({ stopped: String(why).slice(0, 300) })
  }
  function fail(why) {
    why = String(why).slice(0, 400)
    if (failed !== why) say({ error: failed = why })
  }

  // ---- Drawing
  const allowed = n => n.nodeType === 3 || (n.nodeType === 1 && (n.namespaceURI === HTML ? TAGS : n.namespaceURI === SVG ? SHAPES : ANY).has(n.localName) && (n.namespaceURI === HTML || n.namespaceURI === SVG))
  function attributes(from) {
    const out = new Map(), tag = from.localName, svg = from.namespaceURI === SVG
    for (const { name, value } of from.attributes) {
      if (!(ANY.has(name) || /^(aria|data)-[a-z0-9-]+$/.test(name) || (svg ? SVG_OWN.has(name) : OWN[tag]?.has(name)))) continue
      if (tag === 'img' && name === 'src' && !/^data:image\/(png|jpeg|gif|webp|svg\+xml)[;,]/i.test(value)) continue
      if (svg && name !== 'style' && /url\(/i.test(value) && !/^\s*url\(\s*["']?#[\w-]+["']?\s*\)\s*$/i.test(value)) continue
      if (name === 'tabindex' && !/^(0|-1)$/.test(value)) continue
      if (name === 'type' && tag === 'input' && !INPUTS.has(value)) continue
      out.set(name, value)
    }
    if (tag === 'button') out.set('type', 'button')
    return out
  }
  function dress(el, from) {
    const next = attributes(from)
    for (const name of el.getAttributeNames()) if (!next.has(name)) { el.removeAttribute(name); if (name === 'checked') el.checked = false }
    for (const [name, value] of next) {
      if (el.getAttribute(name) === value) continue
      el.setAttribute(name, value)
      // What the user is typing stays
      if (name === 'value' && 'value' in el && el !== document.activeElement) el.value = value
      if (name === 'checked') el.checked = true
    }
  }
  function build(from, depth) {
    if (from.nodeType === 3) return text(from.data)
    const el = create(from.namespaceURI, from.localName)
    dress(el, from)
    morph(el, from, depth + 1)
    return el
  }
  function morph(el, from, depth) {
    if (depth > L.depth) return
    const next = Array.prototype.filter.call(from.childNodes, allowed)
    for (let i = 0; i < next.length; i++) {
      const want = next[i], have = el.childNodes[i]
      if (!have) el.appendChild(build(want, depth))
      else if (have.nodeType !== want.nodeType || have.localName !== want.localName || have.namespaceURI !== want.namespaceURI) el.replaceChild(build(want, depth), have)
      else if (have.nodeType === 3) { if (have.data !== want.data) have.data = want.data }
      else { dress(have, want); morph(have, want, depth + 1) }
    }
    while (el.childNodes.length > next.length) el.removeChild(el.lastChild)
    if (el.localName === 'textarea' && el !== document.activeElement && el.value !== el.textContent) el.value = el.textContent
  }
  function draw() {
    drawing = 0
    if (!worker || wanted === null) return
    const html = wanted, at = performance.now()
    wanted = null
    if (html !== drawn) {
      const page = new DOMParser().parseFromString(html, 'text/html') // inert: runs and loads nothing
      if (page.getElementsByTagName('*').length > L.nodes) { stop('It drew too many elements'); return }
      morph(root, page.body, 0)
      drawn = html
      void root.scrollHeight // the browser's own share of the work counts too
    }
    cost = performance.now() - at
    slow = cost > L.slowMs ? slow + 1 : 0
    if (slow >= L.slowTimes) { stop('Drawing it takes too long'); return }
    if (failed || !shown) { failed = ''; shown = true; say({ drawn: true }) }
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
    if (typeof m.html !== 'string') return
    if (m.html.length > L.html) { stop('It drew too much at once'); return }
    wanted = m.html
    drawing ||= setTimeout(draw, Math.max(cost ? L.drawMs : 0, cost * 10))
  }
  function start({ runtime, script, style }) {
    if (worker) return
    styleTag.textContent = String(style)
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
      document.fonts.add(face)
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
      if (m.fonts) addFonts(m.fonts)
    }
  })

  // ---- The user. `isTrusted` is false for everything a script makes up
  const near = (e, name) => { const el = e.target?.closest?.(`[${name}]`); return el && root.contains(el) && !el.disabled ? el : null }
  const field = el => /^(input|select|textarea)$/.test(el.localName)
  const event = (el, value) => worker?.postMessage({ event: { name: String(el.getAttribute('data-on')).slice(0, 80), value } })
  root.addEventListener('click', e => {
    if (!e.isTrusted) return
    const on = near(e, 'data-on')
    if (on && !field(on)) event(on, String(on.getAttribute('data-value') ?? '').slice(0, L.value))
    if (near(e, 'data-press')) say({ press: true })
    // Keys go back to the page, unless the user is filling something in
    if (e.detail > 0 && !field(e.target)) say({ leave: true })
  })
  root.addEventListener('input', e => {
    const on = near(e, 'data-on')
    if (e.isTrusted && on && field(on)) event(on, on.type === 'checkbox' ? on.checked : String(on.value).slice(0, L.value))
  })
  addEventListener('keydown', e => { if (e.isTrusted && e.key === 'Escape') say({ leave: true }) })
  addEventListener('contextmenu', e => { if (!e.isTrusted || field(e.target)) return; e.preventDefault(); say({ menu: { x: e.clientX, y: e.clientY } }) })

  const room = (el, dx, dy) => {
    for (; el && el !== document.body; el = el.parentNode) {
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

/** First thing in the worker. The policy already blocks these; without them a mistake there is not enough. */
export function runtime(L) {
  'use strict'
  const post = self.postMessage.bind(self), listen = self.addEventListener.bind(self)
  for (const name of ['fetch', 'fetchLater', 'XMLHttpRequest', 'WebSocket', 'WebSocketStream', 'EventSource', 'WebTransport', 'RTCPeerConnection', 'importScripts', 'Worker', 'SharedWorker', 'BroadcastChannel', 'indexedDB', 'caches', 'cookieStore', 'navigator', 'Notification', 'FileReaderSync', 'postMessage', 'close']) {
    for (let o = self; o; o = Object.getPrototypeOf(o)) { try { delete o[name] } catch {} }
    try { Object.defineProperty(self, name, { value: undefined, writable: false, configurable: false }) } catch {}
  }
  class Html { constructor(text) { this.text = text } toString() { return this.text } }
  const esc = v => String(v).replace(/[&<>"'`]/g, c => `&#${c.charCodeAt(0)};`)
  const put = v => v == null || v === false || v === true ? '' : v instanceof Html ? v.text : Array.isArray(v) ? v.map(put).join('') : esc(v)
  const html = (parts, ...values) => new Html(parts.map((p, i) => i ? put(values[i - 1]) + p : p).join(''))
  const on = new Map(), state = {}
  let view = null, data = null, queued = false
  const why = e => String(e?.message ?? e).slice(0, 400)
  const context = () => ({ inputs: data.inputs, live: data.live, theme: data.theme, state })
  function draw() {
    queued = false
    if (!view || !data) return
    try {
      const out = view(context())
      if (typeof out?.then === 'function') throw new Error('flesh.render must return html`...` at once, not a promise')
      post({ html: put(out) })
    } catch (e) { post({ error: why(e) }) }
  }
  const update = () => { if (!queued) { queued = true; setTimeout(draw, 0) } }
  const flesh = Object.freeze({
    render(fn) { if (typeof fn !== 'function') throw new Error('flesh.render needs a function'); view = fn; update() },
    on(name, fn) { on.set(String(name), fn) },
    update,
  })
  for (const [name, value] of Object.entries({ flesh, html, esc })) Object.defineProperty(self, name, { value })
  listen('message', ({ data: m }) => {
    if (m.ping) { post({ pong: true }); return }
    if (m.data) { data = m.data; update(); return }
    if (!m.event || !data) return
    try { on.get(m.event.name)?.(m.event.value, context()); update() } catch (e) { post({ error: why(e) }) }
  })
  listen('unhandledrejection', e => { e.preventDefault(); post({ error: why(e.reason) }) })
}
