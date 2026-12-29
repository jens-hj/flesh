// Canvas2D view of a daemon-side `vt.Terminal`. The daemon owns the screen, so this file parses no
// escape sequences: it paints rows, sends keys, and reports its size.
//
// GET /api/terminal/{id}/stream   event `full`  { gen, rows, cols, alt, cursor, scroll, title, pwd, lines: [RowWire] }
//                                 event `delta` { gen, cursor, scroll, dirty_rows: [{ i, ...RowWire }] }
//                                 event `exit`  { exit_code, signal }
// RowWire  { wrapped, ls, bg: [[start, end, colour]], runs: [[start, end, text, fg, bg, attrs, ul, pinned]], links }
// Colours are `vt.PackedColor`: tag in the top byte (0 default, 1 ANSI, 2 palette, 3 RGB), value below.
import { h } from '../icons.js'
import { createSseConnection } from '../events.js'

export const fill = true
export const keepAlive = true

export const ATTR = Object.freeze({ bold: 1, dim: 2, italic: 4, underline: 8, blink: 16, reverse: 32, hidden: 64, strike: 128, undercurl: 256, overline: 512 })
const FONT_PX = 13, LINE = 1.35, PAD = 8, KEYBAR_BELOW = 780, KEYBAR_H = 52
const RESIZE_MS = 100, BLINK_MS = 530

// ANSI 0-15 per theme, tuned for at least 4.5:1 on each terminal background (0 and 8 are the usual exceptions).
const ANSI = {
  'dark-flesh': ['#2a2427', '#e0566b', '#62d19d', '#e0a86c', '#6f9fd8', '#c98bdc', '#6cc3c9', '#d8cfc4', '#7d7472', '#f07a8c', '#86e3b8', '#f0c48f', '#93baea', '#dcaaeb', '#93dade', '#f7f2eb'],
  'light-flesh': ['#171314', '#a81d35', '#0f6b42', '#855009', '#0b569c', '#7c3f9e', '#0c6970', '#5c5351', '#6e6461', '#b8233c', '#137a4d', '#8a560f', '#1a66b0', '#8d4db2', '#0f747b', '#3a3032'],
  'dark-business': ['#1e252f', '#f87171', '#34d399', '#fbbf24', '#60a5fa', '#c792ea', '#5ccfe6', '#d5dce5', '#788598', '#fca5a5', '#6ee7b7', '#fcd34d', '#93c5fd', '#ddb6f7', '#95e6f5', '#ffffff'],
  'light-business': ['#111827', '#b91c1c', '#166534', '#92400e', '#1d4ed8', '#7e22ce', '#0e6980', '#4b5563', '#6b7280', '#dc2626', '#15803d', '#a1500b', '#2563eb', '#9333ea', '#0e7490', '#1f2937'],
}
const CUBE = [0, 95, 135, 175, 215, 255]

/** Resolves a packed colour to CSS, or `fallback` for the terminal default. */
export function unpackColor(packed, ansi, fallback) {
  const tag = packed >>> 24, v = packed & 0xffffff
  if (tag === 3) return `#${v.toString(16).padStart(6, '0')}`
  if (tag !== 1 && tag !== 2) return fallback
  const i = v & 255
  if (i < 16) return ansi[i]
  const level = i < 232 ? [CUBE[Math.floor((i - 16) / 36)], CUBE[Math.floor((i - 16) / 6) % 6], CUBE[(i - 16) % 6]] : Array(3).fill(8 + (i - 232) * 10)
  return `#${level.map(c => c.toString(16).padStart(2, '0')).join('')}`
}

export function gridSize(width, height, cell, pad = PAD) {
  return {
    rows: Math.max(2, Math.min(500, Math.floor((height - pad * 2) / cell.h))),
    cols: Math.max(8, Math.min(1000, Math.floor((width - pad * 2) / cell.w))),
  }
}

