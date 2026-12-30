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
  // Hold a real HTTP error until the other chat is open. Its old-style
  // bootstrap names the chat only on the envelope, with three waiting rows.
  await a.js(`(async () => {
    const fetch = window.fetch, snap = await (await window.__fleshApiFetch('/api/workspace')).json()
    const desk = (await (await window.__fleshApiFetch('/api/mesh/status')).json()).local.machine_id
    window.fetch = async (url, opts) => {
      const path = new URL(url)
      if (path.pathname.endsWith('/queue/merge')) return new Promise(resolve => {
        window.refuse = () => resolve(Response.json({ message: 'Late refusal' }, { status: 409 }))
      })
      // This fixture serves the simulated peer from the local test daemon.
      if (opts.headers?.get?.('X-Flesh-Machine') === 'peer') opts.headers.set('X-Flesh-Machine', desk)
      const res = await fetch(url, opts)
      if (path.pathname === '/api/mesh/status' && window.scoped) {
        const m = await res.json()
        const link = { from_id: m.local.machine_id, to_id: 'peer', transport: 'test',
          access: window.limited ? 'Read-only' : 'Full access' }
        window.readOnly = !!window.limited
        return Response.json({ ...m, active_machine_id: 'peer', links: [link] })
      }
      if (path.pathname !== '/api/bootstrap' || !path.searchParams.get('thread') || path.searchParams.get('thread').startsWith('main/')) return res
      const boot = await res.json()
      delete boot.snapshot.queue_thread_id
      boot.snapshot.queue = window.readOnly ? snap.queue.map(row => ({ ...row, prompt: '' }))
        : [11, 12, 13].map(id => ({ ...snap.queue[0], id }))
      window.scoped = true
      if (opts.headers.get('X-Flesh-Proxy') === '1') window.polledPeer = true
      return Response.json(boot)
    }
  })()`)
  await a.press('Select all queued messages')
  await a.press('Merge .2.')
  assert(await until(() => a.js('!!window.refuse')))
  await a.press('Second chat')
  await a.js('window.refuse()')
  assert(await until(() => a.js('window.scoped')))
  const lateNotice = await a.js(`document.getElementById('flesh-toasts').textContent.includes('Late refusal')`)
  const threeRows = () => a.js(`[...document.querySelectorAll('#access button, #access-overlay button')].filter(b =>
    [b.ariaLabel, b.getAttribute('aria-description'), b.textContent].join(' ').includes('Select queued message')).length === 3`)
  const extraRows = !!await until(threeRows, 2000)
  assert.deepEqual({ lateNotice, extraRows }, { lateNotice: false, extraRows: true })
  assert(await until(() => a.js('window.polledPeer')), 'no scoped request to the selected peer')
  assert(await until(threeRows))
  console.log('ok: late 409 stays silent and a scoped legacy bootstrap shows the extra queue')
  // A restricted peer echoes the requested thread but redacts the main queue.
  await a.js('window.limited = true')
  assert(await until(() => a.js('window.readOnly')))
  assert(await until(async () => !await a.find('Select queued message'), 4000), 'main rows in a restricted extra chat')
  console.log('ok: a restricted peer cannot put main rows in an extra chat')
  await a.open()
  // A 0.3.2 peer answers a refused merge with 200 and the original snapshot.
  await a.js(`(async () => {
    const fetch = window.fetch, snap = await (await window.__fleshApiFetch('/api/workspace')).json()
    window.mergeCount = 0
    window.fetch = (url, opts) => {
      if (!String(url).includes('/queue/merge')) return fetch(url, opts)
      window.mergeCount++
      return Promise.resolve(Response.json(snap))
    }
    window.restoreFetch = () => { window.fetch = fetch }
  })()`)
  await a.press('Select all queued messages')
  await a.press('Merge .2.')
  const refused = `document.getElementById('flesh-toasts').textContent.includes('These messages cannot be merged.')`
  assert(await until(() => a.find('Remove queued message'), 3000), 'old daemon left the rows locked')
  assert(await a.find('Merge .2.'), 'lost the selection')
  assert(await a.js(refused))
  assert(!await b.js(refused))
  assert.equal(await a.js('window.mergeCount'), 1)
  await a.js('window.restoreFetch()')
  await a.press('Clear$')
  console.log('ok: legacy 200 refusal releases the rows and keeps the selection in the requesting window')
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
  assert(await a.js(refused), 'missing refusal in the originating chat')
  assert.deepEqual((await m.api('/api/workspace')).queue, paused.queue)
  await a.press('Select all queued messages')
  await a.press('Cancel .2.')
  assert(await until(async () => !(await ids()).length), 'refused rows still locked')
  console.log('ok: timeout and mixed-project refusal release both rows')
  console.log('ok: two windows and pinning another thread')
} finally { await rig.stop() }
