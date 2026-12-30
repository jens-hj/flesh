#!/usr/bin/env node
// Regression & WASM stack-reserve test for the Custom card radial context menu crash.
// Instruments global 0 ($__stack_pointer) in a built surface.wasm to measure exact peak stack
// usage and remaining reserve across ordinary drawing, opening the menu on a Custom card without
// a label, releasing a radial action via step_surface EV.up (Msg.RadialRelease -> execute_radial_action),
// committing via flesh_radial_commit, accepting a Command Palette item, a full queue, and Environments.
//
// Run: node scripts/test-menu-stack.mjs [surface.wasm]
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { EV } from '../apps/web/ui-web/abi.js'
import { MESH, openPage } from './page.mjs'

const here = file => fileURLToPath(new URL(file, import.meta.url))
const wasmPath = process.argv[2] ?? here('../apps/web/surface.wasm')
const rawWasm = readFileSync(wasmPath)
const fixture = JSON.parse(readFileSync(here('fixtures/corners.json'), 'utf8'))
const RIGHT = 1 << 16

function readUleb(buf, p) {
  let v = 0, s = 0
  while (true) {
    const b = buf[p++]
    v |= (b & 0x7f) << s
    if (!(b & 0x80)) return [v >>> 0, p]
    s += 7
  }
}
function readSleb(buf, p) {
  let v = 0, s = 0, b
  while (true) {
    b = buf[p++]
    v |= (b & 0x7f) << s
    s += 7
    if (!(b & 0x80)) break
  }
  if (s < 32 && (b & 0x40)) v |= (~0 << s)
  return [v, p]
}
function writeUleb(v) {
  const out = []
  v = v >>> 0
  do { let b = v & 0x7f; v >>>= 7; if (v) b |= 0x80; out.push(b) } while (v)
  return out
}
function writeSleb(v) {
  const out = []
  for (let more = true; more;) {
    let b = v & 0x7f; v >>= 7
    if ((v === 0 && !(b & 0x40)) || (v === -1 && (b & 0x40))) more = false
    else b |= 0x80
    out.push(b)
  }
  return out
}
function concat(parts) {
  const out = new Uint8Array(parts.reduce((a, b) => a + b.length, 0))
  let off = 0
  for (const p of parts) { out.set(p, off); off += p.length }
  return out
}

