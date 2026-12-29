#!/usr/bin/env node
// Draws the sidebar and the chat without a browser and checks what they say while agents work below a chat whose own turn
// is over:
//   node scripts/test-agents-working.mjs [surface.wasm]
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { control, openPage } from './page.mjs'
import { STATUS_MARK_SLOT } from '../apps/web/ui-web/embeds.js'

const here = file => fileURLToPath(new URL(file, import.meta.url))
const wasm = readFileSync(process.argv[2] ?? here('../apps/web/surface.wasm'))
const fixture = JSON.parse(readFileSync(here('fixtures/corners.json'), 'utf8'))
let bad = 0, checked = 0
const say = (ok, text) => { checked++; if (!ok) { bad++; console.log('✖', text) } }

const agent = (id, status, more) => ({ id, handle: id, title: id, project_id: 'alpha', project_path: '/home/me/alpha', parent_id: '', workspace_thread_id: 'main/alpha', status, task: 'x', harness: 'claude', ...more })
const waits = { message_queue: [{ id: 9, body: 'go' }] }
const question = by => ({ id: `q-${by}`, kind: 'question', title: 'Which one?', agent_id: by, thread_id: by, project_id: 'alpha', project_path: '/home/me/alpha', status: 'pending', questions: [] })
const snap = more => ({ ...fixture, queue: [], schedules: [], user_prompts: [], is_running: false, ...more })
const thread = (id, more) => ({ id, project_id: 'alpha', title: 'Main', status: 'idle', created_at: 1, last_activity_at: 1, ...more })

/** Name, own state, agents, questions, and what the row, the project card and the line in the chat say ('' for no line). */
const cases = [
  ['nothing below', 'idle', [agent('a', 'idle')], [], 'Main, Idle', 'alpha, Idle', ''],
  ['four agents', 'idle', ['a', 'b', 'c', 'd'].map(x => agent(x, 'running')), [], 'Main, 4 agents working', 'alpha, Agents working', '4 agents working'],
  ['one agent', 'idle', [agent('a', 'running'), agent('b', 'idle')], [], 'Main, 1 agent working', 'alpha, Agents working', '1 agent working'],
  ['a grandchild', 'idle', [agent('a', 'idle'), agent('b', 'idle', { parent_id: 'a' }), agent('c', 'running', { parent_id: 'b' })], [], 'Main, 1 agent working', 'alpha, Agents working', '1 agent working'],
  ['below an agent that is done', 'idle', [agent('a', 'archived'), agent('b', 'running', { parent_id: 'a' })], [], 'Main, 1 agent working', 'alpha, Agents working', '1 agent working'],
  ['its own turn too', 'running', [agent('a', 'running')], [], 'Main, Running, 1 agent working', 'alpha, Running', ''],
  ['one that asks', 'idle', [agent('a', 'running'), agent('b', 'running')], [question('b')], 'Main, Waiting for you, 1 agent working, 1 waits for you', 'alpha, Waiting for you', '1 agent working, 1 waits for you'],
  ['a question during its own turn', 'running', [agent('b', 'running')], [question('b')], 'Main, Running, 1 agent waits for you', 'alpha, Waiting for you', ''],
  ['one that failed', 'idle', [agent('a', 'failed')], [], 'Main, Idle', 'alpha, Idle', ''],
  ['some in the queue', 'idle', [agent('a', 'running'), agent('b', 'idle', waits), agent('c', 'idle', waits)], [], 'Main, 1 agent working, 2 queued', 'alpha, Agents working', '1 agent working, 2 queued'],
  ['all in the queue', 'idle', [agent('b', 'idle', waits)], [], 'Main, 1 agent queued', 'alpha, Agents working', '1 agent queued'],
  ['another machine', 'idle', [agent('a', 'archived', { environment_id: 'm2', below: { working: 2, queued: 0, asking: 0 } })], [], 'Main, 2 agents working', 'alpha, Agents working', '2 agents working'],
]
for (const [w, h] of [[1300, 860], [400, 820]]) for (const [name, own, subagents, user_prompts, row, card, line] of cases) {
  const what = `${name}, ${w} px`, phone = w < 780, page = await openPage(wasm, w, h)
  const show = (status, more) => { page.send('flesh_apply_snapshot', snap({ is_running: status === 'running', subagents, user_prompts, ...more })); page.send('flesh_apply_threads', { threads: [thread('main/alpha', { status })] }) }
  show(own)
  page.send('flesh_radial_commit', 'glob_raw')
  let f = page.draw()
  const head = () => page.draw().controls.map(c => c.value || c.name).find(x => /, (show|hide) who$/.test(x)) ?? ''
  say(head() === (line && `${line}, show who`), `${what}: the chat says "${head()}"`)
  say(!f.surfaces.some(s => s.slotId === STATUS_MARK_SLOT && s.visible), `${what}: something moves without a running mark`)
  if (phone) page.press('Open menu')
  f = page.draw()
  const said = f.controls.map(c => c.value || c.name)
  for (const text of [row, card]) say(said.some(x => x === text), `${what}: no row says "${text}" but ${JSON.stringify(said.filter(x => /^(main|alpha),/i.test(x)))}`)
  // The number stands for the agents that work, and there is none without any
  const at = control(f, row)?.rect, n = subagents.filter(a => a.status === 'running' && !user_prompts.some(q => q.agent_id === a.id)).length + (subagents[0].below?.working ?? 0)
  const numbers = at ? f.runs.filter(r => /^\d+$/.test(r.text) && r.y > at[1] && r.y < at[1] + at[3]).map(r => r.text) : []
  say(numbers.join() === (n ? `${n}` : ''), `${what}: the row shows "${numbers}" for ${n}`)
  page.close()
}

