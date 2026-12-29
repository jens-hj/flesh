#!/usr/bin/env node
// Checks without a browser that every running mark leaks into the fluid behind the page, and nothing else does:
//   node scripts/test-mark-leak.mjs [surface.wasm]
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { MESH, openPage } from './page.mjs'
import { machines, openFleet, switchTab } from './fleet-fixture.mjs'
import { STATUS_MARK_SLOT } from '../apps/web/ui-web/embeds.js'
import { createStatusMarks, leakPoint, quillDrain } from '../apps/web/ui-web/status_marks.js'
import { createBloodFluid, leakShare } from '../apps/web/ui-web/blood_fluid.js'
import { QUAD, STRIDE } from '../apps/web/ui-web/abi.js'

const here = file => fileURLToPath(new URL(file, import.meta.url))
const wasm = readFileSync(process.argv[2] ?? here('../apps/web/surface.wasm'))
let bad = 0, checked = 0
const say = (ok, text) => { checked++; if (!ok) { bad++; console.log('✖', text) } }
const near = (a, b, by) => Math.abs(a - b) <= by

/** The marks of the page on a clock of our own. `at` is where the page stands in the browser window. */
function rig({ still = false, at = [0, 0] } = {}) {
  const ink = new Proxy({}, { get: () => () => {}, set: () => true })
  const doc = { hidden: false, addEventListener() {}, removeEventListener() {}, createElement: () => ({ style: {}, getContext: () => ink, remove() {} }) }
  const layer = { ownerDocument: doc, appendChild() {}, getBoundingClientRect: () => ({ left: at[0], top: at[1] }) }
  const r = { now: 4000, still }
  /** One frame, as the page takes it: the WASM memory grows as soon as the marks are drawn */
  r.show = (frame, scale) => { r.marks.follow(frame); if (frame.own) structuredClone(frame.quads.buffer, { transfer: [frame.quads.buffer] }); r.marks.sync(frame, scale) }
  r.marks = createStatusMarks({ under: layer, over: layer, read: () => [0], still: () => r.still, win: { devicePixelRatio: 1, performance: { now: () => r.now }, requestAnimationFrame() {}, cancelAnimationFrame() {}, setTimeout() {}, clearTimeout() {} } })
  /** The strongest leak of each mark in one full pulse */
  r.pulse = () => {
    let best = []
    for (let i = 0; i < 60; i++) { r.now += 100; const got = r.marks.leaks(); if ((got[0]?.amount ?? 0) > (best[0]?.amount ?? 0)) best = got }
    return best
  }
  return r
}

