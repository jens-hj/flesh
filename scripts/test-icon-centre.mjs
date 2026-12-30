#!/usr/bin/env node
// Live Fleet is HTML. Measure SVG path bounds against the actual buttons in a browser.
// node scripts/test-icon-centre.mjs [webkit|brave|firefox] [surface.wasm] [picture.png]
import { writeFileSync } from 'node:fs'
import { openRealPage } from './real-page.mjs'

async function setUp() {
  const { createFleetView } = await import('/ui-web/fleet.js')
  const { FLEET_SLOT } = await import('/ui-web/embeds.js')
  const { ICONS, h, icon, iconButton } = await import('/ui-web/icons.js')
  document.body.replaceChildren()
  const fleet = createFleetView({ container: document.body })
  const machine = { machine_id: 'orchard', hostname: 'Orchard', version: '0.3.2', form: 'desktop',
    state: 'online', host: {}, locks: [], workloads: [], update: { phase: 'ready', available: true, target: '0.3.3' } }
  fleet.update({ machines: [machine] })
  const bar = document.createElement('div')
  bar.className = 'flesh-embed'
  const buttons = Object.keys(ICONS).map(k => iconButton(k, k, () => {}))
  const folds = [false, true].map(open => h('button', { class: 'fd-fold', title: 'Fold', 'aria-expanded': String(open) }, icon('chevron_right', 12)))
  const close = iconButton('close', 'Close image', () => {})
  bar.append(...buttons, ...folds, h('div', { class: 'fi-box' }, close))
  bar.style.cssText = 'display:flex;flex-wrap:wrap;width:100%;pointer-events:none'
  window.measure = scale => {
    document.body.append(bar)
    document.documentElement.style.setProperty('--ui-scale', scale)
    fleet.sync({ surfaces: [{ slotId: FLEET_SLOT, visible: true, rect: [0, 0, innerWidth / scale, innerHeight / scale] }] }, scale)
    const update = fleet.el.querySelector('.ff-update')
    const centre = r => [r.x + r.width / 2, r.y + r.height / 2]
    return [update, ...buttons, ...folds, close].map(button => {
      const box = button.getBoundingClientRect(), [x, y] = centre(box)
      const [u, v] = centre(button.querySelector('path').getBoundingClientRect())
      const size = (button === update ? 28 : button === close ? 40 : 26) * scale
      if (Math.abs(box.width - size) > .01 || Math.abs(box.height - size) > .01) throw Error('Wrong size for ' + button.title)
      return { name: button.title, x, y, dx: (u - x) / scale, dy: (v - y) / scale }
    })
  }
  window.ready = true
}

const [, , browser = 'webkit', wasm, picture] = process.argv
const page = await openRealPage({ browser, wasm, setUp, width: 900, height: 480 })
const failures = []
let count = 0
try {
  for (const width of [390, 900]) {
    await page.resize(width, 480)
    for (const scale of [1, 1.25, 1.5, 2]) {
      const all = await page.js(`measure(${scale})`)
      for (const { name, dx, dy } of all) {
        // The play triangle points right. Its optical centre is 0.6 units left of the box centre.
        const bias = name === 'runs' ? .6 : 0
        if (Math.max(Math.abs(dx - bias), Math.abs(dy)) > .501)
          failures.push(`${name} at ${width}px, ${scale * 100}% off by ${dx.toFixed(2)}, ${dy.toFixed(2)} pt`)
        count++
      }
      if (picture && width === 900 && scale === 1.5) {
        await page.js("document.querySelector('.flesh-embed').remove()")
        await page.typeAt(all[0].x, all[0].y, '')
        writeFileSync(picture, Buffer.from(await page.shot(), 'base64'))
      }
    }
  }
} finally { await page.close() }
if (failures.length) throw Error(failures.join('\n'))
console.log(`ok: ${count} icon centres in ${browser}`)
