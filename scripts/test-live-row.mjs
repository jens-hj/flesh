#!/usr/bin/env node
// What the live row really looks like after its words changed, in a real browser with made-up data and without a daemon:
//   node scripts/test-live-row.mjs [webkit|firefox|brave|chromium] [surface.wasm]
// `webkit` is WebKitGTK, as in the Linux app, on a hidden display. FLESH_SHOT=folder keeps the pictures.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openRealPage, sleep } from './real-page.mjs'

const browser = process.argv[2] || 'webkit'
const fixture = JSON.parse(readFileSync(new URL('fixtures/corners.json', import.meta.url), 'utf8'))

async function setUp(fixture) {
  await import('/ui-web/host.js')
  while (!window.__fleshRedraw) {
    if (document.querySelector('#error').textContent) throw Error(document.querySelector('#error').textContent)
    await new Promise(r => setTimeout(r, 20))
  }
  const { exports: e, handle: h } = window.__fleshWasm
  const send = (name, data) => {
    const bytes = new TextEncoder().encode(JSON.stringify(data)), p = e.blood_alloc(bytes.length, 16) >>> 0
    new Uint8Array(e.memory.buffer, p, bytes.length).set(bytes)
    e[name](h, p, bytes.length)
    e.blood_free(p, bytes.length)
    window.__fleshRedraw()
  }
  // The words are painted every frame as always, but do not get lighter and darker, so two pictures can be compared
  const light = Array.from({ length: 20 }, (_, i) => e.flesh_phase_rgb(h, i / 20)).sort((a, b) => (b >> 8 & 255) - (a >> 8 & 255))[0]
  window.__fleshWasm = { ...window.__fleshWasm, exports: { ...e, flesh_phase_rgb: () => light } }
  await document.fonts.ready
  let n = 0
  /** The next step of the agent: a command, or a thought without one. */
  window.step = (pct, about) => {
    if (n === 0) {
      send('flesh_apply_snapshot', { ...fixture, queue: [], schedules: [], is_running: true, turn_id: 5, is_thinking: true, active_phase: 'Thinking', live_activities: [] })
      send('flesh_resume', { project_id: 'alpha', raw_chat: true })
    }
    window.__fleshSetUiScale(pct)
    const id = about ? `r1/${++n}` : '', event = (type, d) => send('flesh_apply_event', { type, thread_id: 'main/alpha', run_id: 'r1', d })
    n ||= 1
    event('live_step', { id, tool: '', about, since: 0 })
    event('stream_delta', { text: '', thinking: !id, phase: id ? 'Running command' : 'Thinking' })
    event('activity_patch', { activities: id ? [{ id, kind: 'command', title: 'Bash', detail: '$ x', status: 'running' }] : [] })
  }
  /** Where the words are, in pixels of the picture */
  window.row = () => {
    const [r] = [...document.querySelectorAll('#marks > canvas:not([class])')].map(c => c.getBoundingClientRect()).sort((a, b) => b.width - a.width)
    return [r.x, r.y, r.width, r.height].map(v => Math.round(v * devicePixelRatio))
  }
  /** Which pixels are clearly lighter than the card behind the words */
  window.lit = async (png, [x, y, w, h]) => {
    const img = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob())
    const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
    c.canvas.width = w; c.canvas.height = h
    c.drawImage(img, -x, -y)
    const d = c.getImageData(0, 0, w, h).data
    return Array.from({ length: w * h }, (_, i) => (d[i * 4 + 1] > 75 ? 1 : 0)).join('')
  }
  window.ready = true
}

const LONG = 'Build the made-up demo site for the picture, and look at all of it once more', bad = []
let page
try {
  page = await openRealPage({ browser, wasm: process.argv[3], setUp, data: fixture })
  const { js, shot } = page
  const see = async (pct, about, name) => {
    await js(`step(${pct}, ${JSON.stringify(about)}), 1`)
    await sleep(400)
    const at = await js('row()'), png = await shot()
    if (process.env.FLESH_SHOT) writeFileSync(join(process.env.FLESH_SHOT, `${browser}-${pct}-${name}.png`), Buffer.from(png, 'base64'))
    return { at, lit: await js(`lit(${JSON.stringify(png)}, ${JSON.stringify(at)})`) }
  }
  const cases = [100, 150].flatMap(pct => [['thinking', ''], ['short', 'Copy']].map(([name, words]) => ({ pct, name, words })))
  // All short lines come before the first long one, which could leave something behind for good
  for (const c of cases) c.before = await see(c.pct, c.words, `${c.name}-1`)
  for (const { pct, name, words, before } of cases) {
    const long = await see(pct, LONG, `${name}-2`), after = await see(pct, words, `${name}-3`)
    const inked = [...before.lit].filter(b => b === '1').length, off = [...after.lit].filter((b, i) => b !== before.lit[i]).length
    // WebKitGTK draws a canvas of about 17000 pixels and more with the graphics card. At 100 % no line gets that big here
    if (inked < 60 || long.at[2] < before.at[2] * 2 || (pct === 150 && long.at[2] * long.at[3] < 17500)) bad.push(`${pct} %, ${name}: the test does not see the words (${inked} pixels, ${long.at})`)
    if (String(before.at) !== String(after.at) || off > inked / 20) bad.push(`${pct} %, ${name}: ${off} pixels differ from the same words before (${inked} pixels) after a long line`)
  }
} catch (e) { bad.push(e.stack) } finally {
  await page?.close()
}
for (const b of bad) console.log('✖', b)
if (!bad.length) console.log(`ok: in ${browser} nothing of a long line stays behind the words that follow it`)
process.exit(bad.length ? 1 : 0)