/** Screen state built from wire frames. `take()` returns and clears the rows that need repainting. */
export function createScreen() {
  let dirty = new Set()
  const scr = {
    rows: 0, cols: 0, gen: -1, lines: [], alt: false, title: '', password: false, exit: null,
    cursor: { r: 0, c: 0, shape: 0, blink: false, vis: false }, scroll: { len: 0, off: 0, vp: 0 },
  }
  const mark = i => { if (i >= 0 && i < scr.rows) dirty.add(i) }
  const meta = f => {
    if (f.cursor) { mark(scr.cursor.r); scr.cursor = { ...scr.cursor, ...f.cursor }; mark(scr.cursor.r) }
    if (f.scroll) scr.scroll = { ...scr.scroll, ...f.scroll }
    if (f.title != null) scr.title = f.title
    if (f.alt != null) scr.alt = !!f.alt
    const pw = f.password_prompt ?? f.pwd
    if (typeof pw === 'boolean') scr.password = pw
    if (f.gen != null) scr.gen = f.gen
  }
  return Object.assign(scr, {
    full(f) {
      scr.rows = f.rows
      scr.cols = f.cols
      scr.exit = null
      scr.lines = Array.from({ length: f.rows }, () => ({}))
      ;(f.lines ?? []).forEach((row, i) => { const at = row.i ?? i; if (at < f.rows) scr.lines[at] = row })
      dirty = new Set(scr.lines.keys())
      meta(f)
    },
    /** Returns false when the delta cannot belong to this screen; the caller then asks for a full frame. */
    delta(f) {
      const list = f.dirty_rows ?? []
      if (scr.gen < 0 || (f.prev_gen != null && f.prev_gen !== scr.gen) || list.some(r => !(r.i >= 0 && r.i < scr.rows))) return false
      for (const row of list) { scr.lines[row.i] = row; mark(row.i) }
      meta(f)
      return true
    },
    end(f) { scr.exit = { code: f.exit_code ?? null, signal: f.signal ?? null }; mark(scr.cursor.r) },
    mark,
    touchAll() { dirty = new Set(scr.lines.keys()) },
    take() { const out = [...dirty]; dirty.clear(); return out },
    /** Row text padded to columns, so column indices and string indices agree for selection. */
    text(i) {
      const cells = Array(scr.cols).fill(' ')
      for (const [start, end, text] of scr.lines[i]?.runs ?? []) {
        const glyphs = graphemes(text), w = Math.max(1, Math.round((end - start) / (glyphs.length || 1)))
        glyphs.forEach((g, k) => { cells[start + k * w] = g; for (let x = 1; x < w; x++) cells[start + k * w + x] = '' })
      }
      return cells
    },
  })
}

const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null
const graphemes = text => (segmenter && /[^\x20-\x7e]/.test(text) ? Array.from(segmenter.segment(text), x => x.segment) : [...text])

