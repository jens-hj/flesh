#!/usr/bin/env node
// The outline of cards whose content is a page element (components, charts, terminals ...), compared pixel by pixel in a real
// browser with made-up data and without a daemon:
//   node scripts/test-embed-outline.mjs [webkit|firefox|brave|chromium] [surface.wasm] [scale of the monitor, 1, 1.25 or 1.5]
// The canvas draws the outline and the page element lies on top, so no other test sees both. Each view is taken as it is,
// without the elements, and with elements in one flat colour, which tells how much of each pixel they cover. The outline must stay
// free of them. FLESH_SHOT=folder keeps the pictures.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openRealPage, sleep } from './real-page.mjs'

const browser = process.argv[2] || 'webkit', monitor = Number(process.argv[4] ?? 1)
const fixture = JSON.parse(readFileSync(new URL('fixtures/corners.json', import.meta.url), 'utf8'))
const cards = [
  ['Custom', { name: 'burndown' }], ['Chart', { height: 160, type: 'bar', x: ['Mon', 'Tue', 'Wed'], series: [{ name: 'Seeds', values: [3, 5, 2] }] }],
  ['HtmlFrame', { html: '<body style="background:#888"><p>Beds</p></body>' }], ['Table', { columns: ['Bed', 'Plant'], rows: [['1', 'Lavender'], ['2', 'Roses']] }],
  ['Image', { attachmentId: 'plan' }], ['FilePreview', { path: 'plan.txt', text: 'Seeds\nBulbs\nPots' }], ['DiffView', { patch: '--- a/plan.txt\n+++ b/plan.txt\n@@ -1 +1 @@\n-Seeds\n+Bulbs' }], ['Terminal', { command: 'ls' }],
].map(([component, props]) => ({ id: component.toLowerCase(), component, props, height: 130 }))
fixture.components = [{ owner: 'alpha', name: 'burndown', version: 1, description: '', inputs: [], height: 130, hash: 'h' }]
Object.assign(fixture, { queue: [], schedules: [], is_running: false, is_thinking: false, active_prompt: '', live_activities: [] })
fixture.a2ui_jsonl = fixture.a2ui_jsonl.split('\n').map(line => {
  const m = JSON.parse(line)
  if (m.updateComponents?.surfaceId === 'workspace') m.updateComponents.components = [{ id: 'root', component: 'Grid', columns: 2, children: cards.map(c => c.id) }, ...cards]
  return JSON.stringify(m)
}).join('\n')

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
  await document.fonts.ready
  // A stationary, uniform backdrop lets us distinguish faint outline pixels from dither and fluid.
  document.querySelector('#blood-fluid').hidden = document.querySelector('#dither-veil').hidden = true
  const still = document.head.appendChild(document.createElement('style'))
  const embeds = () => [...document.querySelectorAll('.flesh-embed')].filter(x => x.checkVisibility({ visibilityProperty: false }))
  window.scene = (theme, pct) => {
    const light = theme !== 'dark', business = theme === 'business', root = document.documentElement
    root.dataset.theme = light ? 'light' : 'dark'
    root.dataset.style = business ? 'business' : 'flesh'
    const settings = { ...fixture.settings, theme_mode: light ? 'light' : 'dark', no_gore: business, ui_scale_pct: pct, blood_seep_speed_pct: 0, blood_cursor_response_pct: 0 }
    send('flesh_set_device', { window_id: 'w', narrow: false, values: { ui_scale_pct: pct, theme_mode: settings.theme_mode } })
    window.__fleshBlood?.setTheme?.({ light, noGore: business })
    window.__fleshSetUiScale(pct)
    send('flesh_apply_snapshot', { ...fixture, settings })
    return true
  }
  /** Waits until nothing moves any more, and says where the cards are. */
  window.settle = async () => {
    let was = '', same = 0
    // Timers can run several times before a busy browser delivers even one ResizeObserver callback.
    for (let i = 0; i < 80 && same < 6; i++) {
      await new Promise(r => requestAnimationFrame(() => setTimeout(r, 40)))
      const now = embeds().map(el => {
        const b = el.getBoundingClientRect(), body = el.querySelector('.flesh-embed-body')
        return [el.dataset.kind, b.left, b.top, b.width, b.height, body.getBoundingClientRect().height]
      }).join()
      same = now && now === was ? same + 1 : 0
      was = now
    }
    if (same < 6) throw Error('Card positions did not settle')
    for (const selector of ['.fcu-frame', '.fh-frame', '.ft tbody tr', '.fch-svg', '.fc-row', '.fd-file-head', '.fx-view']) {
      if (!document.querySelector(selector)) throw Error('Missing content in ' + selector)
    }
    if (!document.querySelector('.fi-img')?.naturalWidth) throw Error('Missing image')
    return was
  }
  // Every measured body here fits below the height limit, so its slot should never scroll.
  window.barred = () => embeds().filter(el => {
    const box = el.querySelector('.flesh-embed-scroll')
    return !el.classList.contains('is-fill') && box.scrollHeight > box.clientHeight
  }).map(el => el.dataset.kind)
  /** `gone` hides the page elements, `flat` paints them in one colour, '' is how they look. */
  window.look = how => {
    still.textContent = { gone: '.flesh-embed, .flesh-embed * { visibility: hidden !important }', flat: '.flesh-embed { background: #f0f !important } .flesh-embed * { visibility: hidden !important }' }[how] ?? ''
    return new Promise(done => setTimeout(() => done(1), 60))
  }
  /** Per card and corner: [card, corner, share of the outline that is free, pixels of the outline, pixels where the content spills] */
  window.compare = async (real, canvas, flat, pct) => {
    const read = async png => {
      const img = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob())
      const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
      c.canvas.width = img.width; c.canvas.height = img.height
      c.drawImage(img, 0, 0)
      return { w: img.width, h: img.height, d: c.getImageData(0, 0, img.width, img.height).data }
    }
    const a = await read(real), b = await read(canvas), f = await read(flat), k = devicePixelRatio, s = pct / 100 * k, out = []
    const at = (p, x, y) => { const i = (y * p.w + x) * 4; return [p.d[i], p.d[i + 1], p.d[i + 2]] }
    const middle = list => { const n = list.length >> 1; return [0, 1, 2].map(c => list.map(v => v[c]).sort((p, q) => p - q)[n]) }
    for (const el of embeds()) {
      const r = el.getBoundingClientRect(), [x0, y0, x1, y1] = [r.left, r.top, r.right, r.bottom].map(v => v * k)
      const mx = Math.round((x0 + x1) / 2)
      const row = y => middle(Array.from({ length: 32 }, (_, i) => at(b, mx + i, y)))
      const inside = row(Math.round(y0 + 12 * s))
      const rows = Array.from({ length: Math.ceil(5 * s) }, (_, i) => row(Math.round(y0 - 4 * s) + i))
      const card = inside, far = c => Math.hypot(...c.map((v, j) => v - card[j]))
      const sign = Math.sign(card[0] - 128) || 1
      const edge = rows.filter(c => (card[0] - c[0]) * sign > 0).sort((p, q) => far(q) - far(p))[0]
      if (!edge) { out.push([el.dataset.kind, 'no outline', 0, 0, 0]); continue }
      const dir = edge.map((v, j) => v - card[j]), len = dir.reduce((n, v) => n + v * v, 0)
      const ink = (p, x, y) => at(p, x, y).reduce((n, v, j) => n + (v - card[j]) * dir[j], 0) / len
      // Include the complete curve and a margin for the rounding of the page element.
      const R = Math.ceil(22 * s), strip = Math.ceil(6 * s)
      const [l, t, right, bottom] = [x0 - 4 * s, y0 - 4 * s, x1 + 4 * s, y1 + 4 * s].map(Math.round)
      const part = (name, l, t, w, h) => {
        let had = 0, left = 0, n = 0, spilt = 0
        for (let y = Math.max(0, Math.round(t)); y < Math.min(b.h, t + h); y++) for (let x = Math.max(0, Math.round(l)); x < Math.min(b.w, l + w); x++) {
          const v = ink(b, x, y)
          if (v < 0.4) continue
          // Magenta has no green, so green tells how much of the pixel is the element
          const [was, now, seen] = [b, f, a].map(p => at(p, x, y)), cover = Math.min(1, Math.max(0, 1 - now[1] / was[1]))
          n++; had += v; left += v * (1 - cover)
          if (cover < 0.02 && was.some((c, j) => Math.abs(c - seen[j]) > 12)) spilt++
        }
        out.push([el.dataset.kind ?? el.className, name, n ? left / had : 0, n, spilt])
      }
      part('top left', l, t, R, R)
      part('top right', right - R, t, R, R)
      part('bottom left', l, bottom - R, R, R)
      part('bottom right', right - R, bottom - R, R, R)
      part('left edge', l, t + R, strip, bottom - t - 2 * R)
      part('right edge', right - strip, t + R, strip, bottom - t - 2 * R)
      part('top edge', l + R, t, right - l - 2 * R, strip)
      part('bottom edge', l + R, bottom - strip, right - l - 2 * R, strip)
    }
    return out
  }
  window.ready = true
}

