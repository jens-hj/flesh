#!/usr/bin/env node
// Rests the pointer on every icon button and checks that its tooltip is left to the page. What Blood draws lies under
// the page's text fields, so a tooltip among it would be covered by the composer's text:
//   node scripts/test-tooltips.mjs [surface.wasm]
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { EV } from '../apps/web/ui-web/abi.js'
import { openPage } from './page.mjs'

const here = file => fileURLToPath(new URL(file, import.meta.url))
const wasm = readFileSync(process.argv[2] ?? here('../apps/web/surface.wasm'))
const snapshot = JSON.parse(readFileSync(here('fixtures/corners.json'), 'utf8'))
let bad = 0, checked = 0
const say = (ok, text) => { checked++; if (!ok) { bad++; console.log('✖', text) } }

for (const [w, h] of [[1300, 860], [390, 800]]) {
  const page = await openPage(wasm, w, h)
  page.send('flesh_apply_snapshot', { ...snapshot, is_running: false, queue: [] })
  const first = page.draw(), drawn = new Set(first.runs.map(r => r.text))
  const names = []
  for (const c of first.controls.map(c => ({ ...c, name: c.name || c.value })).filter(c => c.name && c.rect[2] <= 60 && c.rect[3] <= 36)) {
    page.event(EV.move, 0, w / 2, h / 2)
    page.event(EV.move, 0, c.rect[0] + c.rect[2] / 2, c.rect[1] + c.rect[3] / 2)
    const tip = page.exports.flesh_get_tooltip ? JSON.parse(page.read('flesh_get_tooltip') || 'null') : null
    const painted = page.draw().runs.filter(r => !drawn.has(r.text)).map(r => r.text).join(' ')
    if (!tip && !painted) continue // no tooltip on this one
    names.push(c.name)
    say(!painted, `${w}×${h}, "${c.name}": Blood draws "${painted}" under the text fields`)
    say(tip?.text === c.name && Math.abs(tip.x - c.rect[0] - c.rect[2] / 2) < 1 && Math.abs(tip.y - c.rect[1]) < 1, `${w}×${h}, "${c.name}": the page gets ${JSON.stringify(tip)}`)
  }
  for (const name of [/^Attach files$/, /persistent goal/, /scheduled, next/]) say(names.some(n => name.test(n)), `${w}×${h}: no tooltip for ${name}`)
  page.close()
}
console.log(bad ? `${bad} of ${checked} checks failed` : `ok: ${checked} checks, tooltips lie above the text fields`)
process.exit(bad ? 1 : 0)
