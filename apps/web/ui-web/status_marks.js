// Running marks in motion, and status marks inside web views. Blood owns the shapes, the inks and every other mark
// (`pkg/ui/status_mark.blood`). It leaves a 14x14 slot where a running mark is visible, and this draws only those few
// pixels, so work in progress never redraws the window. Nothing runs while no running mark is visible.
import { QUAD, QUAD_CLIP_INDEX, STRIDE } from './abi.js'
import { STATUS_MARK_SLOT } from './embeds.js'
import { decodeHalf } from './render.js'

/** The order of `StatusMark` in Blood */
const MARKS = { running: 0, waiting: 1, failed: 2, unread: 3, settled: 4, idle: 5, agents_working: 6, queued: 7, paused: 8 }
const LABELS = { running: 'Running', waiting: 'Waiting for you', failed: 'Failed', unread: 'Unread', settled: 'Settled', idle: 'Idle', agents_working: 'Agents working', queued: 'Queued', paused: 'Queue paused' }
const SIZE = 14
const CYCLE_MS = 6000
const FRAME_MS = 40 // with the wait for the next screen refresh, about 20 drawings a second

// Running marks leak into the fluid behind the page (`setLeaks` in blood_fluid.js). The feet of the quills, as in Blood:
const FEET = [2.95, 6.13, 9.31], FOOT_Y = 11
const LAG = 0.17 // how much later each quill moves than the one before it
const HIDES = 0.8 // a panel that lets less than the rest of this through hides the fluid
const REACH = 26 // how far from a covered mark its blood may come out, in points
const NEAR = 5 // a mark that moves further between two frames is somewhere else
const SETTLE_MS = 700 // and leaks there only bit by bit, so that scrolling leaves no streak

/** What runs out of the quills at `phase`: how much in all, 0 to 1, and from where. Nothing comes out of one that fills. */
export function quillDrain(phase) {
  let amount = 0, x = 0
  for (let i = 0; i < FEET.length; i++) {
    const out = Math.max(0, -Math.sin(2 * Math.PI * (phase - i * LAG)))
    amount += out
    x += out * FEET[i]
  }
  return amount > 0 ? { amount: amount / 2, x: x / amount } : { amount: 0, x: FEET[1] }
}

/** The panels that hide the fluid at a point: `[x, y, w, h]` of each, cut to what shows of it. */
function covers({ quads, count, clips }, x, y) {
  const out = []
  if (!quads || !count) return out
  const d = new DataView(quads.buffer, quads.byteOffset, quads.byteLength), table = clips && new DataView(clips.buffer, clips.byteOffset, clips.byteLength)
  for (let i = 0, p = 0; i < count; i++, p += STRIDE.quad) {
    const l = d.getFloat32(p + QUAD.rect, true), t = d.getFloat32(p + QUAD.rect + 4, true)
    if (l > x || t > y) continue
    const r = l + d.getFloat32(p + QUAD.rect + 8, true), b = t + d.getFloat32(p + QUAD.rect + 12, true)
    if (r < x || b < y || d.getUint32(p + QUAD.kind, true) !== 0 || !(decodeHalf(d.getUint16(p + QUAD.fill + 6, true)) > HIDES)) continue
    const flags = d.getUint32(p + QUAD.flags, true), indexed = flags & QUAD_CLIP_INDEX, from = indexed ? (flags >>> 16) * STRIDE.clip : p + QUAD.clip
    if (indexed && !(from + STRIDE.clip <= table?.byteLength)) continue
    const [cx, cy, cw, ch] = [0, 4, 8, 12].map(o => (indexed ? table : d).getFloat32(from + o, true))
    const box = cw > 0 && ch > 0 ? [Math.max(l, cx), Math.max(t, cy), Math.min(r, cx + cw), Math.min(b, cy + ch)] : [l, t, r, b]
    if (box[0] <= x && box[1] <= y && box[2] >= x && box[3] >= y) out.push(box)
  }
  return out
}

