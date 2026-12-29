#!/usr/bin/env node
// Draws FLESH without a browser and checks that nested rounded boxes share one centre at every corner:
// outer radius = inner radius + the distance between their edges. Run it on a built page:
//   node scripts/test-corners.mjs [surface.wasm] [--list]
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { EV, QUAD, STRIDE } from '../apps/web/ui-web/abi.js'
import { THUMB_RADIUS } from '../apps/web/ui-web/attachments.js'
import { STATUS_MARK_SLOT } from '../apps/web/ui-web/embeds.js'

const here = file => fileURLToPath(new URL(file, import.meta.url))
const args = process.argv.slice(2), list = args.includes('--list')
const wasm = readFileSync(args.find(a => !a.startsWith('--')) ?? here('../apps/web/surface.wasm'))
const SMALLEST = 4
const SLACK = 1.01 // the 1 px border may count on either side

const half = v => {
  const e = (v >> 10) & 31, m = v & 1023
  return (v >> 15 ? -1 : 1) * (e === 0 ? m * 2 ** -24 : e === 31 ? Infinity : (1 + m / 1024) * 2 ** (e - 15))
}

/** Rounded boxes with a visible fill or border. Radii are cut to half the box, as they are when drawn. */
export function boxes(quads, count) {
  const d = new DataView(quads.buffer, quads.byteOffset, quads.byteLength), out = []
  for (let i = 0; i < count; i++) {
    const p = i * STRIDE.quad, f = o => d.getFloat32(p + o, true), h = o => half(d.getUint16(p + o, true))
    if (d.getUint32(p + QUAD.kind, true) !== 0) continue
    const [x, y, w, hgt] = [0, 4, 8, 12].map(o => f(QUAD.rect + o)), top = Math.min(w, hgt) / 2
    const seen = h(QUAD.fill + 6) > 0.02 || h(QUAD.border) > 0
    if (w >= 8 && hgt >= 8 && seen) out.push({ i, x, y, w, h: hgt, r: [0, 2, 4, 6].map(o => Math.min(h(QUAD.radii + o), top)) })
  }
  return out
}

/** Pairs whose corners sit inside each other's curve but do not share a centre. */
export function mismatches(all) {
  const found = []
  for (const a of all) {
    // The closest box around it, drawn before it
    const around = all.filter(o => o.i < a.i && o.x <= a.x + .1 && o.y <= a.y + .1 && o.x + o.w >= a.x + a.w - .1 && o.y + o.h >= a.y + a.h - .1 && o.w * o.h > a.w * a.h + 1)
      .sort((p, q) => p.w * p.h - q.w * q.h || q.i - p.i)[0]
    if (!around) continue
    const gap = [a.x - around.x, a.y - around.y, around.x + around.w - a.x - a.w, around.y + around.h - a.y - a.h]
    for (const [k, [gx, gy]] of [[gap[0], gap[1]], [gap[2], gap[1]], [gap[2], gap[3]], [gap[0], gap[3]]].entries()) {
      const R = around.r[k], r = a.r[k]
      // Beside the curve but close to one edge, like a pill in a low strip: it may not be rounder than the strip
      if (R >= 2 && Math.max(gx, gy) >= R && Math.min(gx, gy) < R && Math.max(gx, gy) < 3 * R && r > R + SLACK) {
        found.push({ corner: ['top left', 'top right', 'bottom right', 'bottom left'][k], outer: around, inner: a, text: `rounder than the box around it: ${r.toFixed(1)} in ${R.toFixed(1)}` })
        continue
      }
      if (R < 2 || Math.max(gx, gy) >= R || Math.max(gx, gy) < .1) continue // not inside the curve
      // So far in that the shared centre asks for less than the smallest radius in use: then only "not rounder" counts
      if (R - (gx + gy) / 2 < SMALLEST - SLACK && r <= R) continue
      if (Math.abs(gx - gy) > SLACK || Math.abs(R - r - (gx + gy) / 2) > SLACK) {
        const n = v => Math.round(v * 10) / 10
        found.push({ corner: ['top left', 'top right', 'bottom right', 'bottom left'][k], outer: around, inner: a, text: `outer radius ${n(R)}, inner ${n(r)}, distance ${n(gx)} across and ${n(gy)} down` })
      }
    }
  }
  return found
}

