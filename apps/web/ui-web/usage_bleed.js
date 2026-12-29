// Usage bars that are ahead of their pace bleed into the fluid behind the page (`setLeaks` in blood_fluid.js). Blood
// decides what bleeds and how strongly (`usage_bleed` in `pkg/ui/usage.blood`) and leaves a slot over that part of the
// bar. Nothing here draws or asks for a redraw.
import { BLEED_SLOT_BASE } from './embeds.js'
import { leakPoint } from './status_marks.js'

const NEAR = 5 // a bar that moves further up or down between two frames has been scrolled
const SETTLE_MS = 700 // and bleeds there only bit by bit, so that scrolling leaves no streak
const UNDER = 1.5 // points below the bar, whose own track hides what is behind it
const LONG = 120 // points; a longer bar bleeds less at each place, or a long one just over the bone would beat a short one far over it
const LOOKS = 8 // places along a bar where something may lie over it

/** How a wound pulses: slow and uneven, never quite still. `i` keeps the bars out of step. */
export const woundPulse = (ms, i = 0) => {
  const t = ms / 1000 + i * 2.7
  return 0.68 + 0.2 * Math.sin(t * 1.31) + 0.12 * Math.sin(t * 0.47 + 1.3 * Math.sin(t * 0.29))
}

/**
 * @param el what the frame's points count from
 */
export function createUsageBleed({ el, still = () => false, win = window }) {
  let bars = [], scale = 1, origin = null // { from, to, y, strength, since } in window points

  return {
    /** The bleeding bars of a new frame. Call before anything else asks the WASM module, as with the marks. */
    follow(frame, uiScale) {
      const now = win.performance.now(), was = bars
      bars = []
      origin = null
      scale = uiScale
      for (const s of still() ? [] : frame.surfaces ?? []) {
        const level = (s.slotId - BLEED_SLOT_BASE) / 100, strength = level * Math.min(1, LONG / s.rect[2])
        if (!s.visible || !(level > 0 && level <= 1)) continue
        // From under the lower edge, if that edge is on show
        const y = s.rect[1] + s.rect[3] + UNDER, [cx, cy, cw, ch] = s.clip, cut = cw > 0 && ch > 0
        let from = s.rect[0], to = from + s.rect[2]
        if (cut) {
          if (y < cy || y > cy + ch) continue
          from = Math.max(from, cx)
          to = Math.min(to, cx + cw)
        }
        if (!(to > from)) continue
        // Under something solid it comes out at the lower edge of that, or not at all
        const seen = Array.from({ length: LOOKS + 1 }, (_, i) => leakPoint(frame, from + (to - from) * i / LOOKS, y, frame.width, frame.height, true)).filter(Boolean)
        if (!seen.length) continue
        const [first, last] = [seen[0], seen.at(-1)], out = Math.max(first[1], last[1])
        bars.push({ from: first[0], to: last[0], y: out, strength, since: was.find(o => Math.abs(o.y - out) < NEAR)?.since ?? now })
      }
    },
    /** What bleeds now, in pixels of the browser window. The fluid asks before each step. */
    leaks() {
      if (!bars.length || still()) return []
      const now = win.performance.now()
      origin ??= el.getBoundingClientRect()
      return bars.map((o, i) => ({
        from: origin.left + o.from * scale, to: origin.left + o.to * scale, y: origin.top + o.y * scale, size: scale, strength: o.strength,
        amount: o.strength * woundPulse(now, i) * Math.min(1, (now - o.since) / SETTLE_MS),
      }))
    },
  }
}