// ---- every place that draws a running mark
const fixture = JSON.parse(readFileSync(here('fixtures/corners.json'), 'utf8'))
const LIVE = [
  { createSurface: { surfaceId: 'workspace', title: 'Live', root: 'root' } },
  { updateComponents: { surfaceId: 'workspace', components: [{ id: 'root', component: 'Column', children: ['who'] }, { id: 'who', component: 'Live', props: { source: 'agents' } }] } },
  { beginRendering: { surfaceId: 'workspace', root: 'root' } },
].map(line => JSON.stringify(line)).join('\n')
const agent = (id, status, more) => ({ id, handle: id, title: id, project_id: 'alpha', project_path: '/home/me/alpha', parent_id: '', workspace_thread_id: 'main/alpha', status, task: 'x', harness: 'claude', model: 'claude-opus-5-6', logs: ['> x'], message_queue: [], live_activities: [], live_stream_text: '', result_summary: '', ...more })
const state = (page, more = {}, running = false) => {
  page.motion(true)
  page.send('flesh_apply_mesh_snapshot', MESH)
  page.send('flesh_apply_snapshot', { ...fixture, queue: [], schedules: [], user_prompts: [], is_running: running, is_thinking: running, ...more })
  page.send('flesh_apply_threads', { threads: [{ id: 'main/alpha', project_id: 'alpha', title: 'Main', status: running ? 'running' : 'idle', created_at: 1, last_activity_at: 1 }] })
}
const four = ['a', 'b', 'c', 'd'].map(id => agent(id, 'running'))
const own = { id: 'tpl-1', name: 'Mine', note: '', created_unix: 0, a2ui_jsonl: LIVE }
const work = { generated_ms: 1800000000000, machines: [{ machine_id: 'node-0', hostname: 'desk', state: 'online', is_local: true, host: {}, locks: [], workloads: ['running', 'waiting', 'idle'].map((status, i) => ({ id: `w${i}`, title: `Job ${i}`, status, harness_id: 'claude', model_id: 'm', project_id: 'alpha', project_name: 'alpha' })) }] }
const chat = page => { page.send('flesh_resume', { project_id: 'alpha', raw_chat: true }) }
/** Place, width, how to get there, how many marks it adds at least, and the part of the window they are in: x and y from, to */
const places = [
  ['the row of the project and its thread', 1300, p => state(p, {}, true), 1, [0, 260, 100, 200]],
  ['the agents below a thread', 1300, p => { state(p, { subagents: four }); p.press('Expand subagents') }, 4, [0, 260, 150, 320]],
  ['the bar over the raw chat', 1300, p => { state(p, {}, true); chat(p) }, 1, [260, 1300, 0, 50]],
  ['the bar above the composer', 1300, p => state(p, {}, true), 1, [260, 1300, 600, 860]],
  ['the page of an agent: its head and what it does', 1300, p => { state(p, { subagents: four }); p.press('Expand subagents'); p.press(/^@a, Running(, .+)?$/) }, 2, [260, 1300, 0, 860]],
  ['a live card', 1300, p => state(p, { subagents: four, a2ui_jsonl: LIVE }), 4, [260, 1300, 0, 600]],
  ['the template editor', 1300, p => { state(p, { templates: [own], subagents: [agent('t', 'running', { title: 'Template editor', no_report: true })] }); p.tap(230, 830); p.press('Templates'); p.press('Try the template Mine') }, 1, [260, 1300, 0, 860]],
  ['the machines as cards', 800, p => { openFleet(p, fixture, machines(1)); p.motion(true); p.send('flesh_apply_fleet', work); switchTab(p, 'Live') }, 1, [0, 800, 0, 860]],
  ['the top bar of a phone', 400, p => state(p, {}, true), 1, [200, 400, 0, 50]],
  ['the menu of a phone', 400, p => { state(p, { subagents: four }, true); p.press('Open menu'); p.press('Expand subagents') }, 5, [0, 330, 60, 400]],
]
for (const [what, w, open, least, [x0, x1, y0, y1]] of places) for (const scale of [1, 1.5]) {
  const page = await openPage(wasm, w, 860)
  try {
    open(page)
    const frame = page.draw(), slots = frame.surfaces.filter(s => s.slotId === STATUS_MARK_SLOT && s.visible)
    const here = slots.filter(s => s.rect[0] >= x0 && s.rect[0] < x1 && s.rect[1] >= y0 && s.rect[1] < y1)
    const { show, pulse } = rig({ at: [0, 40] })
    show(frame, scale)
    const leaks = pulse().map(l => [l.x / scale, (l.y - 40) / scale])
    say(here.length >= least, `${what}: ${here.length} running marks, not ${least}`)
    // At the feet of its quills, or beside the solid panel it stands on
    for (const s of here) say(leaks.some(([x, y]) => near(x, s.rect[0] + 7, 34) && near(y, s.rect[1] + 11, 34)), `${what}, ${scale * 100} %: the mark at ${s.rect.slice(0, 2)} does not leak: ${JSON.stringify(leaks)}`)
    say(leaks.length <= slots.length, `${what}: ${leaks.length} leaks from ${slots.length} marks`)
    if (process.argv.includes('--list')) console.log(`${what}, ${scale * 100} %: ${here.length} marks, ${here.filter(s => leaks.some(([x, y]) => near(x, s.rect[0] + 6, 4) && near(y, s.rect[1] + 11, 1))).length} leak at their own feet`)
    // A page that stands still
    page.motion(false)
    const quiet = rig()
    quiet.show(page.draw(), scale)
    say(!quiet.pulse().length, `${what}: leaks without motion`)
  } catch (e) { say(false, `${what}: ${e.stack}`) } finally { page.close() }
}
// The slot is the only way to a mark that moves, and Blood asks for it in one place
const blood = readFileSync(here('../pkg/ui/status_mark.blood'), 'utf8')
say(blood.match(/v\.surface\([^)]*STATUS_MARK_SLOT/g)?.length === 1 && /if moves && m == \.Running/.test(blood), 'running marks are no longer drawn by flesh_status_mark alone')

say(/statusMarks\?\.follow\(frame\)\s+usageBleed\?\.follow\(frame, uiScale\)\s+paint\(frame\)/.test(readFileSync(here('../apps/web/ui-web/host.js'), 'utf8')), 'host.js looks for the leaks after other calls into WASM: the panels of the frame may be gone')