const KEYS = new Set(['Enter', 'Tab', 'Backspace', 'Escape', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'])

/** Keys the daemon must encode (`vt.Terminal.encode_key`). Plain text returns null and arrives as `input`. */
export function keyRequest(e) {
  if (e.isComposing || e.metaKey) return null
  const named = KEYS.has(e.key) || /^F([1-9]|1[0-2])$/.test(e.key)
  const chord = e.key.length === 1 && (e.ctrlKey || e.altKey) && !e.getModifierState?.('AltGraph')
  if (!named && !chord) return null
  return { key: e.key, mods: { shift: !!e.shiftKey, ctrl: !!e.ctrlKey, alt: !!e.altKey }, action: e.repeat ? 'repeat' : 'press' }
}

export function mount(root, ctx) {
  const screen = createScreen()
  let d = ctx.descriptor, id = '', conn = null, dead = false, visible = true, focused = false
  let size = { w: ctx.width, h: ctx.height }, grid = null, cell = { w: 8, h: 18, base: 13 }, pad = PAD, line = 1, colours = null
  let raf = 0, blinkOn = true, blinkTimer = null, resizeTimer = null, scrollAcc = 0, sticky = false, sel = null

  const canvas = h('canvas', { class: 'fx-canvas', 'aria-hidden': 'true' })
  const g = canvas.getContext('2d', { alpha: false })
  const input = h('textarea', {
    class: 'fx-input', 'aria-label': 'Terminal input', autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off', spellcheck: 'false', rows: '1',
  })
  const note = h('div', { class: 'fx-note', role: 'status' })
  const ctrl = h('button', { type: 'button', class: 'fx-key', 'aria-pressed': 'false', onClick: () => setSticky(!sticky) }, 'Ctrl')
  const keyBtn = (label, name, key, mods = {}) => h('button', { type: 'button', class: 'fx-key', 'aria-label': name, onClick: () => { sendKey({ key, mods, action: 'press' }); setSticky(false) } }, label)
  const bar = h('div', { class: 'fx-bar', role: 'toolbar', 'aria-label': 'Terminal keys' },
    keyBtn('Esc', 'Escape', 'Escape'), keyBtn('Tab', 'Tab', 'Tab'), ctrl,
    keyBtn('↑', 'Arrow up', 'ArrowUp'), keyBtn('↓', 'Arrow down', 'ArrowDown'), keyBtn('Ctrl+C', 'Interrupt', 'c', { ctrl: true }))
  const view = h('div', { class: 'fx-view' }, canvas, input, note)
  root.classList.add('fx')
  root.append(view, bar)
  const readOnly = () => !!d.props?.readOnly

  // --- input: one request at a time, in order; text typed meanwhile is merged ---
  const queue = []
  let sending = false
  const api = (path, body) => ctx.apiFetch(`/api/terminal/${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }).then(res => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res })
  const at = action => `${encodeURIComponent(id)}/${action}`
  async function pump() {
    if (sending) return
    sending = true
    try {
      while (queue.length && !dead) {
        let body = queue.shift()
        while (body.text != null && !body.paste && queue[0]?.text != null && !queue[0].paste) body = { text: body.text + queue.shift().text }
        await api(at('input'), body)
      }
    } catch {
      queue.length = 0 // never replay stale keystrokes into a shell later
      say('Input was not delivered. Check the connection.')
    }
    sending = false
  }
  function send(body) {
    if (!id || readOnly() || screen.exit) return
    queue.push(body)
    blinkOn = true
    pump()
  }
  const sendKey = key => { select(null); send({ key }) }
  function setSticky(on) {
    sticky = on
    ctrl.setAttribute('aria-pressed', String(on))
  }
  function sendText(text) {
    if (!text) return
    select(null)
    if (sticky && [...text].length === 1) { sendKey({ key: text, mods: { ctrl: true }, action: 'press' }); setSticky(false) }
    else send({ text })
  }
  function say(text, action) {
    note.replaceChildren(...(text ? [h('span', null, text)] : []), ...(action ? [action] : []))
    note.classList.toggle('is-on', !!text)
  }

  // --- painting ---
  function theme() {
    const ds = document.documentElement.dataset
    const css = getComputedStyle(root)
    const read = (name, dflt) => css.getPropertyValue(name).trim() || dflt
    colours = {
      ansi: ANSI[`${ds.theme === 'light' ? 'light' : 'dark'}-${ds.style === 'business' ? 'business' : 'flesh'}`],
      fg: read('--fg', '#efe8df'), bg: read('--fe-code', '#0d0b0c'), cursor: read('--fg-bold', '#f7f2eb'), sel: read('--sel-bg', 'rgba(196,44,68,.36)'),
      font: read('--flesh-font-mono', 'monospace'),
    }
  }
  const fontFor = attrs => `${attrs & ATTR.italic ? 'italic ' : ''}${attrs & ATTR.bold ? 600 : 400} ${FONT_PX * ctx.uiScale}px ${colours.font}`
  function measure() {
    pad = Math.round(PAD * ctx.uiScale)
    line = Math.max(1, Math.round(ctx.uiScale))
    g.font = fontFor(0)
    const w = g.measureText('MMMMMMMMMM').width / 10
    cell = { w: w > 0 ? w : 8, h: Math.round(FONT_PX * LINE * ctx.uiScale), base: Math.round(FONT_PX * LINE * 0.74 * ctx.uiScale) }
  }
  function layout() {
    theme()
    measure()
    const barOn = size.w / ctx.uiScale < KEYBAR_BELOW && !readOnly()
    bar.classList.toggle('is-on', barOn)
    const vh = size.h - (barOn ? KEYBAR_H * ctx.uiScale : 0)
    const dpr = globalThis.devicePixelRatio || 1
    canvas.width = Math.max(1, Math.round(size.w * dpr))
    canvas.height = Math.max(1, Math.round(vh * dpr))
    canvas.style.setProperty('width', `${size.w}px`)
    canvas.style.setProperty('height', `${vh}px`)
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.fillStyle = colours.bg
    g.fillRect(0, 0, size.w, vh)
    screen.touchAll()
    schedule()
    const next = gridSize(size.w, vh, cell, pad)
    if (grid && next.rows === grid.rows && next.cols === grid.cols) return
    grid = next
    clearTimeout(resizeTimer)
    resizeTimer = setTimeout(pushSize, RESIZE_MS)
  }
  function pushSize() {
    if (!id || !visible || readOnly() || screen.exit || (screen.rows === grid.rows && screen.cols === grid.cols)) return
    const { rows, cols } = grid
    api(at('resize'), { rows, cols, xpixel: Math.round(cols * cell.w), ypixel: rows * cell.h }).catch(() => {})
  }
  const edge = c => Math.round(pad + c * cell.w)
  function paintRow(i) {
    const y = pad + i * cell.h, row = screen.lines[i] ?? {}
    g.fillStyle = colours.bg
    g.fillRect(0, y, size.w, cell.h)
    for (const [a, b, packed] of row.bg ?? []) { g.fillStyle = unpackColor(packed, colours.ansi, colours.bg); g.fillRect(edge(a), y, edge(b) - edge(a), cell.h) }
    for (const [a, b, text, fgRaw, bgRaw, attrs = 0, ul = 0, pinned] of row.runs ?? []) {
      let fg = unpackColor(fgRaw, colours.ansi, colours.fg), bg = unpackColor(bgRaw, colours.ansi, colours.bg)
      if (attrs & ATTR.reverse) { [fg, bg] = [bg, fg]; g.fillStyle = bg; g.fillRect(edge(a), y, edge(b) - edge(a), cell.h) }
      if (attrs & ATTR.hidden) continue
      g.globalAlpha = attrs & ATTR.dim ? 0.6 : 1
      g.fillStyle = fg
      g.font = fontFor(attrs)
      if (pinned) {
        const list = graphemes(text), step = (b - a) / (list.length || 1)
        list.forEach((ch, k) => g.fillText(ch, pad + (a + k * step) * cell.w, y + cell.base))
      } else g.fillText(text, pad + a * cell.w, y + cell.base)
      const kind = Number(ul) || (attrs & ATTR.undercurl ? 3 : attrs & ATTR.underline ? 1 : 0)
      const x0 = edge(a), w = edge(b) - x0, low = y + cell.h - 2 * line
      if (kind === 3) {
        g.strokeStyle = fg
        g.lineWidth = line
        g.beginPath()
        g.moveTo(x0, low)
        for (let x = x0, up = true; x < x0 + w; x += 2 * line, up = !up) g.lineTo(x + 2 * line, up ? low - 2 * line : low)
        g.stroke()
      } else if (kind >= 4) for (let x = x0, on = (kind === 4 ? 1 : 4) * line; x < x0 + w; x += on * 2) g.fillRect(x, low, on, line)
      else if (kind) { g.fillRect(x0, low, w, line); if (kind === 2) g.fillRect(x0, low - 2 * line, w, line) }
      if (attrs & ATTR.strike) g.fillRect(x0, y + Math.round(cell.h / 2), w, line)
      if (attrs & ATTR.overline) g.fillRect(x0, y, w, line)
      g.globalAlpha = 1
    }
    const span = selectedCols(i)
    if (span) { g.fillStyle = colours.sel; g.fillRect(edge(span[0]), y, edge(span[1]) - edge(span[0]), cell.h) }
    if (screen.cursor.vis && screen.cursor.r === i && !screen.exit && !screen.scroll.off) paintCursor(y)
  }
  function paintCursor(y) {
    const { c, shape, blink } = screen.cursor
    const x = edge(c), w = Math.max(2, edge(c + 1) - x), kind = String(shape).toLowerCase()
    g.fillStyle = g.strokeStyle = colours.cursor
    if (!focused) { g.lineWidth = line; g.strokeRect(x + line / 2, y + line / 2, w - line, cell.h - line); return }
    if (blink && !blinkOn) return
    if (kind === '1' || kind === 'underline') g.fillRect(x, y + cell.h - 2 * line, w, 2 * line)
    else if (kind === '2' || kind === 'bar') g.fillRect(x, y, 2 * line, cell.h)
    else {
      g.fillRect(x, y, w, cell.h)
      const ch = screen.text(screen.cursor.r)[c]
      if (ch?.trim()) { g.fillStyle = colours.bg; g.font = fontFor(0); g.fillText(ch, pad + c * cell.w, y + cell.base) }
    }
  }
  function schedule() {
    if (!raf && visible && !dead) raf = requestAnimationFrame(() => {
      raf = 0
      for (const i of screen.take()) paintRow(i)
      // The IME candidate window anchors to the textarea, so it follows the cursor cell.
      input.style.setProperty('transform', `translate(${edge(screen.cursor.c)}px, ${pad + screen.cursor.r * cell.h}px)`)
    })
  }
  function blink() {
    clearInterval(blinkTimer)
    blinkOn = true
    blinkTimer = focused && visible ? setInterval(() => {
      if (!screen.cursor.blink) return
      blinkOn = !blinkOn
      screen.mark(screen.cursor.r)
      schedule()
    }, BLINK_MS) : null
    screen.mark(screen.cursor.r)
    schedule()
  }

  // --- selection: mouse drag, copied with Ctrl+Shift+C or Cmd+C ---
  const ordered = () => (sel.a[0] < sel.b[0] || (sel.a[0] === sel.b[0] && sel.a[1] <= sel.b[1]) ? [sel.a, sel.b] : [sel.b, sel.a])
  function selectedCols(i) {
    if (!sel) return null
    const [from, to] = ordered()
    if (i < from[0] || i > to[0]) return null
    const span = [i === from[0] ? from[1] : 0, i === to[0] ? to[1] : screen.cols]
    return span[1] > span[0] ? span : null
  }
  function select(next) {
    if (!sel && !next) return
    sel = next
    screen.touchAll()
    schedule()
  }
  function selectionText() {
    const [from, to] = ordered()
    let out = ''
    for (let i = from[0]; i <= to[0]; i++) {
      const span = selectedCols(i)
      const text = span ? screen.text(i).slice(...span).join('') : ''
      out += screen.lines[i]?.wrapped && i < to[0] ? text : text.trimEnd() + (i < to[0] ? '\n' : '')
    }
    return out
  }
  const cellAt = e => {
    const box = canvas.getBoundingClientRect()
    const scale = box.width / size.w || 1
    return [
      Math.max(0, Math.min(screen.rows - 1, Math.floor(((e.clientY - box.top) / scale - pad) / cell.h))),
      Math.max(0, Math.min(screen.cols, Math.round(((e.clientX - box.left) / scale - pad) / cell.w))),
    ]
  }
  let anchor = null
  canvas.addEventListener('pointerdown', e => {
    if (e.button !== 0) return
    if (e.pointerType !== 'mouse') return // touch: drag scrolls, tap focuses (see click)
    e.preventDefault()
    input.focus({ preventScroll: true })
    select(null)
    anchor = cellAt(e)
    canvas.setPointerCapture?.(e.pointerId)
  })
  canvas.addEventListener('pointermove', e => { if (anchor) select({ a: anchor, b: cellAt(e) }) })
  const stopDrag = () => { anchor = null }
  canvas.addEventListener('pointerup', stopDrag)
  canvas.addEventListener('pointercancel', stopDrag)
  canvas.addEventListener('click', () => input.focus({ preventScroll: true }))
  bar.addEventListener('pointerdown', e => e.preventDefault()) // keep the virtual keyboard open

  input.addEventListener('focus', () => { focused = true; blink() })
  input.addEventListener('blur', () => { focused = false; blink() })
  input.addEventListener('keydown', e => {
    const copy = /^c$/i.test(e.key) && sel && (e.metaKey || (e.ctrlKey && e.shiftKey))
    if (copy) { e.preventDefault(); navigator.clipboard?.writeText(selectionText()); return }
    if (/^v$/i.test(e.key) && (e.metaKey || (e.ctrlKey && e.shiftKey))) return // native paste
    const key = keyRequest(e)
    if (!key) return
    e.preventDefault()
    sendKey(key)
  })
  const flush = () => { const text = input.value; input.value = ''; sendText(text) }
  input.addEventListener('input', e => { if (!e.isComposing) flush() })
  input.addEventListener('compositionend', flush)
  input.addEventListener('paste', e => {
    e.preventDefault()
    const text = e.clipboardData?.getData('text/plain')
    if (text) { select(null); send({ text, paste: true }) }
  })

  // --- scrollback ---
  function scroll({ dy, dx, event }) {
    if (!id || Math.abs(dy) < Math.abs(dx)) return false
    if (screen.alt) { if (readOnly()) return false } // full-screen apps have no scrollback: send arrows
    else if (dy < 0 ? screen.scroll.off >= screen.scroll.len : screen.scroll.off <= 0) return false
    scrollAcc += event?.deltaMode === 1 ? dy : dy / cell.h
    const lines = Math.trunc(scrollAcc)
    if (!lines) return true
    scrollAcc -= lines
    if (screen.alt) { for (let i = 0; i < Math.min(5, Math.abs(lines)); i++) send({ key: { key: lines < 0 ? 'ArrowUp' : 'ArrowDown', mods: {}, action: 'press' } }); return true }
    pendingScroll += lines
    pumpScroll()
    return true
  }
  let pendingScroll = 0, scrolling = false
  async function pumpScroll() {
    if (scrolling) return
    scrolling = true
    while (pendingScroll && !dead) {
      const delta = pendingScroll
      pendingScroll = 0
      try { await api(at('scroll'), { delta_rows: delta }) } catch { pendingScroll = 0 }
    }
    scrolling = false
  }

  // --- stream ---
  function onFrame({ event, data }) {
    let f
    try { f = JSON.parse(data) } catch { return }
    if (event === 'full') {
      screen.full(f)
      sel = null
      say('')
      pushSize()
      g.fillStyle = colours.bg
      g.fillRect(0, 0, size.w, size.h)
    } else if (event === 'delta') {
      if (!screen.delta(f)) { conn.reconnect({ backoff: true, reason: 'gap' }); return }
      if (sel && (f.dirty_rows?.length || f.scroll)) { sel = null; screen.touchAll() }
    } else if (event === 'exit') {
      screen.end(f)
      conn.stop()
      say(f.signal ? `Stopped by ${f.signal}.` : `Exited with code ${f.exit_code ?? 0}.`)
      ctx.emit({ type: 'terminal_exit', terminal_id: id, exit_code: f.exit_code ?? null })
    } else return
    input.setAttribute('aria-label', screen.password ? 'Terminal password input' : 'Terminal input')
    input.setAttribute('autocomplete', screen.password ? 'new-password' : 'off')
    input.classList.toggle('is-secret', screen.password)
    schedule()
  }
  function attach(next) {
    conn?.stop()
    id = next
    say('Connecting…')
    conn = createSseConnection({
      apiFetch: ctx.apiFetch,
      url: () => `/api/terminal/${at('stream')}`,
      onFrame,
      onStatus: x => { if (x.state === 'reconnecting') say('Reconnecting…') },
      onHttpError: code => {
        if (code !== 404 && code !== 401 && code !== 403) return 'retry'
        say(code === 404 ? 'This terminal has ended.' : 'No access to this terminal.')
        return 'stop'
      },
    })
    conn.start()
  }
  /** An agent may only propose a command. Nothing runs until the user presses this button. */
  function propose() {
    const command = d.props?.command ? String(d.props.command) : ''
    if (readOnly()) { say('No terminal is attached.'); return }
    const run = h('button', { type: 'button', class: 'fe-cite', onClick: async () => {
      run.disabled = true
      try {
        const res = await api('open', { thread_id: d.thread_id ?? '', cwd: d.props?.cwd ?? '', command, ...(grid ?? { rows: 24, cols: 80 }) })
        const info = await res.json()
        if (dead) return
        attach(info.id)
        ctx.emit({ type: 'terminal_open', terminal_id: info.id })
        input.focus({ preventScroll: true })
      } catch { say('Could not start the terminal.', run); run.disabled = false }
    } }, command ? 'Run' : 'Open terminal')
    say(command || 'No terminal is running.', run)
  }
  function open() { if (d.props?.terminalId) { if (d.props.terminalId !== id) attach(String(d.props.terminalId)) } else if (!id) propose() }

  layout()
  open()
  document.fonts?.ready?.then(() => { if (!dead) { grid = null; layout() } })
  return {
    update(next) { d = next; layout(); open() },
    resize(w, hh) { size = { w, h: hh }; if (visible) layout() },
    setVisible(on) {
      if (visible === on) return
      visible = on
      if (on) layout()
      blink()
    },
    themeChanged: layout,
    focus: () => input.focus({ preventScroll: true }),
    scroll,
    destroy() {
      dead = true
      conn?.stop()
      cancelAnimationFrame(raf)
      clearInterval(blinkTimer)
      clearTimeout(resizeTimer)
    },
  }
}