/** Instruments every LLVM wasm32 prologue stack-pointer decrement to track min($__stack_pointer). */
function instrumentStack(buf) {
  const sections = []
  let p = 8
  while (p < buf.length) {
    const id = buf[p++]
    const [len, start] = readUleb(buf, p)
    sections.push({ id, body: buf.subarray(start, start + len) })
    p = start + len
  }
  const types = [], funcTypes = [], globals = []
  let importedFuncs = 0
  for (const sec of sections) {
    const b = sec.body; let q = 0
    if (sec.id === 1) {
      let n; [n, q] = readUleb(b, q)
      for (let i = 0; i < n; i++) {
        q++
        let np; [np, q] = readUleb(b, q); const params = [...b.subarray(q, q + np)]; q += np
        let nr; [nr, q] = readUleb(b, q); const results = [...b.subarray(q, q + nr)]; q += nr
        types.push({ params, results })
      }
    } else if (sec.id === 2) {
      let n; [n, q] = readUleb(b, q)
      for (let i = 0; i < n; i++) {
        let l; [l, q] = readUleb(b, q); q += l; [l, q] = readUleb(b, q); q += l
        const kind = b[q++]
        if (kind === 0) { [, q] = readUleb(b, q); importedFuncs++ }
        else if (kind === 1) { q++; const fl = b[q++]; [, q] = readUleb(b, q); if (fl & 1) [, q] = readUleb(b, q) }
        else if (kind === 2) { const fl = b[q++]; [, q] = readUleb(b, q); if (fl & 1) [, q] = readUleb(b, q) }
        else if (kind === 3) q += 2
      }
    } else if (sec.id === 3) {
      let n; [n, q] = readUleb(b, q)
      for (let i = 0; i < n; i++) { let ti; [ti, q] = readUleb(b, q); funcTypes.push(ti) }
    } else if (sec.id === 6) {
      let n; [n, q] = readUleb(b, q)
      for (let i = 0; i < n; i++) {
        q += 2
        let initVal = 0
        if (b[q] === 0x41) { q++; [initVal, q] = readSleb(b, q) }
        while (b[q] !== 0x0b) q++
        q++
        globals.push(initVal)
      }
    }
  }
  const spInit = globals[0]
  if (!(spInit > 0)) throw Error(`Unexpected $__stack_pointer initial value: ${spInit}`)
  const minGlobal = writeUleb(globals.length)
  let i32Type = types.findIndex(t => t.params.length === 0 && t.results.length === 1 && t.results[0] === 0x7f)
  let voidType = types.findIndex(t => t.params.length === 0 && t.results.length === 0)
  const newTypes = []
  let nextType = types.length
  if (i32Type < 0) { i32Type = nextType++; newTypes.push(Uint8Array.from([0x60, 0x00, 0x01, 0x7f])) }
  if (voidType < 0) { voidType = nextType++; newTypes.push(Uint8Array.from([0x60, 0x00, 0x00])) }

  const baseFn = importedFuncs + funcTypes.length
  const addedTypes = [i32Type, voidType, i32Type]
  const mkBody = ops => {
    const body = concat([Uint8Array.from([0x00]), Uint8Array.from(ops), Uint8Array.from([0x0b])])
    return concat([Uint8Array.from(writeUleb(body.length)), body])
  }
  const helpers = [
    mkBody([0x23, ...minGlobal]),
    mkBody([0x23, 0x00, 0x24, ...minGlobal]),
    mkBody([0x41, ...writeSleb(spInit)]),
  ]
  const hook = Uint8Array.from([0x23, 0x00, 0x23, ...minGlobal, 0x49, 0x04, 0x40, 0x23, 0x00, 0x24, ...minGlobal, 0x0b])
  const enc = new TextEncoder()
  const mkExport = (name, idx) => {
    const nb = enc.encode(name)
    return concat([Uint8Array.from(writeUleb(nb.length)), nb, Uint8Array.from([0, ...writeUleb(idx)])])
  }

  let patched = 0, maxFrame = 0
  const outSections = [buf.subarray(0, 8)]
  for (const sec of sections) {
    let body = sec.body
    if (sec.id === 1 && newTypes.length) {
      const [n, q] = readUleb(body, 0)
      body = concat([Uint8Array.from(writeUleb(n + newTypes.length)), body.subarray(q), ...newTypes])
    } else if (sec.id === 3) {
      const [n, q] = readUleb(body, 0)
      body = concat([Uint8Array.from(writeUleb(n + addedTypes.length)), body.subarray(q), ...addedTypes.map(t => Uint8Array.from(writeUleb(t)))])
    } else if (sec.id === 6) {
      const [n, q] = readUleb(body, 0)
      body = concat([Uint8Array.from(writeUleb(n + 1)), body.subarray(q), Uint8Array.from([0x7f, 0x01, 0x41, ...writeSleb(spInit), 0x0b])])
    } else if (sec.id === 7) {
      const [n, q] = readUleb(body, 0)
      body = concat([
        Uint8Array.from(writeUleb(n + 3)), body.subarray(q),
        mkExport('__stack_min', baseFn),
        mkExport('__stack_reset', baseFn + 1),
        mkExport('__stack_init', baseFn + 2),
      ])
    } else if (sec.id === 10) {
      let [n, q] = readUleb(body, 0)
      const parts = [Uint8Array.from(writeUleb(n + helpers.length))]
      for (let i = 0; i < n; i++) {
        let blen; [blen, q] = readUleb(body, q)
        const raw = body.subarray(q, q + blen); q += blen
        let p2 = 0, nloc; [nloc, p2] = readUleb(raw, p2)
        for (let k = 0; k < nloc; k++) { [, p2] = readUleb(raw, p2); p2++ }
        let insertAt = -1
        for (let k = p2; k < Math.min(raw.length - 8, p2 + 80); k++) {
          if (raw[k] !== 0x23) continue
          const [g1, a1] = readUleb(raw, k + 1)
          if (g1 !== 0 || raw[a1] !== 0x41) continue
          const [imm, a2] = readSleb(raw, a1 + 1)
          if (imm <= 0 || raw[a2] !== 0x6b) continue
          if (imm > maxFrame) maxFrame = imm
          let p3 = a2 + 1
          if (raw[p3] === 0x22) {
            const [, a3] = readUleb(raw, p3 + 1)
            if (raw[a3] === 0x24 && readUleb(raw, a3 + 1)[0] === 0) { insertAt = readUleb(raw, a3 + 1)[1]; break }
          } else if (raw[p3] === 0x21) {
            const [, a3] = readUleb(raw, p3 + 1)
            if (raw[a3] === 0x20) {
              const [, a4] = readUleb(raw, a3 + 1)
              if (raw[a4] === 0x24 && readUleb(raw, a4 + 1)[0] === 0) { insertAt = readUleb(raw, a4 + 1)[1]; break }
            }
          }
        }
        if (insertAt >= 0) {
          patched++
          const next = concat([raw.subarray(0, insertAt), hook, raw.subarray(insertAt)])
          parts.push(Uint8Array.from(writeUleb(next.length)), next)
        } else {
          parts.push(Uint8Array.from(writeUleb(raw.length)), raw)
        }
      }
      parts.push(...helpers)
      body = concat(parts)
    }
    outSections.push(Uint8Array.from([sec.id, ...writeUleb(body.length)]), body)
  }
  return { bytes: concat(outSections), spInit, patched, maxFrame }
}

const { bytes: instWasm, spInit, patched, maxFrame } = instrumentStack(rawWasm)
if (patched < 100) throw Error(`Expected instrumented functions, got ${patched}`)