/** Where the blood of a mark at `x, y` can be seen: there, at the nearest edge of what covers it (or only its lower edge), or nowhere (null). */
export function leakPoint(frame, x, y, width = Infinity, height = Infinity, below = false) {
  let at = covers(frame, x, y)
  if (!at.length) return [x, y]
  const around = at.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]), out = 3
  return [[x, around[3] + out], [around[0] - out, y], [x, around[1] - out], [around[2] + out, y]]
    .map(p => [Math.hypot(p[0] - x, p[1] - y), p])
    .slice(0, below ? 1 : 4)
    .filter(([far, p]) => far <= REACH && p[0] > 0 && p[1] > 0 && p[0] < width && p[1] < height && !covers(frame, ...p).length)
    .sort((a, b) => a[0] - b[0])[0]?.[1] ?? null
}

/**
 * @param under layer above the page's canvases but below its overlay canvas
 * @param over  layer above the overlay canvas
 * @param read  (mark, phase) => numbers from `flesh_status_mark`: the ink, then eight for each stroke; null if there are none
 */
export function createStatusMarks({ under, over, read, still = () => false, win = window }) {
  const doc = under.ownerDocument
  const slots = [] // { el, ctx, x, y, clip }: canvases for the slots of the last frame, reused in order
  const views = new Set() // marks inside web views
  let used = 0, timer = 0, raf = 0, look = '', viewScale = 1, destroyed = false
  let leaks = [], origin = null // { x, y, since }: where the marks of the last frame leak, in window points

  const paint = (item, data) => {
    const { el, ctx, k, x = 0, y = 0, clip } = item
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, el.width, el.height)
    if (!data) return
    ctx.setTransform(k, 0, 0, k, x, y)
    ctx.save()
    if (clip) { ctx.beginPath(); ctx.rect(...clip); ctx.clip() }
    ctx.strokeStyle = `#${data[0].toString(16).padStart(6, '0')}`
    for (let i = 1; i + 7 < data.length; i += 8) {
      ctx.lineCap = data[i + 7] ? 'butt' : 'round'
      ctx.lineWidth = data[i + 6]
      ctx.beginPath()
      ctx.moveTo(data[i], data[i + 1])
      ctx.quadraticCurveTo(data[i + 2], data[i + 3], data[i + 4], data[i + 5])
      ctx.stroke()
    }
    ctx.restore()
  }
  const phase = () => (still() ? -1 : win.performance.now() % CYCLE_MS / CYCLE_MS)
  const isLive = v => v.state === 'running' && v.el.isConnected && v.el.offsetParent !== null
  const step = () => {
    raf = 0
    if (destroyed || doc.hidden) return
    const moving = [...views].filter(isLive)
    if (!used && !moving.length) return
    const data = read(MARKS.running, phase())
    for (let i = 0; i < used; i++) paint(slots[i], data)
    for (const v of moving) paint(v, data)
    if (!still()) timer = win.setTimeout(() => { timer = 0; raf = win.requestAnimationFrame(step) }, FRAME_MS)
  }
  const wake = () => { if (!timer && !raf && !destroyed && !doc.hidden) raf = win.requestAnimationFrame(step) }

  doc.addEventListener('visibilitychange', wake)

  const slot = i => {
    if (!slots[i]) {
      const el = doc.createElement('canvas')
      el.style.cssText = 'position:absolute;top:0;left:0;pointer-events:none'
      slots[i] = { el, ctx: el.getContext('2d') }
    }
    return slots[i]
  }
  const size = (el, px) => { if (el.width !== px) el.width = el.height = px }

  return {
    /** Where the marks of a new frame leak. Call before anything else asks the WASM module: its memory may grow then, which takes the panels in `frame` away. */
    follow(frame) {
      const now = win.performance.now(), was = leaks
      leaks = []
      origin = null
      for (const s of still() ? [] : frame.surfaces ?? []) {
        if (s.slotId !== STATUS_MARK_SLOT || !s.visible) continue
        const [fx, fy] = [s.rect[0] + FEET[1], s.rect[1] + FOOT_Y], c = s.clip
        if (c[2] > 0 && c[3] > 0 && (fx < c[0] || fy < c[1] || fx > c[0] + c[2] || fy > c[1] + c[3])) continue
        const at = leakPoint(frame, fx, fy, frame.width, frame.height)
        if (at) leaks.push({ x: at[0] - FEET[1], y: at[1], since: was.find(o => Math.hypot(o.x + FEET[1] - at[0], o.y - at[1]) < NEAR)?.since ?? now })
      }
    },
    /** Call in the paint task. */
    sync(frame, scale) {
      const dpr = win.devicePixelRatio || 1, k = scale * dpr, before = used
      let data
      used = 0
      for (const s of frame.surfaces ?? []) {
        if (s.slotId !== STATUS_MARK_SLOT || !s.visible) continue
        const item = slot(used++), layer = s.overlay ? over : under
        // On whole pixels, with 1 pt of room around it; the rest of the position goes into the drawing
        const [left, top] = [s.rect[0], s.rect[1]].map(v => Math.floor((v - 1) * k)), px = Math.ceil((SIZE + 2) * k) + 1
        size(item.el, px)
        if (item.el.parentNode !== layer) layer.appendChild(item.el)
        const key = [left, top, px, ...s.rect, ...s.clip].join()
        if (item.at === key && item.el.style.display === 'block') continue // the clock draws it
        item.at = key
        item.el.style.width = item.el.style.height = `${px / dpr}px`
        item.el.style.transform = `translate(${left / dpr}px, ${top / dpr}px)`
        item.el.style.display = 'block'
        Object.assign(item, { k, x: s.rect[0] * k - left, y: s.rect[1] * k - top })
        item.clip = s.clip[2] > 0 && s.clip[3] > 0 ? [s.clip[0] - s.rect[0], s.clip[1] - s.rect[1], s.clip[2], s.clip[3]] : null
        paint(item, data ??= read(MARKS.running, phase()))
      }
      for (let i = used; i < before; i++) { slots[i].el.style.display = 'none'; slots[i].at = '' }
      viewScale = scale
      // The theme shows in the ink and the shape
      if (views.size) {
        const next = `${read(MARKS.settled, -1)}|${k}`
        if (next !== look) { look = next; for (const v of views) v.draw() }
      }
      if (used) wake()
    },
    /** What runs out of the visible running marks now, in pixels of the browser window. The fluid asks before each step. */
    leaks() {
      if (!leaks.length || destroyed || still()) return []
      const now = win.performance.now(), { amount, x } = quillDrain(phase())
      if (!amount) return []
      origin ??= under.getBoundingClientRect()
      return leaks.map(o => ({
        x: origin.left + (o.x + x) * viewScale, y: origin.top + o.y * viewScale, size: viewScale,
        amount: amount * Math.min(1, (now - o.since) / SETTLE_MS),
      }))
    },
    /** A mark for a web view: put `el` in the page and call `set` with a status. */
    mark() {
      const el = doc.createElement('canvas')
      el.style.cssText = 'flex:none'
      el.setAttribute('role', 'img')
      const v = {
        el, ctx: el.getContext('2d'), state: '',
        draw() {
          if (!el.isConnected && v.seen) { views.delete(v); return }
          v.seen ||= el.isConnected
          const dpr = win.devicePixelRatio || 1, px = Math.round(SIZE * viewScale * dpr)
          v.k = px / SIZE
          size(el, px)
          el.style.width = el.style.height = `${px / dpr}px`
          paint(v, read(MARKS[v.state] ?? MARKS.idle, v.state === 'running' ? phase() : -1))
        },
        set(state) {
          const next = state in MARKS ? state : 'idle'
          views.add(v)
          if (next !== v.state) { v.state = next; el.setAttribute('aria-label', LABELS[next]) }
          v.draw()
          if (next === 'running') wake()
        },
      }
      return v
    },
    destroy() {
      destroyed = true
      doc.removeEventListener('visibilitychange', wake)
      win.clearTimeout(timer)
      win.cancelAnimationFrame(raf)
      for (const s of slots) s.el.remove()
      views.clear()
    },
  }
}
