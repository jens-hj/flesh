// How long a step has been going: "42 s", then "3 min". Blood leaves a run with the start in it (`draw_step_time` in
// pkg/ui/activity.blood), and this writes the time there in a small canvas of its own, once a second for the first
// minute and then once a minute, so the window is never drawn again for it.
import { FACE_STEP_TIME, paintRun } from './render.js'

const BODY = 20, WIDTH = 60, PAD = 3

/**
 * The clock of the machine that runs the agents, as its event stream gives it: starts are on that clock, and this
 * computer's can be minutes off. Between two readings it goes on by itself. Null until the first one, and then no time shows.
 */
export function createDaemonClock(ticks = () => performance.now()) {
  let zero = null // the daemon's time when `ticks` was 0
  const listeners = new Set()
  return {
    /** `ts` in ms. Readings arrive late, never early, so a later one only counts if it is ahead. `fresh` starts over. */
    set(ts, fresh = false) {
      if (!Number.isFinite(ts) || !(ts > 0)) return
      const next = ts - ticks(), was = zero
      if (!fresh && was !== null && next <= was) return
      zero = next
      if (was === null || Math.abs(next - was) > 1500) for (const f of listeners) f()
    },
    reset() { zero = null; for (const f of listeners) f() },
    now: () => (zero === null ? null : zero + ticks()),
    onChange(f) { listeners.add(f); return () => listeners.delete(f) },
  }
}
export const daemonClock = createDaemonClock()

/** The text for `s` seconds, "" for the first ten. */
export function stepTime(s) {
  if (!(s >= 10)) return ''
  if (s < 60) return `${s} s`
  const min = Math.floor(s / 60)
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`
}

/** Milliseconds until the text for a step that began at `since` (seconds) changes. */
export function nextChange(since, now) {
  const ms = now - since * 1000
  if (ms < 10000) return 10000 - ms
  const unit = ms < 60000 ? 1000 : 60000
  return unit - ms % unit
}

export function createStepTime(under, over, win = window, clock = daemonClock) {
  const doc = under.ownerDocument
  let tiles = [], timer = 0

  function tick() {
    win.clearTimeout(timer)
    timer = 0
    if (!tiles.length || doc.hidden) return
    const now = clock.now()
    let wait = Infinity
    for (const t of tiles) {
      const text = now === null ? '' : stepTime(Math.floor(now / 1000) - t.since)
      if (text !== t.text) {
        t.text = text
        t.ctx.resetTransform()
        t.ctx.clearRect(0, 0, t.el.width, t.el.height)
        t.ctx.setTransform(t.scale, 0, 0, t.scale, -t.left, -t.top)
        if (text) paintRun(t.ctx, { ...t.run, text }, t.scale)
      }
      if (now !== null) wait = Math.min(wait, nextChange(t.since, now))
    }
    if (wait < Infinity) timer = win.setTimeout(tick, wait + 5)
  }
  doc.addEventListener('visibilitychange', tick)
  const forget = clock.onChange(tick)

  return {
    /** Call in the paint task. */
    sync(runs, scale, uiScale) {
      let n = 0
      for (const r of runs) {
        if (r.face !== FACE_STEP_TIME) continue
        const since = parseInt(r.text, 36)
        if (!since) continue
        // The digits of the start only hold the place: its right edge is that of the time
        const right = r.x + r.w, x = right - WIDTH
        const left = Math.floor((x - PAD) * scale), top = Math.floor((r.y - PAD) * scale)
        const w = Math.ceil((right + PAD) * scale) - left, h = Math.ceil((r.y + r.h + PAD) * scale) - top
        if (!tiles[n]) {
          const el = doc.createElement('canvas')
          el.className = 'step-time'
          el.style.cssText = 'position:absolute;top:0;left:0;pointer-events:none'
          tiles.push({ el, ctx: el.getContext('2d') })
        }
        const t = tiles[n++], { el } = t, layer = r.overlay ? over : under, dpr = scale / uiScale
        if (el.parentNode !== layer) layer.appendChild(el)
        const key = [left, top, w, h, scale, since, r.size, r.ink, r.y, right, ...(r.bounds ?? [])].join()
        if (t.key === key) continue
        if (el.width !== w) el.width = w
        if (el.height !== h) el.height = h
        el.style.width = `${w / dpr}px`
        el.style.height = `${h / dpr}px`
        el.style.transform = `translate(${left / dpr}px, ${top / dpr}px)`
        Object.assign(t, { key, since, scale, left, top, text: null, run: { ...r, face: BODY, align: 2, x, w: WIDTH } })
      }
      for (const t of tiles.splice(n)) t.el.remove()
      tick()
    },
    destroy() {
      win.clearTimeout(timer)
      forget()
      doc.removeEventListener('visibilitychange', tick)
      for (const t of tiles.splice(0)) t.el.remove()
    },
  }
}
