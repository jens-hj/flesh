#!/usr/bin/env node
// Exercise a refresh between the two halves of a gesture, without a daemon.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { EV } from '../apps/web/ui-web/abi.js'
import { openPage, control } from './page.mjs'

const wasm = readFileSync(process.argv[2] ?? new URL('../apps/web/surface.wasm', import.meta.url))
const fixture = JSON.parse(readFileSync(new URL('fixtures/corners.json', import.meta.url)))
const all = 'Select all queued messages'
const item = 'Select queued message'
const failures = []
const check = (ok, name) => { if (!ok) failures.push(name) }
const rows = n => Array.from({ length: n }, (_, i) => ({ ...fixture.queue[0], mode: 'queue', id: i + 1, prompt: 'Waiting ' + (i + 1) }))
async function open(queue, phone = false) {
  const page = await openPage(wasm, phone ? 260 : 1440, phone ? 600 : 900)
  page.send('flesh_apply_snapshot', { ...fixture, schedules: [], queue, queue_paused: phone, is_running: true })
  page.send('flesh_radial_commit', 'glob_raw')
  return page
}
function pressAcross(page, name, queue) {
  const [x, y, w, h] = control(page.draw(), name).rect
  const at = [x + w / 2, y + h / 2]
  page.event(EV.move, 0, ...at)
  page.event(EV.down, 0, ...at)
  page.send('flesh_apply_queue', { queue, is_running: true })
  page.draw()
  page.event(EV.up, 0, ...at)
}
{
  const p = await open(rows(12))
  p.press(all)
  assert(control(p.draw(), 'Cancel (12)'))
  pressAcross(p, all, rows(13))
  check(control(p.draw(), 'Cancel (12)'), 'release selected the new arrival')
  p.close()
}
{
  const p = await open(rows(3))
  pressAcross(p, item, rows(4).slice(1))
  check(!control(p.draw(), 'Cancel (1)'), 'release selected a replacement row')
  p.close()
}
{
  const queue = rows(3), p = await open(queue)
  p.press(item)
  const { x, y } = p.draw().runs.find(r => r.text === 'Waiting 2')
  const right = 1 << 16
  p.event(EV.move, 0, x + 5, y + 5)
  p.event(EV.down, right, x + 5, y + 5)
  assert.equal(JSON.parse(p.read('flesh_get_radial_state')).title, 'Queue #2')
  p.send('flesh_apply_queue', { queue: [{ ...queue[1], mode: 'steer' }, queue[0], queue[2]], is_running: true })
  p.draw()
  check(!p.read('flesh_get_radial_state'), 'menu stayed open for a steering message')
  p.send('flesh_radial_commit', 'q_select')
  p.event(EV.up, right, x + 5, y + 5)
  check(control(p.draw(), 'Cancel (1)'), 'stale menu selected a steering message')
  p.close()
}
{
  // 390 x 900 at 150% interface size
  const p = await open(rows(120), true)
  check(p.draw().runs.some(r => r.text === '120 paused'), 'paused count truncated')
  p.press(all)
  check(p.draw().runs.some(r => r.text === '120/120'), 'selected ratio missing')
  p.close()
}
assert.deepEqual(failures, [])
console.log('ok: queue presses, stale menu and paused phone counts')
