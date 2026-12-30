#!/usr/bin/env node
// Two windows share a relay. Hold requests at the browser until window two switches machines.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { openRig, until } from './drafts-rig.mjs'

const port = 22000 + Math.floor(Math.random() * 14000)
const rig = await openRig({ daemon: resolve(process.argv[2]), web: resolve(process.env.TEST_WEB || 'apps/web'), port })
try {
  const local = await rig.machine('desk', port), peer = await rig.machine('bench', port + 1)
  await local.api('/api/mesh/join', { uri: (await peer.api('/api/mesh/invite', {})).active_invite_uri })
  const from_id = (await local.api('/api/mesh/status')).local.machine_id
  const to_id = (await peer.api('/api/mesh/status')).local.machine_id
  await peer.api('/api/mesh/link', { from_id, to_id, access: 'Full access' })
  assert(await until(async () => (await local.api('/api/mesh/status')).links.some(l => l.to_id === to_id && l.access === 'Full access')))
  for (const [m, name] of [[local, 'desk'], [peer, 'bench']]) {
    for (const prompt of ['stay busy', name + ' one', name + ' two']) {
      await m.api('/api/agent/prompt', { prompt, mode: 'queue', agent: 'claude' })
      if (prompt === 'stay busy') assert(await until(() => m.turns().length))
    }
    await m.api('/api/agent/cancel', {})
    assert(await until(async () => !(await m.api('/api/workspace')).is_running))
    await m.api('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'flesh_request_approval', arguments: { command: 'echo example' } } })
  }
  const state = async m => {
    const s = await m.api('/api/workspace')
    return { rows: s.queue.map(q => [q.id, q.prompt]), prompts: s.user_prompts.map(q => [q.id, q.status]),
      theme: s.settings.theme_mode, turns: m.turns().length, running: s.is_running }
  }
  const both = () => Promise.all([state(local), state(peer)])
  const before = await both(), ids = before[1].rows.map(r => r[0])
  assert.equal(ids.length, 2)
  assert.deepEqual(ids, before[0].rows.map(r => r[0]))
  assert.equal(before[0].prompts[0][1], 'pending')
  assert.deepEqual(before[0].prompts, before[1].prompts)
  await local.api('/api/mesh/select', { machine_id: to_id })
  const a = await rig.device(local), b = await rig.device(local)
  assert(await until(() => a.js(`window.__fleshDrafts.openKey().startsWith('${to_id}|')`)))
  await a.type('kept on bench')
  await a.press('Select all queued messages')
  const actions = [
    ['/api/agent/queue/merge', { ids }], ['/api/agent/queue/force-send', { ids }],
    ['/api/agent/queue/edit', { id: ids[0], prompt: 'edited' }], ['/api/agent/queue/reorder', { ids: [...ids].reverse() }],
    ['/api/agent/prompt', { prompt: 'new message', mode: 'queue', agent: 'claude' }],
    ['/api/prompts/approve', { prompt_id: before[0].prompts[0][0], decision: 'deny' }],
    ['/api/prompts/answer', { prompt_id: 'sample', answers: [] }], ['/api/agents/front', { target: 'sample' }],
    ['/api/agents'], ['/api/threads'],
    ['/api/settings', { theme_mode: before[0].theme === 'light' ? 'dark' : 'light' }],
    ['/api/workspace'], ['/api/drafts?thread=main/alpha'], ['/api/terminal/123/stream'],
    ['/api/attachments/upload', { name: 'test.txt', mime: 'text/plain', data_b64: 'YQ==' }],
  ]
  await a.js(`(() => {
    const send = window.fetch
    window.held = []
    window.fetch = (url, opts) => {
      if (new URL(url).pathname.endsWith('/queue/cancel')) window.cancelSeen = true
      return new Promise(resolve => held.push(async () => {
        const res = await send(url, opts)
        resolve(res)
        return [new URL(url).pathname, res.status]
      }))
    }
    for (const [path, body] of ${JSON.stringify(actions)}) window.__fleshApiFetch(path, body ?
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {})
    window.release = () => { window.fetch = send; return Promise.all(held.map(f => f())) }
  })()`)
  await a.press('Cancel .2.')
  assert(await until(() => a.js('window.cancelSeen')))
  assert.equal(await b.js(`window.__fleshApiFetch('/api/mesh/select', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({machine_id:'${from_id}'})}).then(r=>r.status)`), 200)
  const codes = await a.js('release()')
  assert.deepEqual(await both(), before)
  for (const [path] of [...actions, ['/api/agent/queue/cancel']]) {
    assert(codes.some(([url, code]) => url === path.split('?')[0] && code === 409), path)
  }
  assert(await until(() => a.js("window.__fleshDrafts.openKey().startsWith('|')")), 'stale window did not follow relay')
  assert(await a.shows(''))
  await local.api('/api/mesh/select', { machine_id: to_id })
  await a.open()
  assert(await a.shows('kept on bench'), 'lost the original draft')
  console.log('ok: stale window cannot read or change either machine, draft kept')
} finally { await rig.stop() }
