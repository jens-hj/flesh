#!/usr/bin/env node
// Delay the answer to a second merge. The page's next local number would be 2, a real row.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { A11Y_FLAG } from '../apps/web/ui-web/abi.js'
import { openPage } from './page.mjs'
const p = await openPage(readFileSync(process.argv[2] ?? 'apps/web/surface.wasm'), 1440, 900)
const fixture = JSON.parse(readFileSync(new URL('fixtures/corners.json', import.meta.url)))
const load = ids => p.send('flesh_apply_snapshot', { ...fixture, schedules: [], queue: ids.map(id => ({ ...fixture.queue[0], id, prompt: 'Waiting ' + id, mode: 'queue' })) })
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
p.send('flesh_merge_failed', '')
assert(!(buttons('Merge (2)')[0].flags & A11Y_FLAG.disabled))
p.press('Clear')
assert.equal(buttons(remove).length, 4)
merge(2)
load([2,7,8])
tap(buttons(remove)[2])
assert.equal(JSON.parse(JSON.parse(p.read('flesh_pop_outbound')).body_json).id, 8)
p.close()
console.log('ok: pending merge has no local action, failure restores rows, success uses server ID')
