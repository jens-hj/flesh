#!/usr/bin/env node
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { openRig, until, sleep } from './drafts-rig.mjs'
const port = 22000 + Math.floor(Math.random() * 14000)
const rig = await openRig({ daemon: resolve(process.argv[2]), web: resolve(process.env.TEST_WEB || 'apps/web'), port })
try {
  const m = await rig.machine('desk', port)
  await m.api('/api/threads/create', { project_id: 'alpha', title: 'Second chat' })
  for (const prompt of ['stay busy', 'original']) {
    await m.api('/api/agent/prompt', { prompt, mode: 'queue', agent: 'claude' })
    if (prompt === 'stay busy') assert(await until(() => m.turns().length))
  }
  const a = await rig.device(m)
  await a.type('first draft')
  await a.press('Edit queued message')
  assert(await a.shows('original'))
  await a.clear()
  await a.type('recovered')
  await a.js(`(() => {
    const send = window.fetch
    window.fetch = (url, opts) => String(url).includes('/queue/edit') ? new Promise(resolve => {
      window.finishEdit = async () => { const r = await send(url, opts); resolve(r); return r.status }
    }) : send(url, opts)
  })()`)
  await a.send()
  assert(await until(() => a.js('!!window.finishEdit')))
  await a.press('Second chat')
  assert(await a.shows(''))
  await a.type('second draft')
  const ids = (await m.api('/api/workspace')).queue.map(q => q.id)
  await m.api('/api/agent/queue/cancel', { ids })
  assert.equal(await a.js('finishEdit()'), 409)
  await sleep(400) // Allow the response to reach the draft and the next paint.
  assert.equal(await a.text(), 'second draft')
  assert(!await a.js("document.getElementById('flesh-toasts').textContent.includes('input box')"))
  await a.press('^Main')
  assert(await a.shows(/recovered[\s\S]*first draft/), 'missing original edit or draft')
  console.log('ok: a late edit refusal restores only the originating draft')
} finally { await rig.stop() }
