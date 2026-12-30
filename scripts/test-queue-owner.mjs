#!/usr/bin/env node
// The snapshot and the selected chat can change at different times.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { openPage, control } from './page.mjs'
const wasm = readFileSync(process.argv[2] ?? new URL('../apps/web/surface.wasm', import.meta.url))
const fixture = JSON.parse(readFileSync(new URL('fixtures/corners.json', import.meta.url)))
const threads = ['main/alpha', 'extra'].map((id, i) => ({ id, project_id: 'alpha', kind: 'main', title: i ? 'Second chat' : 'Main', status: 'idle' }))
const p = await openPage(wasm, 1300, 860)
const active = () => p.read('flesh_active_thread_id')
const rows = () => !!control(p.draw(), /^Select queued message/)
const requests = () => {
  const paths = []
  for (let r; (r = p.read('flesh_pop_outbound'));) paths.push(JSON.parse(r).endpoint)
  return paths
}
p.send('flesh_apply_snapshot', fixture)
p.send('flesh_apply_threads', { threads })
p.press(/^Select queued message/)
p.hover(/Second chat/)
p.press('Pin thread')
assert(requests().includes('/api/threads/organize'))
for (const change of [{ pinned: true }, { settled: true }]) {
  p.send('flesh_apply_thread_single', { thread: { ...threads[1], ...change } })
  assert.equal(active(), 'main/alpha')
}
p.press('Cancel (1)')
assert(requests().includes('/api/agent/queue/cancel'))
p.press(/Second chat/)
assert.equal(active(), 'extra')
assert(!rows())
p.send('flesh_apply_snapshot', fixture)
assert(!rows())
p.send('flesh_apply_queue', { queue_thread_id: 'main/alpha', queue: fixture.queue })
assert(!rows())
p.send('flesh_apply_snapshot', { ...fixture, queue_thread_id: 'extra' })
assert(rows())
p.press(/^Select queued message/)
p.press('Cancel (1)')
assert(requests().includes('/api/agent/queue/cancel?thread=extra'))
p.close()
console.log('ok: pin and settle leave the destination alone, stale chat rows cannot be selected')
