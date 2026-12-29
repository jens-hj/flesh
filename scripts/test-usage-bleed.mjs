#!/usr/bin/env node
// Checks without a browser that usage bars ahead of their pace bleed into the fluid behind the page, and no others:
//   node scripts/test-usage-bleed.mjs [surface.wasm]
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { MESH, openPage } from './page.mjs'
import { BLEED_SLOT_BASE } from '../apps/web/ui-web/embeds.js'
import { createUsageBleed, woundPulse } from '../apps/web/ui-web/usage_bleed.js'
import { leakShare } from '../apps/web/ui-web/blood_fluid.js'

const here = file => fileURLToPath(new URL(file, import.meta.url))
const wasm = readFileSync(process.argv[2] ?? here('../apps/web/surface.wasm'))
const fixture = JSON.parse(readFileSync(here('fixtures/corners.json'), 'utf8'))
let bad = 0, checked = 0
const say = (ok, text) => { checked++; if (!ok) { bad++; console.log('✖', text) } }
const near = (a, b, by) => Math.abs(a - b) <= by

/** Usage and pace of made-up weekly windows, each of its own harness, so that they stand below each other */
const show = (page, bars, { left = false, business = false } = {}) => page.send('flesh_apply_snapshot', {
  ...fixture, queue: [], schedules: [], user_prompts: [], settings: { ...fixture.settings, usage_show_remaining: left, no_gore: business },
  usage: { ...fixture.usage, windows: bars.map(([used_pct, pace_pct], i) => ({ id: `w${i}`, provider: `made-up-${i}`, label: 'Weekly', used_pct, pace_pct, reset_label: '4d 1h', resets_at_unix: 0, window_minutes: 10080, source: 'live' })) },
})
const open = async (w, h = 860) => {
  const page = await openPage(wasm, w, h)
  page.send('flesh_apply_mesh_snapshot', MESH)
  show(page, [[0, 0]])
  if (w < 780) page.press('Open menu')
  page.press('Usage')
  return page
}
for (const w of [250, 375, 390]) {
  const page = await open(w)
  for (const n of [88, 100]) {
    show(page, [[n, 24]])
    const pct = page.draw().runs.find(r => r.text === n + '%')
    say(pct && pct.x + pct.w <= w - 23 && pct.w >= 66, 'Phone usage needs room for ' + n + '% at ' + w)
  }
  page.close()
}

/** The page's side on a clock of our own */
function rig(at = [0, 0]) {
  const r = { now: 0, still: false }
  r.bleed = createUsageBleed({ el: { getBoundingClientRect: () => ({ left: at[0], top: at[1] }) }, still: () => r.still, win: { performance: { now: () => r.now } } })
  r.of = (frame, scale = 1) => { r.bleed.follow(frame, scale); r.now += 2000; return r.bleed.leaks() }
  return r
}
const words = frame => frame.runs.map(r => r.text).filter(t => /^(above|on) pace$/.test(t))

