// node scripts/test-question-windows.mjs <daemon>. Delay the second window's real POST.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { openRig, until, sleep } from './drafts-rig.mjs'

const port = 24000 + process.pid % 12000
const rig = await openRig({ daemon: resolve(process.argv[2]), web: resolve('apps/web'), port })
try {
  const m = await rig.machine('desk', port)
  const machine = (await m.api('/api/mesh/status')).local.machine_id
  const a = await rig.device(m), b = await rig.device(m)
  const question = { questions: [{ id: 'size', question: 'Pick a size', options: [{ label: 'Small' }, { label: 'Large' }] }] }
  const polls = []
  for (const fallback of [false, true]) {
    if (fallback) await b.block('/api/events', 404)
    for (const [tool, args, button, first, expected] of [
      ['ask_user_async', question, 'Submit', { answers: [{ question_id: 'size', selected: ['Small'] }] }, 'Small'],
      ['request_approval', { command: 'echo garden' }, 'Approve once', { decision: 'deny' }, 'denied'],
      ['request_secret', {}, 'Decline', { value: 'sample-rose' }, 'answered'],
      ['ask_user_async', question, 'Submit', { answers: [{ question_id: 'size', selected: ['Small'] }] }, ''],
    ]) {
      const { result } = await m.api('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name: 'flesh_' + tool, arguments: { title: 'Garden', reason: 'Planting', ...args } } })
      assert.ok(result && !result.isError, tool)
      await b.open()
      await b.js(`(() => {
        const send = window.fetch, later = window.setTimeout
        window.errors = window.polls = 0
        for (const name of ['error','unhandledrejection']) addEventListener(name, () => window.errors++)
        window.setTimeout = (f, ...args) => {
          if (f?.name === 'pollWorkspaceOnce') window.polls++
          return later(f, ...args)
        }
        window.fetch = async (url, opts) => {
          const path = new URL(url).pathname
          if (!path.startsWith('/api/prompts/')) return send(url, opts)
          const body = JSON.parse(opts.body)
          window.waiting = { path, prompt_id: body.prompt_id, machine: opts.headers.get('X-Flesh-Machine') }
          await new Promise(resolve => { window.release = resolve })
          if (${!expected}) opts.body = JSON.stringify({ ...body, prompt_id: 'missing' })
          const res = await send(url, opts)
          window.replyStatus = res.status
          return res
        }
      })()`)
      if (button === 'Submit') await b.press('Large')
      await b.press(button)
      const pending = await until(() => b.js('window.waiting'))
      assert.equal(pending?.machine, machine)
      const body = JSON.stringify({ prompt_id: pending.prompt_id, ...first })
      const status = await a.js(`window.__fleshApiFetch('${pending.path}', {method:'POST',
        headers:{'Content-Type':'application/json'},body:${JSON.stringify(body)}}).then(r=>r.status)`)
      assert.equal(status, 200, tool)
      await b.js('window.release()')
      assert.equal(await until(() => b.js('window.replyStatus')), expected ? 409 : 404)
      const notice = await until(() => b.js("document.getElementById('flesh-toasts').textContent"))
      assert.ok(notice.includes(expected ? 'Recorded response: ' + expected : 'Your response was not applied.'), tool+' notice')
      assert.ok(!notice.includes('sample-rose'))
      assert.ok(await until(async () => !await b.find(button)), tool+' card still open')
      await sleep(350)
      assert.equal(await b.js('window.errors'), 0)
      polls.push(await b.js('window.polls'))
    }
  }
  assert.deepEqual(polls.slice(0,4), [0,0,0,0], 'polls started with an active event stream')
  assert.ok(polls.slice(4).every(n => n > 0), 'fallback did not poll')
  console.log('ok: two windows, late answers, approvals, secrets and unknown requests with stream and polling')
} finally { await rig.stop() }
