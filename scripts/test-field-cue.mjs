#!/usr/bin/env node
// A canvas overlay can hide a DOM element that still passes hit testing.
// node scripts/test-field-cue.mjs [brave|webkit|firefox] [surface.wasm]
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openRealPage, sleep } from './real-page.mjs'

const browser = process.argv[2] || 'brave'
const fixture = JSON.parse(readFileSync(new URL('fixtures/corners.json', import.meta.url), 'utf8'))
fixture.components = [{ owner: 'alpha', name: 'flowers', version: 1, description: '', inputs: [], height: 440, hash: 'h' }]
Object.assign(fixture, { queue: [], schedules: [], is_running: false, is_thinking: false, active_prompt: '', live_activities: [] })
fixture.a2ui_jsonl = fixture.a2ui_jsonl.split('\n').map(line => {
  const m = JSON.parse(line)
  if (m.updateComponents?.surfaceId === 'workspace') m.updateComponents.components = [
    { id: 'root', component: 'Column', children: ['flowers', 'below'] },
    { id: 'flowers', component: 'Custom', props: { name: 'flowers' }, height: 440 },
    { id: 'below', component: 'Text', text: 'Other flowers' },
  ]
  return JSON.stringify(m)
}).join('\n')

async function setUp(fixture) {
  const { STRIDE, SURFACE } = await import('/ui-web/abi.js')
  await import('/ui-web/host.js')
  while (!window.__fleshRedraw) await new Promise(r => setTimeout(r, 20))
  const { exports: e, handle: h } = window.__fleshWasm
  const send = (name, data) => {
    const bytes = new TextEncoder().encode(JSON.stringify(data)), p = e.blood_alloc(bytes.length, 16) >>> 0
    new Uint8Array(e.memory.buffer, p, bytes.length).set(bytes)
    e[name](h, p, bytes.length)
    e.blood_free(p, bytes.length)
    window.__fleshRedraw()
  }
  await document.fonts.ready
  document.querySelector('#blood-fluid').hidden = document.querySelector('#dither-veil').hidden = true
  window.scene = pct => {
    const settings = { ...fixture.settings, theme_mode: 'dark', ui_scale_pct: pct, blood_seep_speed_pct: 0 }
    send('flesh_set_device', { window_id: 'w', narrow: false, values: { ui_scale_pct: pct, theme_mode: 'dark' } })
    window.__fleshSetUiScale(pct)
    send('flesh_apply_snapshot', { ...fixture, settings })
    return true
  }
  // Read the footer probe directly from the painted layout, independent of the DOM.
  window.boxes = pct => {
    const p = e.blood_alloc(128 * STRIDE.surface, 16) >>> 0
    let footer
    try {
      const n = e.read_surface_surfaces(h, p, 128)
      for (let i = 0; i < n; i++) {
        const d = new DataView(e.memory.buffer, p + i * STRIDE.surface, STRIDE.surface)
        if (d.getUint32(SURFACE.slotId, true) === 9004) footer = d.getFloat32(SURFACE.y, true) * pct / 100
      }
    } finally { e.blood_free(p, 128 * STRIDE.surface) }
    const box = sel => document.querySelector(sel).getBoundingClientRect().toJSON()
    return { footer, card: box('.fcu'), frame: box('.fcu-frame'), cue: box('.fcu-origin'), focused: document.activeElement.matches('.fcu-frame') }
  }
  window.ink = async (pct, before, after) => {
    const r = document.querySelector('.fcu-origin').getBoundingClientRect()
    const f = document.querySelector('.fcu-frame').getBoundingClientRect()
    const read = async png => {
      const img = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob())
      const c = document.createElement('canvas').getContext('2d')
      c.canvas.width = img.width; c.canvas.height = img.height
      c.drawImage(img, 0, 0)
      return c
    }
    const image = await read(before)
    // Only the component can change the input colour, in response to the typed word.
    const pixels = image.getImageData(f.left, f.top, f.width, f.height).data
    const channel = pct === 100 ? 1 : 2
    let field = 0
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i + channel] - pixels[i] > 55) field++
    if (!after) return field
    const cue = c => c.getImageData(r.left, r.top, r.width, r.height).data
    const a = cue(image), b = cue(await read(after))
    let diff = 0
    for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) > 35) diff++
    return { diff, field }
  }
  window.ready = true
}

const script = 'flesh.on("flower", (v, c) => { c.state.name = v }); flesh.render(({state}) => html`<input class="${state.name?.includes("rose") ? "rose" : state.name?.includes("daisy") ? "daisy" : ""}" data-on="flower" placeholder="Flower"><button>Save</button><p>${state.name}</p>`)'
const routes = { '/api/components/code': { hash: 'h', script, style: 'input{width:85%}.daisy{background:#246649}.rose{background:#244999}button{margin-top:8px}', paused: false } }
const page = await openRealPage({ browser, wasm: process.argv[3], width: 390, height: 844, setUp, data: fixture, routes })
const { js, shot, resize, typeAt } = page
const errors = []
try {
  const chrome = 844 - await js('innerHeight') // MiniBrowser includes its toolbar in the window size
  const scroll = dy => js(`document.querySelector('#surface').dispatchEvent(new WheelEvent('wheel',{clientX:120,clientY:200,deltaY:${dy},bubbles:true}))`)
  for (const pct of [100, 150]) {
    await resize(390, 844 + chrome)
    await js(`scene(${pct})`)
    await sleep(1300)
    await scroll(-900)
    await sleep(600)
    const { card, frame } = await js(`boxes(${pct})`)
    // Chromium can give the first click to the frame while handing focus to its process.
    for (let attempt = 0; attempt < 2; attempt++) {
      await typeAt(118, Math.round(frame.top + 29 * pct / 100), pct === 100 ? 'daisy' : 'rose')
      await sleep(600)
      if (await js(`ink(${pct},'${await shot()}')`) >= 300) break
    }
    for (const step of ['focused', 'keyboard', 'scrolled']) {
      if (step === 'keyboard') await resize(390, 478 + chrome)
      if (step === 'scrolled') await scroll(180)
      await sleep(600)
      const b = await js(`boxes(${pct})`), r = b.cue, name = `${browser}-${pct}-${step}`
      // The focused input can paint before the worker has handled the last keystroke.
      let real = await shot()
      for (let i = 0; i < 10 && await js(`ink(${pct},'${real}')`) < 300; i++) {
        await sleep(200)
        real = await shot()
      }
      if (process.env.FLESH_SHOT) writeFileSync(join(process.env.FLESH_SHOT, name + '.png'), Buffer.from(real, 'base64'))
      await js("document.querySelector('.fcu-origin').style.visibility='hidden'")
      await sleep(100)
      const gone = await shot()
      await js("document.querySelector('.fcu-origin').style.visibility=''")
      const ink = await js(`ink(${pct},'${real}', '${gone}')`)
      if (!b.focused || b.card.height !== card.height || !(r.bottom <= b.footer) || r.top < 0 ||
          (b.frame.top < r.bottom && b.frame.bottom > r.top) || b.frame.bottom > b.footer + .1 || ink.diff < 65 || ink.field < 300 ||
          (step === 'scrolled' && b.card.top >= card.top - 10)) errors.push({ name, ink, ...b })
    }
  }
} finally { await page.close() }
if (errors.length) throw Error(JSON.stringify(errors))
console.log(`ok: focused field cue painted above the composer at 100 and 150 % in ${browser}, including resize and scroll`)
