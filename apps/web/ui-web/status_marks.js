// Running marks in motion, and status marks inside web views. Blood owns the shapes, the inks and every other mark
// (`pkg/ui/status_mark.blood`). It leaves a 14x14 slot where a running mark is visible, and this draws only those few
// pixels, so work in progress never redraws the window. Nothing runs while no running mark is visible.
import { STATUS_MARK_SLOT } from './embeds.js'

/** The order of `StatusMark` in Blood */
const MARKS = { running: 0, waiting: 1, failed: 2, unread: 3, settled: 4, idle: 5, agents_working: 6, queued: 7, paused: 8 }
const LABELS = { running: 'Running', waiting: 'Waiting for you', failed: 'Failed', unread: 'Unread', settled: 'Settled', idle: 'Idle', agents_working: 'Agents working', queued: 'Queued', paused: 'Queue paused' }
const SIZE = 14
const CYCLE_MS = 6000
const FRAME_MS = 40 // with the wait for the next screen refresh, about 20 drawings a second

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
        const at = [left, top, px, ...s.rect, ...s.clip].join()
        if (item.at === at && item.el.style.display === 'block') continue // the clock draws it
        item.at = at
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
