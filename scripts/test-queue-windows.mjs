#!/usr/bin/env node
// node scripts/test-queue-windows.mjs <daemon>. Only the rig's fake CLI and projects.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { openRig, until, sleep } from './drafts-rig.mjs'

const daemon = resolve(process.argv[2])
const port = 22000 + Math.floor(Math.random() * 14000)
const rig = await openRig({ daemon, web: resolve('apps/web'), port, browser: process.env.BROWSER_BIN || 'chromium' })
try {
  const m = await rig.machine('desk', port, 'alpha')
  await m.api('/api/threads/create', { project_id: 'alpha', title: 'Second chat' })
  for (const prompt of ['stay busy', 'first', 'second']) {
    await m.api('/api/agent/prompt', { prompt, mode: 'queue', agent: 'claude' })
    if (prompt === 'stay busy') assert(await until(() => m.turns().length))
  }
  const ids = async () => (await m.api('/api/bootstrap')).snapshot.queue.map(row => row.id)
  assert.equal((await ids()).length, 2)
  const a = await rig.device(m), b = await rig.device(m)
  assert(await until(() => a.find('Select queued message')))
  await a.press('Select queued message')
  await b.press('Select queued message')
  await b.press('Cancel .1.')
  assert(await until(async () => (await ids()).length === 1))
  assert(await until(async () => !await a.find('Cancel .1.')), 'stale selection in first window')
  await a.press('Select queued message')
  const extra = await until(() => a.find('Second chat'))
  await a.move(extra.x, extra.y)
  await a.press('Pin thread')
  await sleep(600)
  await a.press('Cancel .1.')
  assert(await until(async () => !(await ids()).length), 'pin redirected cancel')
  console.log('ok: two windows and pinning another thread')
} finally { await rig.stop() }
