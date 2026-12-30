#!/usr/bin/env node
// node scripts/test-queue-ids.mjs <daemon> [v0.3.2 daemon]. Only the rig's fake CLI and projects.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { resolve } from 'node:path'
import { AGENT, openRig, until } from './drafts-rig.mjs'

const daemon = resolve(process.argv[2]), old = process.argv[3] && resolve(process.argv[3])
const port = 22000 + Math.floor(Math.random() * 14000)
// The fake CLI also receives the earlier turns. Only block on the current request.
const agent = AGENT.replace("text.includes('stay busy')", "text.trim().split('\\n').at(-1) === 'stay busy'")
const rig = await openRig({ daemon, agent, web: resolve('apps/web'), port, browser: false })
try {
  const m = await rig.machine('desk', port, 'alpha', '', { binary: old || daemon })
  const id = (await m.api('/api/threads/create', { project_id: 'alpha', title: 'Second chat' })).thread.id
  const query = '?thread=' + id
  const post = async (path, body, expected = 200) => {
    const reply = await m.api('/api/agent/' + path + query, body)
    assert.equal(reply.status_code, expected, path)
  }
  const add = prompt => post('prompt', { prompt, mode: 'queue', agent: 'claude' })
  const rows = async () => (await m.api('/api/bootstrap' + query)).snapshot.queue
  const ids = async () => (await rows()).map(m => m.id)
  const texts = async () => (await rows()).map(m => m.prompt)
  const restart = async binary => {
    const turns = m.turns().length
    await m.stop()
    await m.start({ binary })
    assert(await until(() => m.turns().length > turns && m.turns().at(-1).trim().split('\n').at(-1) === 'stay busy'), 'next test blocker did not start')
  }
  await add('stay busy')
  assert(await until(() => m.turns().length))
  await add('stay busy')
  await add('A'); await add('B')
  await post('queue/merge', { ids: (await ids()).slice(1) })
  await add('C'); await add('D')
  const before = await ids()
  assert.equal(before[1] === before[3], !!old)
  await restart(daemon)
  assert.deepEqual(await texts(), ['A\n\nB', 'C', 'D'])
  const repaired = await ids()
  assert.equal(new Set(repaired).size, 3)
  if (old) assert(repaired[0] > Math.max(...before) && repaired[2] > Math.max(...before))
  // An extra chat normally stamps every row with its project. Seed one
  // mismatched row in this rig's database to exercise a refusal with valid IDs.
  const db = new DatabaseSync(resolve(m.home, '.config/flesh/db/flesh.db'))
  try {
    const change = db.prepare(`UPDATE queue_items SET message_json=json_set(message_json,'$.project_id',?)
      WHERE thread_id=? AND state='queued' AND json_extract(message_json,'$.id')=?`)
    assert.equal(change.run('beta', id, repaired[1]).changes, 1)
    await post('queue/merge', { ids: repaired.slice(0, 2) }, 409)
    assert.deepEqual(await ids(), repaired)
    assert.deepEqual(await texts(), ['A\n\nB', 'C', 'D'])
    assert.equal(change.run('alpha', id, repaired[1]).changes, 1)
  } finally { db.close() }
  await post('queue/merge', { ids: repaired.slice(0, 2) })
  await add('E'); await add('F')
  const [abc, d, e, f] = await ids()
  assert(abc > Math.max(...repaired) && abc < e && e < f)
  for (const action of ['merge', 'cancel', 'force-send', 'reorder']) {
    for (const bad of [[abc, d, d], [abc, d, f + 99]]) {
      await post('queue/' + action, { ids: bad }, 409)
      assert.deepEqual(await ids(), [abc, d, e, f])
    }
  }
  await post('queue/merge', { ids: [d, abc] })
  const [joined] = await ids()
  await post('queue/edit', { id: e, prompt: 'edited' })
  await post('queue/cancel', { ids: [f] })
  await post('queue/reorder', { ids: [e, joined] })
  assert.deepEqual(await texts(), ['edited', 'D\n\nA\n\nB\n\nC'])
  await post('queue/cancel', { ids: [joined, e] })
  await add('stay busy'); await add('last')
  assert((await ids())[0] > joined)
  const stale = (await ids())[1]
  await restart(daemon)
  await post('queue/cancel', { ids: [stale] }, 409)
  assert.deepEqual(await texts(), ['last'])
  await add('next')
  assert((await ids())[1] > (await ids())[0])
  console.log('ok: stable ids, repair, restart, merge, edit, cancel, reorder and invalid batches')

  if (old) {
    await post('queue/cancel', { ids: await ids() })
    await add('stay busy'); await add('kept')
    await restart(old)
    assert.deepEqual(await texts(), ['kept'])
    await post('queue/cancel', { ids: await ids() })
    await add('stay busy'); await add('survivor'); await add('deleted')
    const legacy = (await ids()).at(-1)
    await post('queue/cancel', { ids: [legacy] })
    await restart(daemon)
    await add('replacement')
    await post('queue/cancel', { ids: [legacy] }, 409)
    assert.deepEqual(await texts(), ['survivor', 'replacement'])
    console.log('ok: v0.3.2 reopens the queue and stale IDs are refused after upgrade')
  }
  // Two real local agents on the same project still have distinct authority.
  const garden = await rig.machine('garden', port + 3)
  await garden.api('/api/agent/prompt', { prompt: 'stay busy', agent: 'claude', mode: 'queue' })
  assert(await until(() => garden.turns().length))
  for (const name of ['ash', 'elm']) {
    const snap = await garden.api('/api/agents/spawn', { name, harness: 'claude', task: 'stay busy' })
    const from_id = snap.subagents.find(a => a.handle === name).id
    const sent = await garden.api('/api/agents/message', { from_id, target: '@workspace', message: name, mode: 'queue' })
    assert.equal(sent.status_code, 200)
  }
  const both = (await garden.api('/api/workspace')).queue
  assert.equal(both.length, 2)
  assert.notEqual(both[0].from_id, both[1].from_id)
  for (const path of ['agent','agents']) {
    const res = await garden.api('/api/' + path + '/queue/merge', { target: '@workspace', ids: both.map(q => q.id) })
    assert.equal(res.status_code, 409)
    assert.deepEqual((await garden.api('/api/workspace')).queue, both)
  }
  console.log('ok: two local senders stay separate')

  const desk = await rig.machine('main', port + 1)
  const prompt = text => desk.api('/api/agent/prompt', { prompt: text, agent: 'claude', mode: 'queue' })
  await prompt('stay busy')
  assert(await until(() => desk.turns().length))
  await prompt('alpha row')
  const path = resolve(desk.home, 'beta')
  mkdirSync(path)
  await desk.api('/api/projects/open', { path })
  await prompt('beta row')
  const paused = await desk.api('/api/agent/cancel', {})
  assert(paused.queue_paused)
  assert.deepEqual(paused.queue.map(q => q.project_id), ['alpha', 'beta'])
  const pair = { ids: paused.queue.map(q => q.id) }
  const route = '/api/agent/queue/merge'
  const refused = await desk.api(route, pair)
  assert.equal(refused.status_code, 409)
  assert.equal(refused.error, 'These messages cannot be merged.')
  const tool = async (target, ids) => {
    const { result } = await desk.api('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'flesh_merge_agent_queue', arguments: { target, ids } } })
    assert.equal(result.isError, true)
    return result.content[0].text
  }
  assert.equal(await tool('@workspace', pair.ids), refused.error)
  assert.equal((await desk.api('/api/agents/queue/merge', { target: '@workspace', ...pair })).status_code, 409)

  const peer = await rig.machine('peer', port + 2)
  await peer.api('/api/mesh/join', { uri: (await desk.api('/api/mesh/invite', {})).active_invite_uri })
  const from_id = (await peer.api('/api/mesh/status')).local.machine_id
  const to_id = (await desk.api('/api/mesh/status')).local.machine_id
  await desk.api('/api/mesh/link', { from_id, to_id, access: 'Full access' })
  assert(await until(async () => (await peer.api('/api/mesh/status')).links.some(l => l.to_id === to_id && l.access === 'Full access')))
  await peer.api('/api/mesh/select', { machine_id: to_id })
  const reply = await fetch(peer.url + route, { method: 'POST', body: JSON.stringify(pair),
    headers: { Authorization: 'Bearer ' + peer.owner, 'Content-Type': 'application/json', 'X-Flesh-Proxy': '1' } })
  assert.equal(reply.status, 409)
  assert.equal((await reply.json()).error, refused.error)
  assert.deepEqual((await desk.api('/api/workspace')).queue, paused.queue)
  assert.equal((await desk.api('/api/agent/queue/cancel', pair)).status_code, 200)

  // A single agent belongs to one project. Its private replies also cannot be merged.
  const target = '@helper'
  const helper = async () => (await desk.api('/api/workspace')).subagents.find(a => a.handle === 'helper')
  await desk.api('/api/agents/spawn', { name: 'helper', harness: 'claude', task: 'stay busy' })
  assert(await until(async () => (await helper())?.status === 'running'))
  for (const message of ['one', 'two']) {
    await desk.api('/api/agents/message', { target, message, mode: 'queue', private_delivery: message === 'two' })
  }
  const waiting = (await helper()).message_queue
  assert.equal(waiting.length, 2)
  const batch = { target, ids: waiting.map(q => q.id) }
  assert.equal((await desk.api('/api/agents/queue/merge', batch)).status_code, 409)
  await tool(target, batch.ids)
  assert.deepEqual((await helper()).message_queue, waiting)
  assert.equal((await desk.api('/api/agents/queue/cancel', batch)).status_code, 200)
  console.log('ok: refused merges preserve main, extra and agent queues, including MCP and linked machines')
} finally { await rig.stop() }