const bad = []
let page, checked = 0, least = 1
try {
  const drawing = '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="240"><rect width="900" height="240" fill="#7a8"/></svg>'
  page = await openRealPage({ browser, wasm: process.argv[3], monitor, setUp, data: fixture, width: 1301, height: 1800, routes: {
    '/api/components/code': { hash: 'h', script: 'flesh.render(() => html`<h2>Beds</h2>`)', style: '', paused: false },
    '/api/attachments/plan/raw': drawing,
  } })
  const { js, shot, resize } = page
  // Tall windows show all four edges of every card at once. Odd widths put the grid between pixels.
  for (const [device, w, h] of [['desktop', 1301, 1800], ['phone', 501, 2600]]) {
    await resize(w, h)
    await sleep(300)
    for (const theme of ['light', 'dark', 'business']) for (const pct of [100, 125, 150]) {
      const name = `${browser}-${monitor}-${device}-${theme}-${pct}`
      await js(`scene('${theme}', ${pct})`)
      if (!checked) await sleep(1200)
      const before = await js('settle()')
      const barred = await js('barred()')
      if (barred.length) bad.push(`${name}: a needless scroll bar in ${barred}`)
      const pictures = []
      for (const how of ['', 'gone', 'flat']) {
        await js(`look('${how}')`)
        const png = await shot()
        pictures.push(JSON.stringify(png))
        if (process.env.FLESH_SHOT) writeFileSync(join(process.env.FLESH_SHOT, `${name}-${how || 'real'}.png`), Buffer.from(png, 'base64'))
      }
      await js("look('')")
      const after = await js('settle()')
      if (after !== before) bad.push(`${name}: the layout moved between pictures (${before} to ${after})`)
      const got = await js(`compare(${pictures.join(',')}, ${pct})`)
      if (new Set(got.map(([kind, part]) => kind + part)).size !== 8 * cards.length) bad.push(`${name}: missing corners or edges`)
      for (const [kind, part, share, count, spilt] of got) {
        checked++
        least = Math.min(least, share)
        if (count < 5 || share < 0.95 || spilt > count / 20) bad.push(`${name}: ${kind}, ${part}: ${(share * 100).toFixed(1)} % of ${count} outline pixels free, ${spilt} changed by content`)
      }
    }
  }
} catch (e) { bad.push(e.stack) } finally { await page?.close() }
for (const b of bad.slice(0, 40)) console.log('✖', b)
console.log(`${bad.length ? bad.length + ' failures' : 'ok'}: ${checked} corners and edges in ${browser}, monitor at ${monitor}, minimum visible ${(least * 100).toFixed(1)} %`)
process.exit(bad.length ? 1 : 0)
