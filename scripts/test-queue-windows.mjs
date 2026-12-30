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
  // A lost response must release the rows through the page's own request timeout.
  await a.js(`(() => {
    const fetch = window.fetch, later = window.setTimeout
    window.setTimeout = (fn, ms, ...args) => later(fn, ms === 60000 ? 500 : ms, ...args)
    window.fetch = (url, opts) => {
      if (!String(url).includes('/queue/merge')) return fetch(url, opts)
      window.fetch = fetch
      window.setTimeout = later
      return new Promise((_, reject) => opts.signal.addEventListener('abort', () => {
        window.timedOut = true
        reject(opts.signal.reason)
      }))
    }
  })()`)
  await a.press('Select all queued messages')
  await a.press('Merge .2.')
  assert(await until(() => a.js('window.timedOut'), 3000))
  assert(await until(() => a.find('Remove queued message')))
  await a.press('Select all queued messages')
  await a.press('Clear$')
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
  // A real 409 on a paused mixed-project queue gives both rows back.
  const add = prompt => m.api('/api/agent/prompt', { prompt, mode: 'queue', agent: 'claude' })
  await add('alpha row')
  await m.api('/api/projects/open', { path: 'beta' })
  await add('beta row')
  const paused = await m.api('/api/agent/cancel', {})
  assert(paused.queue_paused)
  await a.open()
  await a.press('Select all queued messages')
  await a.press('Merge .2.')
  assert(await until(() => a.find('Remove queued message')))
  assert.deepEqual((await m.api('/api/workspace')).queue, paused.queue)
  await a.press('Select all queued messages')
  await a.press('Cancel .2.')
  assert(await until(async () => !(await ids()).length), 'refused rows still locked')
  console.log('ok: timeout and mixed-project refusal release both rows')
  console.log('ok: two windows and pinning another thread')
} finally { await rig.stop() }
