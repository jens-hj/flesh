#!/usr/bin/env node
// node scripts/test-fleet.mjs [surface.wasm]
import { readFileSync } from 'node:fs'
import { ROLE } from '../apps/web/ui-web/abi.js'
import { boxes, openPage } from './page.mjs'
import { machines, openFleet, switchTab } from './fleet-fixture.mjs'

const wasm = readFileSync(process.argv[2] ?? new URL('../apps/web/surface.wasm', import.meta.url))
const snapshot = JSON.parse(readFileSync(new URL('fixtures/corners.json', import.meta.url)))
const widths = [360, 390, 430, 540, 640, 768, 779, 780, 800, 892, 1024, 1170, 1280, 1300, 1440, 1536, 1920, 2560]
const failures = new Map()
let frames = 0

function check(frame, width, where) {
  frames++
  const fail = why => { if (!failures.has(why)) failures.set(why, where) }
  const all = boxes(frame)
  const left = all.find(b => b.y === 0 && b.h < 160 && Math.abs(b.x+b.w-width) < 1)?.x ?? 0
  const contains = (a, b) => a.x <= b.x+1 && a.y <= b.y+1 && a.x+a.w >= b.x+b.w-1 && a.y+a.h >= b.y+b.h-1
  const overlaps = (a, b) => Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x) > 1 &&
    Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y) > 1
  const name = r => r.text?.slice(0,20) ?? [r.x,r.y,r.w,r.h].map(Math.round).join(',')
  const controls = frame.controls.filter(c => [ROLE.button, ROLE.textField, ROLE.switch].includes(c.role) && c.rect[0] >= left-1)
  for (const { rect: [x,y,w,h], name, value } of controls) {
    const min = width < 780 ? 44 : 24
    if (x < 0 || x+w > width+1 || w < min-1 || h < min-1) fail('clipped or small control ' + (name || value).slice(0,20))
  }
  const items = all.filter(a => a.x >= left-1 && a.r[0] >= 3)
  for (const [i,a] of items.entries()) {
    if (a.x < 0 || a.x+a.w > width+1) fail('outside window ' + name(a))
    for (const b of items.slice(0,i)) {
      // The draggable link handle intentionally straddles the right edge of a map card.
      if (a.w === 26 && a.h === 26 && b.h === 128 && Math.abs(a.x+13-b.x-b.w) < 1) continue
      if (overlaps(a,b) && !contains(b,a) && !contains(a,b)) fail('overlapping boxes ' + name(a) + ' / ' + name(b))
    }
  }
  const runs = frame.runs.filter(r => r.x >= left-1 && r.text.trim())
  const painted = []
  for (const r of runs) {
    const [x,,w] = r.bounds
    const right = w > 0 ? Math.min(x+w,width) : width
    // A tall button uses its hit area for the caption too. An ordinary text
    // run this tall reserves several lines even though the renderer paints one.
    if (r.h > r.size * 2 && !controls.some(c => c.role === ROLE.button && (c.name || c.value) === r.text))
      fail('single line given wrapping height ' + name(r))
    if (r.x+r.w > right+1 && !r.cut) fail('clipped text ' + name(r))
    const ink = { ...r, w: Math.min(r.w,right-r.x) }
    for (const b of items) {
      if (overlaps(ink,b) && !contains(b,ink)) fail('text over box ' + name(r) + ' / ' + name(b))
    }
    for (const other of painted) {
      if (overlaps(ink,other)) fail('overlapping text ' + name(r) + ' / ' + name(other))
    }
    painted.push(ink)
  }
  if (!runs.some(r => r.text.startsWith('Machine-0'))) fail('no machine names')
  if (!controls.some(c => c.name === 'Revoke')) fail('missing machine actions')
  if (width >= 780 && where.endsWith(' Map') && !runs.some(r => r.text === 'Supervised')) fail('missing access editor')
  if (!runs.some(r => /offline/i.test(r.text))) fail('missing offline badge')
}

for (const scale of [0.75, 1, 1.5]) {
  for (const pixels of widths) {
    // Same conversion as host.resize and the 1/16 point event ABI. The tall
    // viewport brings the controls at the bottom of the scroll area into view.
    const width = Math.round(pixels / scale * 16) / 16
    const page = await openPage(wasm, width, 4000)
    try {
      openFleet(page, snapshot)
      for (const tab of ['Map','List']) check(switchTab(page,tab),width,`${pixels} @ ${scale} ${tab}`)
      if (pixels === 360 || pixels === 1300) {
        page.press('+ Pair')
        page.press('Expand advanced diagnostics')
        const expanded = page.draw()
        if (!expanded.runs.some(r => r.text === 'Link Peers Together')) throw Error('Advanced did not open')
        check(expanded, width, `${pixels} @ ${scale} expanded`)
        page.press('Hide Pair')
      }
      if (width >= 780) {
        page.send('flesh_apply_mesh_snapshot', machines(3,false))
        check(switchTab(page,'Map'),width,`${pixels} @ ${scale} Map without links`)
      }
    } catch (error) {
      failures.set(error.message, `${pixels} @ ${scale}`)
    } finally { page.close() }
  }
}
for (const [failure,where] of [...failures].slice(0,24)) console.error(where, failure)
console.log(`${frames} Fleet layouts, ${failures.size} issues`)
if (failures.size) process.exitCode = 1