// ---- which bars, which part of them, and how strongly
const cases = [ // used, pace, ahead
  [51, 42, true], [9, 6, true], [42.6, 42, true], [90, 40, true], [97, 40, true], // over the bone
  [42, 42, false], [8, 39, false], [30, 0, false], // on it, below it, no bone
  [100, 40, true],
]
for (const w of [1300, 400]) {
  const page = await open(w)
  // Measure the full bar first. Drawing another frame invalidates the WASM views read by rig.of.
  show(page, [[100, 0.6]], { left: false })
  const full = page.draw().surfaces.find(s => s.slotId > BLEED_SLOT_BASE).rect, whole = full[2] / 0.994, start = full[0] - whole * 0.006
  for (const [used, pace, ahead] of cases) for (const left of [false, true]) {
    show(page, [[used, pace]], { left })
    const frame = page.draw(), slots = frame.surfaces.filter(s => s.slotId > BLEED_SLOT_BASE && s.slotId <= BLEED_SLOT_BASE + 100), what = `${used} % used, pace ${pace} %, "${left ? '% left' : '% used'}", ${w} wide`
    const bleeds = ahead && !(left && used === 100) // at 0 % left it is dead
    say(slots.length === (bleeds ? 1 : 0), `${what}: ${slots.length} bleeding parts`)
    say(words(frame)[0] === (ahead ? 'above pace' : pace ? 'on pace' : undefined), `${what} says "${words(frame)[0]}"`)
    if (!bleeds || !slots.length) continue
    const [from, to] = left ? [0, 1 - used / 100] : [pace / 100, used / 100], r = slots[0].rect
    say(near(r[0], start + from * whole, 1) && near(r[0] + r[2], start + to * whole, 1), `${what}: bleeds from ${r[0]} to ${r[0] + r[2]}, not ${start + from * whole} to ${start + to * whole}`)
    for (const scale of [1, 1.5]) {
      const [l] = rig([10, 20]).of(frame, scale)
      say(l && near(l.from, 10 + r[0] * scale, 0.1) && near(l.to, 10 + (r[0] + r[2]) * scale, 0.1) && near(l.y, 20 + (r[1] + r[3]) * scale, 3 * scale), `${what}, ${scale * 100} %: comes out at ${JSON.stringify(l)}`)
    }
  }
  const strength = (used, pace, left) => { show(page, [[used, pace]], { left }); return page.draw().surfaces.find(s => s.slotId > BLEED_SLOT_BASE)?.slotId - BLEED_SLOT_BASE }
  say(strength(43, 42) < strength(51, 42) && strength(51, 42) < strength(75, 42), 'further ahead does not bleed more')
  say(strength(99, 42, true) < strength(95, 42, true) && strength(95, 42, true) < strength(80, 42, true), 'it does not weaken as the last runs out')
  const total = (used, pace) => { show(page, [[used, pace]], { left: true }); const [l] = rig().of(page.draw()); return l.strength * (l.to - l.from) }
  say(total(9, 6) < total(51, 42), 'a long bar just over the bone bleeds more than a short one far over it')
  show(page, [[51, 42]], { business: true })
  say(!page.draw().surfaces.some(s => s.slotId > BLEED_SLOT_BASE), 'it bleeds in Business')
  page.close()
}

// ---- eight bars, scrolled
if (!bad) {
  const page = await open(1300, 500), r = rig()
  show(page, Array.from({ length: 8 }, () => [80, 40]))
  const frame = page.draw(), list = frame.surfaces.filter(s => s.slotId > BLEED_SLOT_BASE)
  say(list.length > 3, `${list.length} bars`)
  for (const l of r.of(frame)) say(l.y < 500, `a bar below the window bleeds at ${l.y}`)
  const [cx, cy, cw, ch] = list[0].clip, moved = dy => ({ ...frame, surfaces: [{ ...list[0], rect: [list[0].rect[0], cy + dy, list[0].rect[2], 22], clip: [cx, cy, cw, ch] }] })
  say(cy > 80 && r.of(moved(4)).length === 1 && !r.of(moved(-30)).length, 'a bar under the header bleeds')
  // Scrolling leaves no streak, but the other direction of the bars counts at once
  r.of(moved(100)); r.now += 5000
  let streak = 0
  for (let i = 1; i < 20; i++) { r.bleed.follow(moved(100 + i * 12), 1); r.now += 16; streak = Math.max(streak, r.bleed.leaks()[0].amount) }
  say(streak < 0.1, `scrolling leaves a streak of ${streak}`)
  const flat = moved(100); r.of(flat)
  const other = { ...flat, surfaces: flat.surfaces.map(s => ({ ...s, rect: [s.rect[0] - 200, s.rect[1], 60, 22] })) }
  r.bleed.follow(other, 1)
  say(r.bleed.leaks()[0].amount > 0.3 && near(r.bleed.leaks()[0].to - r.bleed.leaks()[0].from, 60, 0.1), 'the other direction of the bars does not count at once')
  r.still = true
  say(!r.bleed.leaks().length && !r.of(flat).length, 'it bleeds with less motion')
  page.close()
}

// ---- the wound and the budget it shares with the running marks
const beat = Array.from({ length: 600 }, (_, i) => woundPulse(i * 100))
say(Math.min(...beat) > 0.2 && Math.max(...beat) <= 1 && Math.max(...beat) - Math.min(...beat) > 0.3, `the pulse goes from ${Math.min(...beat)} to ${Math.max(...beat)}`)
const all = (marks, points) => leakShare(marks, 100, points)
say(8 * 300 * all(0, 8 * 300) < 4 * 300 * all(0, 300), 'eight bars bleed four times as much as one')
say(all(4, 1000) < all(4, 0) && all(4, 1000) < all(0, 1000), 'marks and bars do not share a budget')
say(leakShare(0, 0, 300) === 0 && leakShare(0, 5, 300) < leakShare(0, 100, 300), 'the amount does not follow the seep setting')

if (bad) { console.log(`✖ ${bad} of ${checked} checks failed`); process.exit(1) }
console.log(`ok: ${checked} checks, bars ahead of their pace bleed and no others do`)
