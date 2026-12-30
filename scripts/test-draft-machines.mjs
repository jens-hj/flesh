#!/usr/bin/env node
// node scripts/test-draft-machines.mjs <daemon> [remote|local|reload|use]
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { openRig, until, sleep } from './drafts-rig.mjs'

const warning = "document.getElementById('flesh-toasts').textContent.includes('Another window switched machines')"
const draft = async m => (await m.api('/api/drafts?thread=main/alpha')).shown.draft.text
const key = (a, id) => a.js(`window.__fleshDrafts.openKey() === '${id}|main/alpha'`)

async function use(a) {
  await a.press('Environments & Fleet')
  await a.press('^List')
  await a.press('^Use')
}

async function test(which) {
  const port = 22000 + Math.floor(Math.random() * 14000)
  const rig = await openRig({ daemon: resolve(process.argv[2]), web: resolve(process.env.TEST_WEB || 'apps/web'), port })
  try {
    const desk = await rig.machine('desk', port), bench = await rig.machine('bench', port + 1)
    await desk.api('/api/mesh/join', { uri: (await bench.api('/api/mesh/invite', {})).active_invite_uri })
    const home = (await desk.api('/api/mesh/status')).local.machine_id
    const away = (await bench.api('/api/mesh/status')).local.machine_id
    await bench.api('/api/mesh/link', { from_id: home, to_id: away, access: 'Full access' })
    assert(await until(async () => (await desk.api('/api/mesh/status')).links.some(l => l.to_id === away && l.access === 'Full access')))
    await desk.api('/api/mesh/check', { machine_id: away })
    const selected = id => until(async () => (await desk.api('/api/mesh/status')).active_machine_id === id)
    if (which === 'use') {
      for (const [m, name, n] of [[desk, 'desk', 1], [bench, 'bench', 2]]) {
        await m.api('/api/drafts/save', { thread_id: 'main/alpha', line: name, n: 1, draft: { text: name } })
        assert.equal(await draft(m), name)
        for (let i = 0; i <= n; i++) {
          await m.api('/api/agent/prompt', { prompt: i ? name + i : 'stay busy', mode: 'queue', agent: 'claude' })
          if (!i) assert(await until(() => m.turns().length))
        }
      }
      const a = await rig.device(desk)
      await a.js(`(() => {
        const send = window.fetch
        window.conflicts = []
        window.fetch = async (url, opts) => {
          const path = new URL(url).pathname
          if (path === '/api/mesh/select') await new Promise(r => setTimeout(r, 450))
          const res = await send(url, opts)
          if (res.status === 409) conflicts.push(path)
          return res
        }
      })()`)
      for (let i = 0; i < 5; i++) {
        const local = i % 2 === 1
        await use(a)
        assert(await selected(local ? home : away))
        await sleep(350)
        assert.deepEqual(await a.js('conflicts'), [])
        assert(!await a.js(warning))
        await a.press('Close fleet view')
        assert(await a.shows(local ? 'desk' : 'bench'))
        assert(await until(() => a.js(`[...document.querySelectorAll('#access button, #access-overlay button')].filter(b =>
          [b.ariaLabel,b.getAttribute('aria-description'),b.textContent].join(' ').includes('Select queued message')).length === ${local ? 1 : 2}`)))
      }
      const b = await rig.device(desk)
      await use(b)
      assert(await selected(home))
      await a.js("window.__fleshApiFetch('/api/workspace').then(r => r.status)")
      assert(await until(() => a.js(warning)))
      console.log('ok: five Use presses load the right draft and rows, only a second window warns')
      return
    }
    const remote = which !== 'local'
    const [source, other, origin, next] = remote ? [bench, desk, away, home] : [desk, bench, home, away]
    if (remote) await desk.api('/api/mesh/select', { machine_id: away })
    const a = await rig.device(desk), b = await rig.device(desk)
    assert(await until(() => key(a, remote ? away : '')))
    await a.js(`(() => {
      const send = window.fetch
      window.writes = []
      window.fetch = async (url, opts) => {
        const res = await send(url, opts)
        if (new URL(url).pathname === '/api/drafts/save') {
          writes.push([opts.headers.get('X-Flesh-Machine'), JSON.parse(opts.body).machine, res.status])
          if (res.ok && writes.length === 1) await new Promise(r => { window.release = r })
        }
        return res
      }
    })()`)
    await a.type('first')
    assert(await until(() => a.js('!!window.release')))
    await a.type(' and second')
    await a.js('window.__fleshDrafts.refresh()')
    await use(b)
    assert(await selected(next))
    await a.js("window.__fleshApiFetch('/api/workspace').then(r => r.status)")
    assert(await until(() => key(a, remote ? '' : away)))
    await a.js('release()')
    await sleep(1100)
    assert.equal(await draft(other), '', 'draft crossed machines')
    assert.equal(await draft(source), 'first')
    assert.deepEqual(await a.js('writes'), [[origin, origin, 200]])
    if (which === 'reload') await a.open()
    else {
      await a.js("document.querySelector('.flesh-toast-close')?.click()")
      await sleep(350)
    }
    await use(a)
    assert(await selected(origin))
    await a.press('Close fleet view')
    assert(await a.shows('first and second'))
    assert(await until(async () => await draft(source) === 'first and second'))
    assert.equal(await draft(other), '')
    console.log('ok: ' + which + ' draft stays on its machine across a delayed save and switch')
  } finally { await rig.stop() }
}
for (const name of process.argv[3] ? [process.argv[3]] : ['remote', 'local', 'reload', 'use']) await test(name)