// ---- a use nobody has thought of yet: any slot in any frame
const slot = (x, y, more) => ({ slotId: STATUS_MARK_SLOT, visible: true, overlay: false, rect: [x, y, 14, 14], clip: [0, 0, 0, 0], ...more })
/** A frame with these marks over filled boxes `[x, y, w, h, alpha]` */
const frame = (surfaces, panels = []) => {
  const quads = new Uint8Array(STRIDE.quad * panels.length), d = new DataView(quads.buffer)
  const half = v => { if (!v) return 0; const e = Math.floor(Math.log2(v)); return ((e + 15) << 10) | Math.round((v / 2 ** e - 1) * 1024) }
  panels.forEach(([x, y, w, h, alpha], i) => {
    const p = i * STRIDE.quad;
    [x, y, w, h].forEach((v, k) => d.setFloat32(p + QUAD.rect + k * 4, v, true))
    d.setUint16(p + QUAD.fill + 6, half(alpha), true)
  })
  return { own: true, surfaces, quads, count: panels.length, clips: new Uint8Array(0) }
}
const from = (surfaces, panels, options) => { const r = rig(options); r.show(frame(surfaces, panels), options?.scale ?? 1); return r.pulse() }
say(from([slot(500, 300)]).length === 1, 'a mark in a new place does not leak')
say(from([slot(500, 300, { overlay: true })]).length === 1, 'a mark on a raised panel does not leak')
const big = from([slot(500, 300)], [], { scale: 1.5, at: [10, 20] })[0]
say(near(big.x, 10 + 506 * 1.5, 6) && near(big.y, 20 + 311 * 1.5, 0.1) && big.size === 1.5, `at 150 % it leaks at ${big.x}, ${big.y}`)
say(!from([slot(500, 300, { visible: false })]).length, 'a hidden mark leaks')
say(!from([slot(500, 300, { clip: [0, 0, 800, 305] })]).length, 'a mark whose feet are scrolled out of its list leaks')
say(from([slot(500, 300, { clip: [0, 0, 800, 312] })]).length === 1, 'a mark at the edge of its list does not leak')
say(!from([{ ...slot(500, 300), slotId: STATUS_MARK_SLOT + 1 }]).length, 'something else leaks')
// Panels: see-through ones do not matter, solid ones let it out at the nearest edge or not at all
say(from([slot(500, 300)], [[400, 200, 400, 300, 0.54]])[0].y === 311, 'a card moves the leak')
const edge = from([slot(500, 300)], [[490, 290, 700, 34, 0.96]])[0]
say(edge.y > 324 && edge.y < 330, `a solid bar lets it out at ${edge.y}, not just below 324`)
say(!from([slot(500, 300)], [[300, 100, 500, 500, 0.96]]).length, 'a leak in the middle of a solid panel')
say(!from([slot(500, 300)], [[300, 100, 500, 500, 1]]).length, 'a leak under a closed panel')
say(leakPoint(frame([], [[0, 0, 400, 20, 1]]), 3, 10)?.[1] === 23 && !leakPoint(frame([], [[0, 0, 400, 20, 1]]), 3, 10, 1300, 22), 'a leak outside the window')

// ---- the pulse: blood leaves while a quill drains, as much as Blood takes away from it
{
  const page = await openPage(wasm, 1300, 860), ptr = page.exports.blood_alloc(512, 16) >>> 0
  const tops = phase => { const n = page.exports.flesh_status_mark(page.handle, 0, phase, ptr, 128); const d = new Float32Array(page.exports.memory.buffer, ptr, n); return [0, 1, 2].map(i => ({ foot: d[1 + 24 * i], h: (d[1 + 24 * i + 1] - d[1 + 24 * i + 8 + 5]) / (d[1 + 24 * i + 1] - d[1 + 24 * i + 5]) })) }
  let worst = 0, most = 0, least = 1
  for (let p = 0.005; p < 1; p += 0.01) {
    const a = tops(p - 0.002), b = tops(p + 0.002), lost = a.map((q, i) => Math.max(0, q.h - b[i].h) / 0.004 / (0.69 * Math.PI)), sum = lost[0] + lost[1] + lost[2]
    const { amount, x } = quillDrain(p)
    worst = Math.max(worst, Math.abs(amount - sum / 2))
    if (sum > 0.1) worst = Math.max(worst, Math.abs(x - lost.reduce((s, v, i) => s + v * a[i].foot, 0) / sum) / 10)
    most = Math.max(most, amount); least = Math.min(least, amount)
  }
  say(worst < 0.03, `the leak and the quills are ${worst.toFixed(3)} apart`)
  say(least === 0 && most > 0.9 && most <= 1, `the pulse goes from ${least} to ${most}`)
  page.close()
}

