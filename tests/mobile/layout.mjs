import { readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { ROLE, QUAD, STRIDE } from '../../apps/web/ui-web/abi.js'
import { decodeHalf } from '../../apps/web/ui-web/render.js'
import { open, label } from './driver.mjs'
import { walk, viewports } from './states.mjs'

const { values } = parseArgs({ options: {
  wasm: { type: 'string' }, 'write-baseline': { type: 'boolean' }, strict: { type: 'boolean' },
} })
const wasm = readFileSync(values.wasm ?? new URL('../../apps/web/surface.wasm', import.meta.url))
const baseline = new URL('./baseline.json', import.meta.url)
const known = values.strict ? {} : JSON.parse(readFileSync(baseline))
const measured = {}
const interactive = new Set([ROLE.button, ROLE.textField, ROLE.switch])
const inside = ([x,y,w,h], [a,b,c,d]) => x >= a && y >= b && x+w <= a+c && y+h <= b+d

function geometry({ frame, width, height }, issue, scale, list) {
  const controls = frame.controls.filter(c => interactive.has(c.role))
  for (const [i, control] of controls.entries()) {
    const [x,y,w,h] = control.rect
    const name = label(control) || '#' + i
    if (!label(control).trim()) issue('named', name)
    if (![x,y,w,h].every(Number.isFinite) || w <= 0 || h <= 0 || x < -0.5 || x+w > width+0.5)
      issue('in-bounds', name, Math.ceil(Math.max(-x, x+w-width, 1)))
    // Scrollable list members are checked by reachList below. The dock,
    // Submit/Dismiss and picker header must fit on the initial screen.
    if (!list?.some(item => name.startsWith(item)) && (y < -0.5 || y+h > height+0.5))
      issue('reachable', name, Math.ceil(Math.max(-y,y+h-height)))
    const target = Math.min(w,h) * scale
    if (target < 44) issue('tap-size', name, Math.ceil(44 - target))
    for (const other of controls.slice(0, i)) {
      if (other.overlay !== control.overlay || inside(control.rect, other.rect) || inside(other.rect, control.rect)) continue
      const [a,b,c,d] = other.rect
      if (Math.min(x+w,a+c)-Math.max(x,a) > 1 && Math.min(y+h,b+d)-Math.max(y,b) > 1)
        issue('overlap', name + ' / ' + label(other))
    }
  }
  for (const run of frame.runs) {
    const [left, , w] = run.bounds
    const excess = run.x + run.w - (w > 0 ? Math.min(width, left+w) : width)
    if (run.y < height && run.y+run.h > 0 && excess > 1.5 && !/(…|\.\.\.)$/.test(run.text))
      issue('text-clip', run.text, Math.ceil(excess))
  }

  // Check rounded quads with a uniform inset on all four sides. Exclude
  // shadows and unrelated overlapping shapes that do not share a center.
  const data = new DataView(frame.quads.buffer, frame.quads.byteOffset, frame.quads.byteLength)
  const boxes = []
  for (let p = 0; p < data.byteLength; p += STRIDE.quad) {
    const radius = decodeHalf(data.getUint16(p + QUAD.radii, true))
    if (radius <= 0 || data.getUint32(p + QUAD.shadow, true)) continue
    const [x,y,w,h] = new Float32Array(data.buffer, data.byteOffset + p + QUAD.rect, 4)
    for (const outer of boxes) {
      const pad = x - outer.x
      if (pad > 0 && Math.abs(y-outer.y-pad) < 0.5 && Math.abs(outer.w-w-2*pad) < 0.5 &&
          Math.abs(outer.h-h-2*pad) < 0.5 && Math.abs(outer.radius-radius-pad) > 0.5)
        issue('concentric', `${Math.round(w)}x${Math.round(h)}`)
    }
    boxes.push({x,y,w,h,radius})
  }
}

// Scrolled-out controls can disappear entirely from the accessibility plane.
// Track the synthetic list by label, including items not in the first frame.
function reachList(d, { list, x }, issue) {
  const missing = new Set(list)
  const scan = () => {
    for (const c of d.frame.controls) {
      const [,y,,h] = c.rect
      if (y >= 0 && y+h <= d.height && h >= 28) {
        for (const item of missing) if (label(c).startsWith(item)) missing.delete(item)
      }
    }
  }
  scan()
  const y = d.height / 2
  for (const delta of [1500, ...Array(14).fill(-120)]) {
    if (!missing.size) break
    const before = d.frame.controls.map(c => c.rect[1]).join()
    d.scroll(x, y, delta)
    scan()
    if (delta < 0 && before === d.frame.controls.map(c => c.rect[1]).join()) break
  }
  for (const item of missing) issue('list-reach', item.trim())
}

let regressions = 0, accepted = 0, screens = 0, improved = 0
for (const [width, height, device, scale = 1] of viewports) {
  const vp = `${width}x${height}`
  const d = await open(wasm, width, height)
  const results = measured[vp] = {}
  let current
  function issue(rule, control, amount = 1) {
    const group = current[rule] ??= {}
    group[control] = Math.max(group[control] ?? 0, amount)
  }
  function check(name, required, options = {}) {
    current = results[name] = {}
    for (const control of required) if (!d.find(control)) issue('missing', String(control))
    if (options.title && !d.frame.runs.some(r => options.title.test(r.text))) issue('destination', String(options.title))
    geometry(d, issue, scale, options.list)
    if (options.list) reachList(d, options, issue)
  }
  check.issue = issue
  try { walk(d, check) }
  catch (error) { throw new Error(`${vp} after ${Object.keys(results).at(-1)}: ${error.message}`, {cause:error}) }
  finally { d.close() }
  console.log(`${device} ${vp}`)
  for (const [screen, rules] of Object.entries(results)) {
    screens++
    const errors = []
    const counts = []
    for (const [rule, entries] of Object.entries(rules)) {
      counts.push(rule + '=' + Object.keys(entries).length)
      for (const [name, value] of Object.entries(entries)) {
        const limit = known[vp]?.[screen]?.[rule]?.[name] ?? 0
        if (value > limit) errors.push(`${rule} ${name} (${value}, allowed ${limit})`)
        else accepted++
      }
    }
    for (const [rule, entries] of Object.entries(known[vp]?.[screen] ?? {})) {
      for (const [name, limit] of Object.entries(entries)) {
        if ((rules[rule]?.[name] ?? 0) < limit) improved++
      }
    }
    regressions += errors.length
    console.log(`  ${errors.length ? 'FAIL' : 'PASS'} ${screen} ${counts.join(' ')}`)
    if (!values['write-baseline']) for (const error of errors) console.error('    ' + error)
  }
}
if (values['write-baseline']) {
  writeFileSync(baseline, JSON.stringify(measured, null, 2) + '\n')
  console.log('Wrote baseline. Review all changes before accepting.')
} else {
  console.log(`${screens} screens, ${accepted} known issues, ${regressions} regressions`)
  if (improved) console.log(`${improved} baseline entries improved. Review and remove obsolete allowances.`)
  if (regressions) process.exitCode = 1
}
