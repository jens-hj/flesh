// Each settings tab has its own scroll position, so a new one starts at its top. Usage: node scripts/test-settings-scroll.mjs [surface.wasm]
import { readFileSync } from 'node:fs'
import { EV } from '../apps/web/ui-web/abi.js'
import { control, openPage } from './page.mjs'

const wasm = readFileSync(process.argv[2] ?? new URL('../apps/web/surface.wasm', import.meta.url))
let bad = 0, checked = 0
const say = (ok, what) => { checked++; if (!ok) { bad++; console.log(`WRONG ${what}`) } }

for (const [w, h, tabs] of [[1300, 620, ['Appearance & Layout', 'Models & Harnesses']], [400, 620, ['Style', 'Models']]]) {
  const page = await openPage(wasm, w, h)
  // The highest line of text in the tab, below the tabs themselves
  const lines = () => page.draw().runs.filter(r => !r.cut && r.x > (w < 780 ? 0 : 560)).map(r => `${r.text}@${Math.round(r.y)}`).join('|')
  page.press('Settings')
  page.press(tabs[1])
  const top = lines()
  page.press(tabs[0])
  const first = lines()
  say(first !== top, `${w} px: "${tabs[0]}" and "${tabs[1]}" look the same`)
  page.event(EV.move, 0, w * 0.7, h * 0.7); page.event(EV.scroll, 0, 0, -400); page.event(EV.move, 0, 5, 5)
  say(lines() !== first, `${w} px: "${tabs[0]}" does not scroll, so this proves nothing`)
  page.press(tabs[1])
  say(lines() === top, `${w} px: "${tabs[1]}" does not start at its top`)
  page.close()
}
console.log(`${checked - bad}/${checked} right`)
if (bad) process.exit(1)
