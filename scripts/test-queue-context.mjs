#!/usr/bin/env node
// Exercise the page's reply handler and real WASM controls, with independent
// queues on two machines. Even a trip back to identical IDs ends a request.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { MESH, openPage, control } from './page.mjs'
import { bootstrapSnapshot, queueRequest } from '../apps/web/ui-web/events.js'

const wasm = readFileSync(process.argv[2] ?? 'apps/web/surface.wasm')
const fixture = JSON.parse(readFileSync(new URL('fixtures/corners.json', import.meta.url)))
const threads = ['main/alpha', 'extra'].map((id, i) => ({ id, project_id: 'alpha', kind: 'main', title: i ? 'Second chat' : 'Main', status: 'idle' }))
const agent = (handle, ids) => ({
  id: 'ag-' + handle, handle, title: handle, project_id: 'alpha', project_path: '/home/me/alpha',
  workspace_thread_id: 'main/alpha', status: 'running', task: 'x',
  message_queue: ids.map(id => ({ id, from_handle: 'user', to_handle: handle, body: 'Waiting ' + id, mode: 'queue', timestamp: 0 })),
})
function snapshot(thread, ids, project = 'alpha') {
  return {
    ...fixture, project_id: project, projects: [{ ...fixture.projects[0], id: project }],
    schedules: [], queue_thread_id: thread, subagents: [agent('eye', ids), agent('hand', [7, 8])],
    queue: ids.map(id => ({ ...fixture.queue[0], id, mode: 'queue', prompt: 'Waiting ' + id })),
  }
}
const legacy = snapshot('', [4, 5])
assert.equal(bootstrapSnapshot({ snapshot: legacy }, 'extra'), null)
assert.equal(bootstrapSnapshot({ thread_id: 'main/alpha', snapshot: legacy }, 'extra'), null)
assert.equal(bootstrapSnapshot({ thread_id: 'extra', snapshot: fixture }, 'extra').queue_thread_id, 'extra')
assert.equal(bootstrapSnapshot({ thread_id: 'extra', snapshot: snapshot('main/alpha', []) }, 'extra'), null)

const actions = [['Cancel (2)', 'cancel'], ['Merge (2)', 'merge'], ['Steer now with 2 selected', 'force-send']]
const answers = ['false 200', 'merged', '409', 'unreadable', 'timeout', 'lost']
const moves = ['agent', 'stay', 'chat', 'machine', 'project', 'back']
const all = 'Select all queued messages'
let count = 0
for (const linked of [true, false]) for (const target of ['agent', 'main', 'extra']) {
  for (const move of moves) for (const answer of answers) {
    const where = [linked ? 'linked' : 'local', target, move, answer].join(' / ')
    const p = await openPage(wasm, 1400, 960)
    const has = name => !!control(p.draw(), name)
    const epoch = () => p.exports.flesh_queue_epoch?.(p.handle)
    const changeMachine = remote => p.send('flesh_apply_mesh_snapshot', { ...MESH, active_machine_id: remote ? 'm2' : 'm1' })
    const drain = () => { while (p.read('flesh_pop_outbound')) {} }
    const load = snap => assert(p.send('flesh_apply_snapshot', snap), where)
    const openAgent = name => {
      if (!has(name)) p.press('Expand subagents')
      p.press(name)
    }
    let thread = target === 'extra' ? 'extra' : 'main/alpha'
    let who = target === 'agent' ? 'ag-eye' : ''
    let ids = [2, 3]
    let snap = snapshot(thread, ids)
    changeMachine(linked)
    load(snap)
    p.send('flesh_apply_threads', { threads })
    if (who) openAgent(/eye/)
    if (target === 'extra') { p.press(/Second chat/); load(snap) }
    drain()
    p.press(all)
    p.press('Merge (2)')
    const rpc = JSON.parse(p.read('flesh_pop_outbound'))
    const notices = []
    const request = queueRequest(rpc, epoch, req => p.send('flesh_merge_failed', req),
      (title, body) => notices.push(body || title))
    assert(request.current(), where)
    const reply = answer === 'merged' ? snapshot(thread, [2, 9]) : snap
    if (move === 'agent') {
      openAgent(/hand/)
      who = 'ag-hand'
      ids = [7, 8]
    } else if (move === 'chat') {
      thread = target === 'extra' ? 'main/alpha' : 'extra'
      p.press(thread === 'extra' ? /Second chat/ : /^Main/)
      who = ''
      ids = [10, 11]
      load(snap = snapshot(thread, ids))
    } else if (move === 'project') {
      ids = [12, 13]
      thread = 'main/beta'
      load(snap = snapshot(thread, ids, 'beta'))
    } else if (move === 'machine' || move === 'back') {
      changeMachine(!linked)
      assert(!has(all), where)
      if (move === 'back') changeMachine(linked)
      else ids = [20, 21]
      load(snap = snapshot(thread, ids))
    }
    drain()
    const freshSelection = move !== 'stay' && answer === '409'
    if (freshSelection) p.press('Select queued message')
    const ok = ['merged', 'false 200', 'unreadable'].includes(answer)
    const text = answer === 'unreadable' ? '{' : JSON.stringify(reply)
    const result = request.finish(ok, ok ? text : answer === '409' ? 'Cannot merge (409)' : undefined)
    const expected = { merged: 'merged', 'false 200': 'refused', unreadable: 'unknown' }[answer] ?? 'failed'
    assert.equal(result, move === 'stay' ? expected : 'stale', where)
    const notice = { '409': 'Cannot merge (409)', 'false 200': 'These messages cannot be merged.' }[answer]
    assert.deepEqual(notices, move === 'stay' && notice ? [notice] : [], where)
    assert.equal(request.current(), move === 'stay', where)
    if (result === 'stale') {
      assert.equal(p.send('flesh_merge_failed', { ...JSON.parse(rpc.body_json), refused: true }), 0, where)
    }
    if (result === 'merged') { ids = [2, 9]; load(snap = reply) }
    assert(!p.draw().runs.some(r => r.text.includes('Merging')), where)
    assert.equal(has('Cancel (2)'), result === 'refused', where)
    assert.equal(has('Cancel (1)'), freshSelection, where)
    if (freshSelection) p.press('Clear')
    assert(has(who ? 'Cancel queued message' : 'Remove queued message'), where)
    for (const [button, action] of actions) {
      if (!has('Cancel (2)')) p.press(all)
      p.press(button)
      const next = JSON.parse(p.read('flesh_pop_outbound'))
      const suffix = !who && thread === 'extra' ? '?thread=extra' : ''
      assert.equal(next.endpoint, '/api/' + (who ? 'agents' : 'agent') + '/queue/' + action + suffix, where)
      assert.equal(next.queue_epoch, epoch(), where)
      const body = JSON.parse(next.body_json)
      assert.deepEqual(body.ids, ids, where)
      assert.equal(body.target || '', who, where)
      if (action === 'merge') {
        if (move === 'back') {
          assert.equal(request.finish(false), 'stale', where)
          assert.equal(p.send('flesh_merge_failed', { ...body, queue_epoch: rpc.queue_epoch }), 0, where)
        }
        assert(p.send('flesh_merge_failed', { ...body, queue_epoch: next.queue_epoch }), where)
      }
      load(snap)
    }
    p.close()
    count++
  }
}
console.log('ok: ' + count + ' queue replies, selection and destinations for Cancel, Merge and Send Now')