export async function openPage(width, height) {
  globalThis.window = globalThis.window ?? {}
  const { openWindow } = await import('../apps/web/ui-web/window.js')
  const ui = await openWindow(wasm, width, height, true)
  const { exports: e, handle } = window.__fleshWasm
  let now = 0
  const text = v => new TextEncoder().encode(typeof v === 'string' ? v : JSON.stringify(v))
  const page = {
    send(name, value) {
      const bytes = text(value), ptr = e.blood_alloc(Math.max(bytes.length, 1), 16) >>> 0
      new Uint8Array(e.memory.buffer, ptr, bytes.length).set(bytes)
      const got = e[name](handle, ptr, bytes.length)
      e.blood_free(ptr, Math.max(bytes.length, 1))
      return got
    },
    draw() {
      for (let k = 0; k < 40; k++) { e.flesh_tick_fx(handle, 40); now += 40 }
      return ui.step(now += 16, EV.resize, 0, width * 16, height * 16)
    },
    /** Presses `left` px to the left of the first control with this text; icons and rows carry no text themselves. */
    press(name, left = 0) {
      const c = page.draw().controls.find(x => x.name === name || x.value === name)
      if (!c) throw Error(`No button "${name}"`)
      page.tap(c.rect[0] + c.rect[2] / 2 - left, c.rect[1] + c.rect[3] / 2)
    },
    /** Rests the pointer on a control: some buttons only have a box then. */
    hover(name) {
      const c = page.draw().controls.find(x => x.name === name || x.value === name)
      if (!c) throw Error(`No button "${name}"`)
      ui.step(now += 16, EV.move, 0, Math.round((c.rect[0] + c.rect[2] / 2) * 16), Math.round((c.rect[1] + c.rect[3] / 2) * 16))
    },
    tap(...at) {
      const [x, y] = at.map(v => Math.round(v * 16))
      page.draw()
      ui.step(now += 16, EV.move, 0, x, y); ui.step(now += 16, EV.down, 0, x, y); ui.step(now += 16, EV.up, 0, x, y)
    },
    motion: on => e.flesh_set_motion(handle, on),
    close: () => ui.close(),
  }
  ui.step(0, EV.resize, 0, width * 16, height * 16)
  return page
}

