#!/usr/bin/env node
// Delay the answer to a second merge. The page's next local number would be 2, a real row.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { A11Y_FLAG } from '../apps/web/ui-web/abi.js'
import { mergeOutcome } from '../apps/web/ui-web/events.js'
import { openPage } from './page.mjs'
const original = [{ id: 4 }, { id: 3 }, { id: 2 }, { id: 1 }]
for (const target of ['', 'helper']) {
  const request = { ids: [1, 3], target }
  const reply = rows => JSON.stringify(target
    ? { queue: original, subagents: [{ id: 'other', message_queue: original }, { id: target, message_queue: rows }] }
    : { queue: rows })
  assert.equal(mergeOutcome(request, reply(original)), 'refused')
  assert.equal(mergeOutcome(request, reply(original.slice(1, 3))), 'merged', 'one old ID may survive')
  assert.equal(mergeOutcome(request, reply(undefined)), 'unknown')
  assert.equal(mergeOutcome(request, '{"thread":{"id":"extra"}}'), 'unknown')
  assert.equal(mergeOutcome(request, 'bad json'), 'unknown')
}
const p = await openPage(readFileSync(process.argv[2] ?? 'apps/web/surface.wasm'), 1440, 900)
const fixture = JSON.parse(readFileSync(new URL('fixtures/corners.json', import.meta.url)))
const load = (ids, paused = false) => p.send('flesh_apply_snapshot', { ...fixture, schedules: [], queue_paused: paused, queue: ids.map(id => ({ ...fixture.queue[0], id, prompt: 'Waiting ' + id, mode: 'queue' })) })
const buttons = name => p.draw().controls.filter(c => c.name === name || c.value === name).sort((a,b) => a.rect[1] - b.rect[1])
function tap({rect:[x,y,w,h]}) { p.tap(x+w/2, y+h/2) }
function merge(index) {
  tap(buttons('Select queued message')[index])
  tap(buttons('Select queued message')[index])
  assert(!(buttons('Merge (2)')[0].flags & A11Y_FLAG.disabled))
  p.press('Merge (2)')
  const req = JSON.parse(p.read('flesh_pop_outbound'))
  assert.match(req.endpoint, /queue\/merge/)
}
load([2,3,4,5,6])
merge(1)
load([2,7,5,6])
merge(2)
const remove = 'Remove queued message'
if (buttons(remove)[2]) tap(buttons(remove)[2])
assert.equal(p.read('flesh_pop_outbound'), '', 'unexpected request while merge is pending')
assert(p.draw().runs.some(r => r.text.includes('Merging')))
// The other two rows remain selectable, but a second merge cannot start yet.
tap(buttons('Select queued message')[0])
tap(buttons('Select queued message')[0])
assert(buttons('Merge (2)')[0].flags & A11Y_FLAG.disabled, 'second merge must be disabled')
p.press('Merge (2)')
assert.equal(p.read('flesh_pop_outbound'), '')
assert.equal(p.send('flesh_merge_failed', { ids: [3, 4], refused: true }), 0, 'late reply released another merge')
assert(buttons('Merge (2)')[0].flags & A11Y_FLAG.disabled)
p.send('flesh_merge_failed', { ids: [5, 6], refused: true })
assert(!(buttons('Merge (2)')[0].flags & A11Y_FLAG.disabled))
p.press('Clear')
assert.equal(buttons(remove).length, 4)
merge(2)
load([2,7,8])
tap(buttons(remove)[2])
assert.equal(JSON.parse(JSON.parse(p.read('flesh_pop_outbound')).body_json).id, 8)
// A+C refused, B+D selected meanwhile. A later reorder must keep B+D, in that order.
load([1, 2, 3, 4], true)
tap(buttons('Select queued message')[0])
tap(buttons('Select queued message')[1])
p.press('Merge (2)')
const pair = () => JSON.parse(JSON.parse(p.read('flesh_pop_outbound')).body_json).ids
assert.deepEqual(pair(), [1, 3])
tap(buttons('Select queued message')[0])
tap(buttons('Select queued message')[0])
p.send('flesh_merge_failed', { ids: [1, 3], refused: true })
load([4, 3, 2, 1], true)
assert.equal(buttons(remove).length, 4)
p.press('Merge (2)')
assert.deepEqual(pair(), [2, 4])
p.close()
console.log('ok: pending merge has no local action, failure restores rows, success uses server ID')
