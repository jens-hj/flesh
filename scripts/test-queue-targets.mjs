#!/usr/bin/env node
// Exercise the actual WASM hit test and outbound requests in logical window points.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { control, openPage } from './page.mjs'

const wasm = readFileSync(process.argv[2] ?? 'apps/web/surface.wasm')
const fixture = JSON.parse(readFileSync(new URL('fixtures/corners.json', import.meta.url)))
const all = 'Select all queued messages'
const fold = /^Fold queue/
const clear = 'Clear queue selection'
const ids = Array.from({ length: 120 }, (_, i) => i + 1)
const queue = ids.map(id => ({ ...fixture.queue[0], id, prompt: 'Waiting ' + id, mode: 'queue' }))
const points = [[.5,.5], [0,.5], [1,.5], [.5,0], [.5,1]]
let presses = 0

async function test(width, scale, paused) {
  const w = Math.floor(width / scale)
  const p = await openPage(wasm, w, 900 / scale)
  p.motion(false)
  const load = () => p.send('flesh_apply_snapshot', { ...fixture, schedules: [], queue, queue_paused: paused, is_running: true })
  load()
  p.send('flesh_radial_commit', 'glob_raw')
  const where = width + ' at ' + scale + ', paused=' + paused
  const get = name => {
    const b = control(p.draw(), name)
    assert(b, where + ' missing ' + name)
    return b.rect
  }
  function tap(name, [fx,fy], action = '') {
    const [x,y,b,h] = get(name)
    p.tap(x + 1 + fx * (b-2), y + 1 + fy * (h-2))
    const result = p.read('flesh_pop_outbound')
    const rpc = result && JSON.parse(result)
    const context = where + ' ' + name + ' at ' + fx + ',' + fy
    assert.equal(rpc && rpc.endpoint, action && '/api/agent/queue/' + action, context)
    if (action === 'promote' || action === 'remove') assert.equal(JSON.parse(rpc.body_json).id, 1, context)
    else if (action && action !== 'resume') assert.deepEqual(JSON.parse(rpc.body_json).ids, ids, context)
    assert(!p.read('flesh_pop_outbound'), context)
    presses++
  }
  const actions = [['Steer now with 120 selected','force-send'], ['Merge','merge'], ['Cancel (120)','cancel']]
  if (w >= 350) actions.push([clear,''])
  for (const point of points) {
    tap('Select queued message #1', point)
    tap('Deselect message #1', point)
    tap('Edit queued message', point)
    p.press('Cancel')
    for (const [button, route] of [['Remove queued message', 'remove'], ['Steer now', 'promote']]) {
      tap(button, point, route)
      load()
    }
    if (paused) { tap('Resume', point, 'resume'); load() }
    tap(fold, point)
    p.press(/^Expand queue/)
    tap(all, point)
    const box = get(all)
    // The centre of the visible checkmark, even when the hit target also includes text.
    if (point === points[0]) {
      p.tap(box[0] + 18, box[1] + box[3]/2)
      const unexpected = p.read('flesh_pop_outbound')
      assert.equal(unexpected && JSON.parse(unexpected).endpoint, '', where + ' checkmark')
      assert(!control(p.draw(), 'Merge'))
      tap(all, point)
    }
    const rects = [all, fold, ...actions.map(([name]) => name)].map(get)
    for (const [i,[x,y,b,h]] of rects.entries()) {
      assert(x >= 0 && x+b <= w+1 && b > 0 && h > 0, where)
      for (const [a,c,d,e] of rects.slice(i+1)) {
        assert(x+b <= a || a+d <= x || y+h <= c || c+e <= y, where + ' overlapping buttons')
      }
    }
    assert(box[2] >= 44 && box[3] >= 44)
    assert(p.draw().runs.some(r => r.text === '120/120'), where)
    tap(all, point)
    assert(!control(p.draw(), 'Merge'))
    for (const [name, action] of actions) {
      tap(all, point)
      tap(name, point, action)
      if (action === 'merge') p.send('flesh_merge_failed', 'failed')
      load()
    }
  }
  p.close()
}
for (const scale of [1.5, 1]) for (const width of [260, 320, 390, 525]) {
  for (const paused of [true, false]) await test(width, scale, paused)
}
console.log('ok: ' + presses + ' phone queue presses with disjoint targets and correct requests')