const snapshot = JSON.parse(readFileSync(here('fixtures/corners.json'), 'utf8'))
const live = ['agents', 'usage', 'git', 'ci', 'command'].map(source => ({ id: source, component: 'Live', props: { source } }))
snapshot.templates = [{ id: 'tpl-1', name: 'Live', note: '', created_unix: 0, a2ui_jsonl: [
  { createSurface: { surfaceId: 'workspace', title: 'Live', root: 'root' } },
  { updateComponents: { surfaceId: 'workspace', components: [{ id: 'root', component: 'Grid', columns: 2, children: live.map(c => c.id) }, ...live] } },
  { beginRendering: { surfaceId: 'workspace', root: 'root' } },
].map(line => JSON.stringify(line)).join('\n') }]
// The gear carries no text
const openTemplate = name => (p, w, h) => { p.tap(...(w < 780 ? [w - 25, 24] : [230, h - 30])); p.press('Templates'); p.press(`Try the template ${name}`) }
const screens = [
  ['workspace, 1300 px', 1300, 860, () => {}],
  ['open schedule, 1300 px', 1300, 860, p => p.press('Cancel', 300)],
  ['editing a queued message, 1300 px', 1300, 860, p => p.press('Edit queued message')],
  ['open template, 1300 px', 1300, 860, openTemplate('Adaptive')],
  ['live cards, 1300 px', 1300, 1400, openTemplate('Live')],
  ['workspace, phone', 400, 820, () => {}],
  ['editing a queued message, phone', 400, 820, p => p.press('Edit queued message')],
  ['open template, phone', 400, 820, openTemplate('Adaptive')],
  ['live cards, phone', 400, 2400, openTemplate('Live')],
]
// Everything that can wait above the text in the composer. A strip on its own is the one in the corners.
const quote = (id, source = 'agent') => ['flesh_add_citation', { id, source, text: 'A quoted line that is long enough to be cut off somewhere in the row, also on a wide window', context: '' }]
const file = (n, is_image) => ['flesh_add_attachment', { id: `att-${n}`, name: is_image ? 'image.png' : 'notes.txt', size: 2048, is_image }]
const waiting = {
  'a quote': [quote('quote-1')],
  'several quotes': [quote('quote-1'), quote('quote-2', 'user'), quote('quote-3')],
  'an image': [file(1, true)],
  'a file': [file(1, false)],
  'a file and an image': [file(1, false), file(2, true)],
  'an image and a file': [file(1, true), file(2, false)],
  'two files': [file(1, false), file(2, false)],
  'quotes, an image and a file': [quote('quote-1'), quote('quote-2'), file(1, true), file(2, false)],
}
for (const [what, items] of Object.entries(waiting)) {
  const add = p => { for (const [name, value] of items) if (p.send(name, value) !== 1) throw Error(`The page refused ${what}`) }
  screens.push([`${what} in the composer, 1300 px`, 1300, 860, add], [`${what} in the composer, phone`, 400, 820, add])
}
screens.push(['a quote while editing a queued message, 1300 px', 1300, 860, p => { p.press('Edit queued message'); p.send(...quote('quote-1')) }])
for (const [what, button] of [['a quote', 'Remove citation'], ['a file', 'Remove attachment'], ['an image', 'Remove attachment'], ['two files', 'Clear (2)'], ['an image and a file', 'Clear (2)']]) {
  screens.push([`${what} in the composer, pointer on "${button}"`, 1300, 860, p => { for (const item of waiting[what]) p.send(...item); p.hover(button) }])
}
// Every state of a thread and an agent. No word is drawn, so the rows have to say it.
const at = { created_at: 1, last_activity_at: 1 }
const thread = (id, title, status, more) => ({ id, project_id: 'alpha', title, status, ...at, ...more })
const threads = [
  thread('main/alpha', 'Main', 'running'), thread('t1', 'Deploy', 'waiting'), thread('t2', 'Build', 'failed'),
  thread('t3', 'Search', 'idle', { unread_count: 1 }), thread('t4', 'Keys', 'idle', { settled_at: 5 }), thread('t5', 'Notes', 'idle'),
]
const agent = (id, status, parent_id = '') => ({ id, handle: id, title: id, project_id: 'alpha', project_path: '/home/me/alpha', parent_id, workspace_thread_id: 'main/alpha', status, task: 'x' })
const subagents = [agent('typesetter', 'running'), agent('helper', 'running', 'typesetter'), agent('reviewer', 'idle'), agent('builder', 'failed')]
const status = (settings = {}) => (p, w) => {
  p.send('flesh_apply_snapshot', { ...snapshot, subagents, settings: { ...snapshot.settings, ...settings } })
  p.send('flesh_apply_threads', { threads })
  if (w < 780) p.press('Open menu')
  p.press('Expand subagents')
  p.press('Expand subagents')
  const said = p.draw().controls.map(c => c.value)
  for (const name of ['Alpha, Waiting for you', 'Main, Running', 'Deploy, Waiting for you', 'Build, Failed', 'Search, Unread', 'Keys, Settled', 'Notes, Idle', '@typesetter, Running', '@helper, Running', '@reviewer, Idle', '@builder, Failed']) {
    if (!said.some(x => x.toLowerCase().startsWith(name.toLowerCase()))) throw Error(`No row says "${name}"`)
  }
  // The page draws running marks itself, but only when it may move them
  const slots = () => p.draw().surfaces.filter(s => s.slotId === STATUS_MARK_SLOT && s.visible).length
  if (slots() !== 0) throw Error('A running mark moves although the user wants less motion')
  p.motion(1)
  if (slots() < 3) throw Error('Running marks have no slot to move in')
  p.motion(0)
}
screens.push(['every status, 1300 px', 1300, 860, status()], ['every status, Business', 1300, 860, status({ no_gore: true })], ['every status, phone', 400, 820, status()])
let bad = 0, checked = 0
for (const [name, w, h, act] of screens) {
  const page = await openPage(w, h)
  if (page.send('flesh_apply_snapshot', snapshot) === 0) throw Error('The page refused the test data')
  page.send('flesh_set_clock', { now: 1800000000, offset_min: 60 })
  act(page, w, h)
  const frame = page.draw(), all = boxes(frame.quads, frame.count), wrong = mismatches(all)
  if (list) for (const b of all) console.log(name, b.i, [b.x, b.y, b.w, b.h].map(Math.round).join(), 'r', b.r.join())
  // The page draws the picture itself, over a box from Blood
  if (/image/.test(name)) for (const r of all.filter(b => b.w === 36 && b.h === 36).map(b => b.r[0]).concat(NaN).slice(0, 1)) {
    if (r !== THUMB_RADIUS) { console.log(`✖ ${name}: thumbnail box has radius ${r}, its picture ${THUMB_RADIUS}`); bad++ }
  }
  checked += all.length; bad += wrong.length
  for (const m of wrong) console.log(`✖ ${name}, ${m.corner}: box at ${Math.round(m.inner.x)},${Math.round(m.inner.y)} (${Math.round(m.inner.w)}×${Math.round(m.inner.h)}) in ${Math.round(m.outer.w)}×${Math.round(m.outer.h)}: ${m.text}`)
  page.close()
}
if (checked < 40) { console.log(`✖ only ${checked} boxes were drawn, the test data does not work`); bad++ }
console.log(bad ? `${bad} corners do not share a centre` : `ok: ${checked} rounded boxes, all nested corners share a centre`)
process.exit(bad ? 1 : 0)