// ---- moving
{
  const r = rig(), high = 1.9 * 6000 // while much runs out
  const strength = (y, t) => { r.now = high + t; r.show(frame([slot(20, y)]), 1); return r.marks.leaks()[0]?.amount ?? 0 }
  strength(300, -3000)
  const rest = strength(300, 0)
  say(rest > 0.5, `at rest ${rest}`)
  let streak = 0
  for (let i = 1; i < 30; i++) streak = Math.max(streak, strength(300 + i * 12, i * 16))
  say(streak < 0.05, `scrolling leaves a streak of ${streak}`)
  say(strength(300 + 29 * 12, 1300) > 0.3, 'it does not leak again after scrolling')
  r.show(frame([]), 1)
  say(!r.marks.leaks().length, 'it goes on after the agent has stopped')
}

// ---- the fluid: one shared budget, and nothing where there is no fluid
say(leakShare(1, 5) > leakShare(4, 5) && leakShare(4, 5) > leakShare(12, 5), 'more marks do not leak less each')
for (const n of [1, 4, 12, 24]) say(n * leakShare(n, 5) < 4 * leakShare(1, 5), `${n} marks leak ${(n * leakShare(n, 5) / leakShare(1, 5)).toFixed(1)} times as much as one`)
say(leakShare(4, 0) === 0 && leakShare(4, 2) < leakShare(4, 5) && leakShare(4, 5) < leakShare(4, 100), 'the amount does not follow the seep setting')
{
  // A stand-in for WebGL that counts what is drawn
  let draws = 0, next = null, now = 0
  const answers = { getProgramParameter: (_, k) => (k === 'ACTIVE_UNIFORMS' ? 0 : true), checkFramebufferStatus: () => 'FRAMEBUFFER_COMPLETE', drawArrays: () => { draws++ } }
  const gl = new Proxy({}, { get: (_, k) => answers[k] ?? (/^[A-Z_0-9]+$/.test(k) ? k : () => ({})) })
  const listeners = {}, dataset = {}
  const old = ['window', 'document', 'requestAnimationFrame', 'cancelAnimationFrame'].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)])
  const put = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true })
  put('window', { innerWidth: 1300, innerHeight: 860, addEventListener() {}, removeEventListener() {} })
  put('document', { hidden: false, documentElement: { dataset }, addEventListener: (k, f) => { listeners[k] = f }, removeEventListener() {} })
  put('requestAnimationFrame', f => { next = f; return 1 }); put('cancelAnimationFrame', () => { next = null })
  const fluid = createBloodFluid({ style: {}, width: 0, height: 0, getContext: () => gl, addEventListener() {}, removeEventListener() {} })
  let asked = 0, count = 0
  fluid.setLeaks(() => { asked++; return Array.from({ length: count }, (_, i) => ({ x: 40, y: 100 + i * 28, size: 1, amount: 1 })) })
  /** Drawing passes for each step, and how often the marks were asked */
  const steps = (n = 10) => { draws = asked = 0; for (let i = 0; i < n; i++) { const f = next; next = null; f?.(now += 34) } return [draws / n, asked / n] }
  fluid.setConfig({ seepPct: 5 }); steps(3)
  const [none] = steps(); count = 1; const [one] = steps(); count = 4; const [few] = steps(); count = 40; const [many] = steps()
  say(one === none + 2 && few === one && many === one, `drawing passes for 0, 1, 4 and 40 marks: ${none}, ${one}, ${few}, ${many}`)
  let bars = 1
  const marks = () => { asked++; return Array.from({ length: count }, (_, i) => ({ x: 40, y: 100 + i * 28, size: 1, amount: 1 })) }
  fluid.setLeaks(marks, () => Array.from({ length: bars }, (_, i) => ({ from: 400, to: 700, y: 100 + i * 80, size: 1, strength: 1, amount: 1 })))
  const [bar] = steps(); bars = 30; const [full] = steps()
  say(bar === none + 4 && full === bar, `drawing passes with 1 and 30 usage bars: ${bar}, ${full}`)
  fluid.setConfig({ seepPct: 0 })
  say(steps()[1] === 0, 'at 0 % seep the marks still leak')
  fluid.setConfig({ seepPct: 5 })
  document.hidden = true
  say(steps().join() === '0,0', 'it goes on in a hidden tab')
  document.hidden = false; listeners.visibilitychange()
  say(steps()[1] === 1, 'it does not go on when the tab is shown again')
  fluid.setTheme({ noGore: true })
  say(steps().join() === '0,0', 'it goes on in Business mode')
  fluid.destroy()
  for (const [k, was] of old) if (was) Object.defineProperty(globalThis, k, was); else delete globalThis[k]
}

console.log(bad ? `${bad} of ${checked} checks failed` : `ok: ${checked} checks, every running mark leaks and nothing else does`)
process.exit(bad ? 1 : 0)