const makeSnap = ({ withLabel = false, queueCount = 0 } = {}) => {
  const nextComp = {
    id: 'next', component: 'Custom',
    props: { name: 'progress', live: { source: 'command', command: 'python3 tasks.py', every: 5 } },
    height: 470, text: 'Fallback summary',
  }
  if (withLabel) nextComp.label = 'Next version'
  return {
    ...fixture,
    a2ui_jsonl: [
      { createSurface: { surfaceId: 'workspace', title: 'Workspace', root: 'root' } },
      { updateComponents: { surfaceId: 'workspace', components: [
        { id: 'root', component: 'Column', children: ['now_grid'] },
        { id: 'now_grid', component: 'Grid', columns: 2, children: ['left_col', 'right_col'] },
        { id: 'left_col', component: 'Column', children: ['release', 'issues'] },
        { id: 'right_col', component: 'Column', children: ['next', 'btn_row'] },
        { id: 'release', component: 'Live', label: 'Release', props: { source: 'command', command: 'echo ok', every: 10 } },
        { id: 'issues', component: 'Live', label: 'Issues', props: { source: 'command', command: 'echo issues', every: 10 } },
        nextComp,
        { id: 'btn_row', component: 'Row', children: ['b1', 'b2'] },
        { id: 'b1', component: 'Button', label: 'Refresh', variant: 'secondary', action: { name: 'refresh' } },
        { id: 'b2', component: 'Button', label: 'Ship', variant: 'primary', action: { name: 'ship' } },
      ] } },
      { beginRendering: { surfaceId: 'workspace', root: 'root' } },
    ].map(l => JSON.stringify(l)).join('\n'),
    components: [{ owner: 'alpha', name: 'progress', version: 1, description: 'Progress', inputs: [], height: 470, hash: 'h1', paused_in: [] }],
    queue: Array.from({ length: queueCount }, (_, i) => ({ ...fixture.queue[0], id: 200 + i, prompt: `Queued task ${i + 1}` })),
    is_running: queueCount > 0,
  }
}

let bad = 0
const check = (label, page, minReserve) => {
  const init = page.exports.__stack_init() >>> 0
  const min = page.exports.__stack_min() >>> 0
  const used = init - min
  const ok = min >= minReserve
  if (!ok) bad++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label.padEnd(42)} used=${String(used).padStart(7)}/${init} B (${(used / init * 100).toFixed(1)}%)  reserve=${min} B (min ${minReserve} B)`)
  page.exports.__stack_reset()
}

const page = await openPage(instWasm, 1300, 860)
page.send('flesh_apply_mesh_snapshot', MESH)
page.send('flesh_apply_snapshot', makeSnap({ withLabel: false, queueCount: 20 }))
const f0 = page.draw()
const surf = f0.surfaces.find(s => s.slotId >= 0x10010 && s.visible)
if (!surf) throw Error('Custom embed surface not found')
const [x, y, w, h] = surf.rect
const cx = x + w / 2, cy = y + h / 2

page.exports.__stack_reset()
page.draw()
check('ordinary workspace + full queue (20)', page, 512 * 1024)

// Open menu on Custom card without label (like onFrameMenu: move, down, up)
page.event(EV.move, RIGHT, cx, cy)
page.event(EV.down, RIGHT, cx, cy)
page.event(EV.up, RIGHT, cx, cy)
if (page.exports.flesh_is_radial_open(page.handle) !== 1) throw Error('Menu did not open on Custom card')
check('open menu on Custom card (no label)', page, 512 * 1024)

// Release on the West slice ("Like") through step_surface EV.up (Msg.RadialRelease -> execute_radial_action).
// Before the fix this entered handle_web_msg recursively and overflowed the 1 MiB stack!
page.event(EV.move, RIGHT, cx - 70, cy)
page.event(EV.down, RIGHT, cx - 70, cy)
page.event(EV.up, RIGHT, cx - 70, cy)
if (page.exports.flesh_is_radial_open(page.handle) !== 0) throw Error('Menu did not commit on RadialRelease')
check('RadialRelease via step_surface (el_like)', page, 512 * 1024)

// Fast-path commit of a 2-message radial action (proj_templates)
page.event(EV.move, RIGHT, cx, cy)
page.event(EV.down, RIGHT, cx, cy)
page.exports.__stack_reset()
page.send('flesh_radial_commit', 'proj_templates')
check('flesh_radial_commit (proj_templates)', page, 512 * 1024)

// Command Palette accept (previously also called handle_web_msg recursively!)
page.exports.flesh_dispatch_shortcut(page.handle, 1)
page.draw()
page.exports.__stack_reset()
page.event(EV.key, 0, 13, 0)
check('Command Palette accept (PaletteAccept)', page, 512 * 1024)

// Environments tab draw (heaviest single draw screen)
page.send('flesh_radial_commit', 'glob_envs')
page.exports.__stack_reset()
page.draw()
check('Environments tab draw', page, 384 * 1024)

page.close()
console.log(`stack=${spInit} B, largest frame=${maxFrame} B, instrumented=${patched} funcs`)
if (bad) process.exit(1)
