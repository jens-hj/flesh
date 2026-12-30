#!/usr/bin/env node
// node scripts/test-queue-ids.mjs <daemon> [v0.3.2 daemon]. Only the rig's fake CLI and projects.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { openRig, until } from './drafts-rig.mjs'

const daemon = resolve(process.argv[2]), old = process.argv[3] && resolve(process.argv[3])
const port = 22000 + Math.floor(Math.random() * 14000)
const rig = await openRig({ daemon, web: resolve('apps/web'), port, browser: false })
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
    assert(await until(() => m.turns().length > turns), 'next test blocker did not start')
  }
  await add('stay busy')
  assert(await until(() => m.turns().length))
  await add('stay busy after restart')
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
  await add('stay busy again'); await add('last')
  assert((await ids())[0] > joined)
  await restart(daemon)
  assert.deepEqual(await texts(), ['last'])
  await add('next')
  assert((await ids())[1] > (await ids())[0])
  console.log('ok: stable ids, repair, restart, merge, edit, cancel, reorder and invalid batches')

  if (old) {
    await add('stay busy on downgrade'); await add('kept')
    await restart(old)
    assert.deepEqual(await texts(), ['kept'])
    console.log('ok: v0.3.2 reopens the queue')
  }
} finally { await rig.stop() }
