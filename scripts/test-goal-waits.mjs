// node scripts/test-goal-waits.mjs <daemon> [web root] [--timeout]
// --timeout takes 15 minutes on a normal clock. A test clock can advance
// wall time by 900 seconds when the file "advance" appears in the fake HOME.
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { openRig, until, sleep } from './drafts-rig.mjs'

const agent = `#!/usr/bin/env node
const fs = require('fs'), home = process.env.HOME
if (process.argv.includes('--version')) { console.log('2.1.0 (Claude Code)'); process.exit() }
const out = d => console.log(JSON.stringify({ ...d, session_id: 'mock-' + process.pid }))
out({ type: 'system', subtype: 'init', model: 'x', tools: [] })
require('readline').createInterface({ input: process.stdin }).on('line', async line => {
  const m = JSON.parse(line)
  if (m.type !== 'user') return
  const text = m.message.content.map(c => c.text ?? '').join('')
  out({ ...m, isReplay: true })
  const task = /stand-in task (\\w+)/.exec(text)
  if (task) {
    fs.writeFileSync(home + '/started-' + task[1], '')
    while (!fs.existsSync(home + '/done-' + task[1])) await new Promise(r => setTimeout(r, 80))
  } else fs.appendFileSync(home + '/turns', JSON.stringify(text) + '\\n')
  const reply = task ? 'Checked ' + task[1] : text.includes('Round #2') ? '<goal_achieved>Verified</goal_achieved>' : 'More work remains'
  out({ type: 'assistant', message: { id: 'm', role: 'assistant', content: [{ type: 'text', text: reply }] } })
  out({ type: 'result', subtype: 'success', is_error: false, result: reply, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, num_turns: 1 })
})
`

const rig = await openRig({ daemon: resolve(process.argv[2]), web: resolve(process.argv[3] ?? 'apps/web'), browser: false, agent })
try {
  const m = await rig.machine('desk', 19263)
  const signal = name => writeFileSync(join(m.home, name), '')
  const snap = () => m.api('/api/workspace')
  async function resting(label) {
    assert(await until(async () => {
      const s = await snap()
      return !s.is_running && !s.queue_paused && !s.queue.length && s.goals[0]?.iteration === 1 && s.goals[0].waiting?.label === label
    }), label)
  }
  async function start(...names) {
    for (const name of names) {
      const r = await m.api('/api/agents/spawn', { name, harness: 'claude', task: 'stand-in task ' + name })
      assert.equal(r.status_code, 200)
      assert(await until(() => existsSync(join(m.home, 'started-' + name))), name)
    }
    await m.api('/api/goal/set', { text: 'Verify the demo' })
    await resting('Waiting for @' + names.join(' and @'))
  }
  const done = async ms => assert(await until(async () => (await snap()).goals[0]?.status === 'achieved', ms), 'round two finished')
  await start('elm', 'ash')
  await sleep(2200)
  assert.equal(m.turns().length, 1)
  signal('done-elm')
  await resting('Waiting for @ash')
  assert.equal(m.turns().length, 2)
  assert.match(m.turns()[1], /Result from subagent @elm/)
  signal('done-ash')
  await done()
  assert.equal(m.turns().length, 4)
  assert.match(m.turns()[2], /Result from subagent @ash/)
  assert.match(m.turns()[3], /Round #2/)
  console.log('ok: no idle rounds, two reports, then round two')

  if (process.argv.includes('--timeout')) {
    await start('fir')
    signal('advance')
    await done(920000)
    assert.match(m.turns().at(-1), /@fir \(working for \d+ min\)/)
    console.log('ok: timed wakeup with elapsed minutes')
    signal('done-fir')
    assert(await until(async () => m.turns().length === 7 && !(await snap()).is_running))
  }

  await start('oak')
  const archived = m.turns().length
  assert.equal((await m.api('/api/agents/archive', { target: 'oak' })).status_code, 200)
  await done()
  signal('done-oak')
  assert.equal(m.turns().length, archived + 1)
  assert.match(m.turns().at(-1), /Round #2/)
  console.log('ok: archive without a report wakes exactly once')

  await start('ivy')
  const before = m.turns().length
  // Kill without a graceful shutdown, which can return a final error report.
  await sleep(1200)
  const exited = new Promise(resolve => m.proc.once('exit', resolve))
  m.proc.kill('SIGKILL')
  await exited
  signal('done-ivy')
  await m.start()
  await done()
  assert.equal(m.turns().length, before + 1)
  assert.match(m.turns().at(-1), /Round #2/)
  console.log('ok: restart with no report wakes exactly once')
} finally { await rig.stop() }