// The line unfolds in place and opens the chat of an agent
for (const [w, h] of [[1300, 860], [400, 820]]) {
  const page = await openPage(wasm, w, h), what = `the list, ${w} px`
  const team = [agent('a', 'running', { active_phase: 'Editing files', started_unix: 1799999000 }), agent('b', 'idle', waits)]
  page.send('flesh_set_clock', { now: 1800000000, offset_min: 0 })
  page.send('flesh_apply_snapshot', snap({ subagents: team }))
  page.send('flesh_radial_commit', 'glob_raw')
  let f
  const line = control(page.draw(), /show who$/), under = () => page.draw().controls.filter(c => /open its chat$/.test(c.value || c.name))
  say(under().length === 0, `${what}: open from the start`)
  page.press(/show who$/)
  page.frame(60)
  const half = control(page.frame(16), /hide who$/)
  const rows = under()
  say(rows.length === 2 && /^@a, .* · Editing files, 16 min, open its chat$/.test(rows[0].value || rows[0].name) && /^@b, .* · About to start, open its chat$/.test(rows[1].value || rows[1].name), `${what}: ${JSON.stringify(rows.map(r => r.value || r.name))}`)
  say(half && line, `${what}: the line went while it opened`)
  say(page.draw().runs.filter(r => r.text === '1 agent working, 1 queued').length === 2, `${what}: the header of the chat says something else`)
  say(rows.every(r => r.rect[3] >= (w < 780 ? 40 : 28)), `${what}: rows of ${rows.map(r => r.rect[3])} px`)
  say(page.send('flesh_set_clock', { now: 1800000005, offset_min: 0 }) === 0 && page.send('flesh_set_clock', { now: 1800000021, offset_min: 0 }) === 1, `${what}: drawn again although no time changed, or not when one did`)
  page.press(/^@a, .*open its chat$/)
  // Drawn at once, before any time has passed
  f = page.draw()
  say(control(f, 'Stop @a'), `${what}: a press does not open the chat`)
  say(!control(f, /(show|hide) who$/), `${what}: the list stays on the page of the agent`)
  page.close()
}

// Between the end of a turn and the next one nothing flashes up, and an agent's result that starts a turn leaves no gap
{
  const page = await openPage(wasm, 1300, 860), team = [agent('a', 'running')]
  const state = (is_running, subagents) => page.send('flesh_apply_snapshot', snap({ is_running, is_thinking: is_running, subagents }))
  const has = ms => !!control(page.frame(ms), /(show|hide) who$/)
  state(true, team)
  page.send('flesh_radial_commit', 'glob_raw')
  page.draw()
  state(false, team)
  let flashed = false
  for (let k = 0; k < 12; k++) flashed ||= has(40)
  say(!flashed, 'the line flashed up between two turns')
  state(true, team)
  for (let k = 0; k < 5; k++) flashed ||= has(40)
  say(!flashed, 'the line stood beside a running turn')
  state(false, team)
  for (let k = 0; k < 24; k++) has(40)
  say(has(40), 'the line did not come after the turn')
  state(false, [agent('a', 'archived')])
  let gone = 0
  for (let k = 0; k < 12; k++) if (!has(40)) gone++
  say(!gone, 'the line went before the next turn began')
  state(true, [agent('a', 'archived')])
  say(!has(40), 'the line stayed during the next turn')
  page.close()
}

// Why an agent has not started
{
  const page = await openPage(wasm, 1300, 860)
  const four = ['a', 'b', 'c', 'd'].map(x => agent(x, 'running'))
  page.send('flesh_apply_snapshot', snap({ subagents: [...four, agent('late', 'idle', waits)] }))
  page.press('Expand subagents')
  say(control(page.draw(), '@late, Queued'), 'the row of an agent in the queue does not say so')
  page.press('@late, Queued')
  // A message on its way gets no word at first
  for (let k = 0; k < 20; k++) page.frame(40)
  say(page.draw().runs.some(r => r.text === 'Starts when an agent is done'), 'its page does not say what it waits for')
  page.close()
}
console.log(`${checked - bad}/${checked} right`)
if (bad) process.exit(1)
