#!/usr/bin/env node
// Pass the current daemon and a real 0.3.2 binary. Delay reads but leave their contents intact.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { openRig, until, sleep } from './drafts-rig.mjs'
const port = 22000 + Math.floor(Math.random() * 14000)
const rig = await openRig({ daemon: resolve(process.argv[2]), web: resolve(process.env.TEST_WEB || 'apps/web'), port })
try {
  const desk = await rig.machine('desk', port)
  const host = await rig.machine('bench', port + 1, 'alpha', '', { binary: resolve(process.argv[3]) })
  const tid = (await host.api('/api/threads/create', { project_id: 'alpha', title: 'Second chat' })).thread.id
  for (const [query, n] of [['', 2], ['?thread=' + tid, 4]]) {
    const turns = host.turns().length
    for (let i = 0; i <= n; i++) {
      const prompt = i ? 'waiting ' + n + '-' + i : 'stay busy ' + n
      await host.api('/api/agent/prompt' + query, { prompt, mode: 'queue', agent: 'claude' })
      if (!i) assert(await until(() => host.turns().length > turns))
    }
    assert.equal((await host.api('/api/bootstrap' + query)).snapshot.queue.length, n)
  }
  const from_id = (await desk.api('/api/mesh/status')).local.machine_id
  const to_id = (await host.api('/api/mesh/status')).local.machine_id
  const link = access => host.api('/api/mesh/link', { from_id, to_id, access })
  await desk.api('/api/mesh/join', { uri: (await host.api('/api/mesh/invite', {})).active_invite_uri })
  await link('Full access')
  assert(await until(async () => (await desk.api('/api/mesh/status')).links.some(l => l.to_id === to_id && l.access === 'Full access')))
  await desk.api('/api/mesh/check', { machine_id: to_id })
  await desk.api('/api/mesh/select', { machine_id: to_id })
  const a = await rig.device(desk)
  const rows = () => a.js(`[...document.querySelectorAll('#access button, #access-overlay button')].filter(b =>
    [b.ariaLabel,b.getAttribute('aria-description'),b.textContent].join(' ').includes('Select queued message')).length`)
  const shows = n => until(async () => await rows() === n, 3000)
  assert(await shows(2), 'main queue missing')
  await a.press('Second chat')
  assert(await shows(4), 'extra queue missing')
  await a.js(`(async () => {
    const send = window.fetch
    window.fetch = async (url, opts) => {
      const path = new URL(url).pathname
      if (path === '/api/workspace' || path === '/api/bootstrap') {
        if (window.delay) await new Promise(resolve => setTimeout(resolve, 450))
        const res = await send(url, opts)
        return res
      }
      return send(url, opts)
    }
  })()`)
  for (const [first, second, n] of [['^Main', 'Second chat', 4], ['Second chat', '^Main', 2]]) {
    if (n === 2) { await a.press('^Main'); assert(await shows(2)) }
    for (let i = 0; i < 6; i++) {
      await a.js('window.delay = true')
      await a.press(first); await a.press(second)
      await a.js('window.delay = false')
      assert(await shows(n), 'missing rows after return to ' + second)
    }
  }
  console.log('ok: 12 fast returns preserve main and extra queues on v0.3.2')
  // Refuse the first delivery to WASM. The next identical poll still needs to apply.
  await a.js(`(() => {
    const original = window.__fleshWasm
    window.__fleshWasm = { ...original, exports: { ...original.exports, flesh_apply_snapshot() {
      window.__fleshWasm = original
      window.dropped = true
      return 0
    } } }
  })()`)
  await a.press('Second chat')
  assert(await until(() => a.js('window.dropped')))
  assert(await shows(4), 'a rejected snapshot was remembered as applied')
} finally { await rig.stop() }
