#!/usr/bin/env node
// Draws the sidebar and the chat without a browser and checks what they say while agents work below a chat whose own turn
// is over:
//   node scripts/test-agents-working.mjs [surface.wasm]
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { control, MESH, openPage } from './page.mjs'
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
  ['quiet question', 'idle', [agent('a', 'running', { environment_id:'m2', remote_id:'p', news_note:'No news from desk for 3 min' })], [question('a')], 'Main, Waiting for you, 1 agent waits for you', 'alpha, Waiting for you', '1 agent waits for you'],
  ['older worker asks', 'idle', [agent('a', 'waiting', { environment_id:'m2', remote_id:'p', news_note:'FLESH on desk is too old to show progress' })], [], 'Main, Waiting for you, 1 agent waits for you', 'alpha, Waiting for you', '1 agent waits for you'],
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
for (const [w, h] of [[1300, 860], [400, 820]]) for (const [name, own, subagents, user_prompts, row, card, line] of cases) for (const shared of [true, false]) {
  const what = `${name}, ${shared ? 'one row' : 'a heading'}, ${w} px`, phone = w < 780, page = await openPage(wasm, w, h)
  const show = (status, more) => { page.send('flesh_apply_snapshot', snap({ is_running: status === 'running', subagents, user_prompts, ...more })); page.send('flesh_apply_threads', { threads: [thread('main/alpha', { status }), ...(shared ? [] : [thread('t1', { title: 'Other' })])] }) }
  show(own)
  page.send('flesh_radial_commit', 'glob_raw')
  let f = page.draw()
  const head = () => page.draw().controls.map(c => c.value || c.name).find(x => /, (show|hide) who$/.test(x)) ?? ''
  say(head() === (line && `${line}, show who`), `${what}: the chat says "${head()}"`)
  say(!f.surfaces.some(s => s.slotId === STATUS_MARK_SLOT && s.visible), `${what}: something moves without a running mark`)
  if (phone) page.press('Open menu')
  f = page.draw()
  const said = f.controls.map(c => c.value || c.name)
  // One row has the mark of the project and the words for what goes on below
  const one = `alpha, ${/asks|question/.test(name) ? row.replace(/, Running/, ', Waiting for you') : row}, chat open`
  for (const text of shared ? [one] : [row + ', chat open', card]) say(said.some(x => x === text), `${what}: no row says "${text}" but ${JSON.stringify(said.filter(x => /^(main|alpha),/i.test(x)))}`)
  // The number stands for the agents that work, and there is none without any
  const at = control(f, shared ? one : row + ', chat open')?.rect, n = subagents.filter(a => a.status === 'running' && !user_prompts.some(q => q.agent_id === a.id)).length + (subagents[0].below?.working ?? 0)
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

// A remote task stays outstanding through a link outage. Only fresh news gets a running mark.
for (const w of [1300, 400]) {
  const page = await openPage(wasm, w, 860)
  const show = news_note => page.send('flesh_apply_snapshot', snap({ subagents: [agent('pear', 'running', {
    environment_id: 'orchard', remote_id: 'seed', permission_mode: news_note ? '' : 'accept-edits', news_note, news_unix: 1799999998, started_unix: 1799999000,
    active_phase: 'Editing files', live_stream_text: 'Checking branches', logs: ['Reading notes'],
  })] }))
  page.send('flesh_set_clock', { now: 1800000000, offset_min: 0 })
  show('No news from orchard for 3 min')
  page.send('flesh_radial_commit', 'glob_raw')
  say(control(page.draw(), /No news from orchard for 3 min, show who$/), 'quiet task in chat ' + w)
  show('')
  page.press(/show who$/)
  page.frame(200)
  const row = /^@pear, .*Editing files · updated .*16 min, open its chat$/
  say(control(page.draw(),row), 'remote phase and times ' + w)
  page.press(row)
  const text = () => page.draw().runs.map(r => r.text).join(' ')
  for (const word of ['Reading notes','Checking branches','Last update','Editing files','Accept edits']) {
    say(text().includes(word), 'missing ' + word + ' on agent page ' + w)
  }
  page.send('flesh_set_clock', { now: 1800000000, offset_min: 120 })
  const future = agent('pear','running',{ environment_id:'orchard',remote_id:'seed',news_unix:1799999998,started_unix:123456 })
  page.send('flesh_apply_snapshot', JSON.stringify(snap({subagents:[future]})).replace('"started_unix":123456','"started_unix":9223372036854775807'))
  say(text().includes('Last update') && !text().includes('· started'), 'future start ignored ' + w)
  show('FLESH on orchard is too old to show progress')
  say(text().includes('FLESH on orchard is too old'), 'older worker on agent page ' + w)
  say(text().includes('Permissions unconfirmed') && !text().includes('Accept edits'), 'legacy rights on agent page ' + w)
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

// Creation order differs from queue order. A promotion changes no running row.
for (const w of [1300, 400]) {
  const page = await openPage(wasm, w, 860)
  const waiting = (name, id) => agent(name, 'idle', { message_queue: [{ id, mode: 'queue', body: 'wait' }] })
  page.send('flesh_apply_snapshot', snap({ subagents: [
    ...['a', 'b', 'c', 'd'].map(x => agent(x, 'running')), waiting('oak', 30), waiting('ash', 10), waiting('elm', 20),
  ] }))
  if (w < 780) page.press('Open menu')
  page.press('Expand subagents')
  const rows = page.draw()
  const oak = control(rows, '@oak, Queued, Waiting · 2 ahead')
  say(oak && control(rows, '@ash, Queued, Waiting · next') && control(rows, '@elm, Queued, Waiting · 1 ahead'), w + ': waiting order')
  say(rows.runs.some(r => r.text === 'Waiting · 2 ahead'), w + ': missing place in list')
  while (page.read('flesh_pop_outbound')) { /* discard opening requests */ }
  if (oak) {
    const [x, y, , h] = oak.rect
    const menu = page.menuAt(x + 33, y + h/2, 'sub_front')
    say(JSON.stringify(menu)?.includes('sub_front'), w + ': no move to front')
    const rpc = JSON.parse(page.read('flesh_pop_outbound') || 'null')
    say(rpc?.endpoint === '/api/agents/front' && JSON.parse(rpc.body_json).target === 'oak', w + ': wrong promotion')
  }
  page.close()
}

// Stop holds the pending queue. Resume it explicitly from the agent's page.
for (const w of [1300, 400]) {
  const page = await openPage(wasm, w, 860)
  page.send('flesh_apply_snapshot', snap({ subagents: [agent('oak', 'paused', waits)] }))
  if (w < 780) page.press('Open menu')
  page.press('Expand subagents')
  page.press('@oak, Queue paused')
  for (let k = 0; k < 20; k++) page.frame(40)
  say(!page.draw().runs.some(r => r.text === 'Starts when an agent is done'), w + ': paused agent looks ready')
  while (page.read('flesh_pop_outbound')) { /* discard opening requests */ }
  page.press('Resume')
  const rpc = JSON.parse(page.read('flesh_pop_outbound') || 'null')
  say(rpc?.endpoint === '/api/agents/front' && JSON.parse(rpc.body_json).target === 'oak', w + ': wrong resume')
  page.close()
}

// Why an agent has not started
{
  const page = await openPage(wasm, 1300, 860)
  const four = ['a', 'b', 'c', 'd'].map(x => agent(x, 'running'))
  page.send('flesh_apply_snapshot', snap({ subagents: [...four, agent('late', 'idle', waits)] }))
  page.press('Expand subagents')
  say(control(page.draw(), '@late, Queued, Waiting · next'), 'the row of an agent in the queue does not say so')
  page.press('@late, Queued, Waiting · next')
  // A message on its way gets no word at first
  for (let k = 0; k < 20; k++) page.frame(40)
  say(page.draw().runs.some(r => r.text === 'Starts when an agent is done'), 'its page does not say what it waits for')
  page.close()
}
// An agent in the queue whose message has files
const DOT = { id: 'att-1', name: 'dot.png', mime: 'image/png', size: 70, path: '/f/att-1-dot.png', is_image: true, text_preview: '' }
const NOTE = { ...DOT, id: 'att-2', name: 'note.txt', mime: 'text/plain', path: '/f/att-2-note.txt', is_image: false }
const names = p => p.draw().controls.map(c => c.value || c.name)
for (const [w, h] of [[1300, 860], [400, 820]]) for (const mode of ['steer', 'queue']) {
  const page = await openPage(wasm, w, h), what = `files in the queue, ${mode}, ${w} px`
  const late = agent('late', 'idle', { message_queue: [{ id: 9, from_handle: 'user', body: 'look [IMG #1] [FILE #2]', mode, attachments: [DOT, NOTE] }, { id: 10, from_handle: 'user', body: 'and then this', mode: 'queue', attachments: [NOTE] }] })
  page.send('flesh_apply_snapshot', snap({ subagents: [...['a', 'b', 'c', 'd'].map(x => agent(x, 'running')), late] }))
  if (w < 780) page.press('Open menu')
  page.press('Expand subagents')
  say(names(page).includes('@late, Queued, Waiting · next'), `${what}: the row says ${names(page).filter(x => /late/.test(x))}`)
  page.press('@late, Queued, Waiting · next')
  for (let k = 0; k < 20; k++) page.frame(40)
  const said = page.draw().runs.map(r => r.text)
  say(said.includes('Starts when an agent is done'), `${what}: its page does not say what it waits for`)
  say(said.includes('+2 attached') || said.some(t => /\+2 att/.test(t)), `${what}: its page does not name the files`)
  say(said.some(t => /\+1 att/.test(t)), `${what}: the second message does not name its file`)
  page.close()
}

// A message with a file that is refused: by an agent in the queue, by one on another machine that is done, and by one there
// whose own agents still work. Text and file come back once, and nothing looks busy that was not before.
for (const [name, more, before] of [
  ['in the queue', { status: 'idle', ...waits }, 'Queued'],
  ['on another machine, done', { status: 'archived', environment_id: 'm2', remote_id: 't1' }, 'Settled'],
  ['on another machine with agents', { status: 'idle', environment_id: 'm2', remote_id: 't1', below: { working: 2, queued: 0, asking: 0 } }, '2 agents working'],
]) {
  const page = await openPage(wasm, 1300, 860), what = `refused ${name}`
  const state = () => page.send('flesh_apply_snapshot', snap({ subagents: [...['a', 'b', 'c', 'd'].map(x => agent(x, 'running')), agent('far', more.status, more)] }))
  state(); page.send('flesh_apply_mesh_snapshot', MESH)
  if (more.status === 'archived') page.press(/^Show archived/)
  if (!names(page).some(x => /^@far/.test(x))) page.press('Expand subagents')
  const row = () => names(page).find(x => /^@far/.test(x)), first = row()
  say(first?.startsWith(`@far, ${before}`), `${what}: the row says "${first}" at first`)
  page.press(/^@far/)
  page.exports.flesh_get_prompt_rev(page.handle)
  while (page.read('flesh_pop_outbound')) { /* from opening it */ }
  page.send('flesh_draft_arrived', { key: '|far', draft: { text: 'more [IMG #1]', attachments: [DOT], citations: [] } })
  say(page.read('flesh_get_prompt') === 'more [IMG #1]', `${what}: the composer has "${page.read('flesh_get_prompt')}"`)
  page.press(/^(Send|Steer now|Queue).*\(/)
  const rpc = JSON.parse(page.read('flesh_pop_outbound') || 'null')
  say(rpc?.endpoint === '/api/agents/message' && page.read('flesh_get_prompt') === '', `${what}: sent ${rpc?.endpoint}`)
  page.send('flesh_sent_answered', { body: rpc.body_json, error: 'box cannot take attachments yet' })
  page.exports.flesh_draft_settled(page.handle, rpc.sent, 0)
  state(); page.draw()
  const all = names(page), files = page.draw().controls.filter(c => [c.name, c.value, c.description].includes('Remove attachment')).length
  say(page.read('flesh_get_prompt').trim() === 'more [IMG #1]' && files === 1, `${what}: back came "${page.read('flesh_get_prompt')}" with ${files} files`)
  say(!all.some(x => /^Other draft/.test(x)), `${what}: it came back twice`)
  say(row() === first, `${what}: the row now says "${row()}"`)
  say(page.draw().runs.some(r => /Not sent: box cannot take/.test(r.text)), `${what}: no reason in the chat`)
  page.close()
}

// The user stopped the chat: a message waits, and there is unsent text in the same chat
for (const [w, h] of [[1300, 860], [400, 820]]) {
  const page = await openPage(wasm, w, h), what = `paused with a draft, ${w} px`
  const held = { id: 5, prompt: 'the next step', mode: 'queue', project_id: fixture.project_id, agent: 'claude', attachments: [], citations: [] }
  page.send('flesh_apply_snapshot', snap({ queue: [held], queue_paused: true, subagents: [agent('a', 'idle')] })); page.send('flesh_apply_mesh_snapshot', MESH)
  page.send('flesh_apply_threads', { threads: [thread('main/alpha', { queue_state: 'paused' })] })
  page.send('flesh_radial_commit', 'glob_raw'); page.exports.flesh_get_prompt_rev(page.handle)
  page.send('flesh_draft_arrived', { key: '|main/alpha', draft: { text: 'half a thought', attachments: [DOT], citations: [] } })
  say(page.draw().runs.some(r => r.text === 'QUEUED (1) · PAUSED') && page.read('flesh_get_prompt') === 'half a thought', `${what}: the open chat lost one of them`)
  if (w < 780) page.press('Open menu')
  say(names(page).includes('alpha, Main, Queue paused, chat open'), `${what}: the open chat is ${names(page).filter(x => /^alpha,/.test(x))}`)
  page.press('Expand subagents'); page.press('@a, Idle')
  page.send('flesh_draft_marks', ['main/alpha'])
  if (w < 780) page.press('Open menu')
  say(names(page).includes('alpha, Main, Queue paused, unsent text'), `${what}: from elsewhere it is ${names(page).filter(x => /^alpha,/.test(x))}`)
  page.press('alpha, Main, Queue paused, unsent text')
  page.exports.flesh_get_prompt_rev(page.handle)
  say(page.draw().runs.some(r => r.text === 'QUEUED (1) · PAUSED') && page.read('flesh_get_prompt') === 'half a thought', `${what}: after coming back one of them is gone`)
  page.close()
}

// An agent that its provider refused, with and without others that go on
for (const [w, h] of [[1300, 860], [400, 820]]) for (const goes of [true, false]) {
  const page = await openPage(wasm, w, h), what = `a provider error below, ${goes ? 'others work' : 'nothing else'}, ${w} px`
  const reason = 'OpenAI refused this task: flagged for possible cybersecurity risk'
  const team = [agent('a', 'failed', { harness: 'codex', result_summary: reason, logs: [reason] }), agent('b', goes ? 'running' : 'idle')]
  page.send('flesh_apply_snapshot', snap({ subagents: team })); page.send('flesh_apply_threads', { threads: [thread('main/alpha')] })
  page.send('flesh_radial_commit', 'glob_raw')
  const line = names(page).find(x => /, (show|hide) who$/.test(x)) ?? ''
  say(line === (goes ? '1 agent working, show who' : ''), `${what}: the chat says "${line}"`)
  if (w < 780) page.press('Open menu')
  page.press('Expand subagents')
  for (const row of [goes ? 'alpha, Main, 1 agent working, chat open' : 'alpha, Main, Idle, chat open', '@a, Failed']) say(names(page).includes(row), `${what}: no row "${row}" in ${names(page).filter(x => /^(alpha|@)/.test(x))}`)
  page.press('@a, Failed')
  say(page.draw().runs.filter(r => r.text.includes('OpenAI refused this task')).length >= 1, `${what}: its page does not say why`)
  page.close()
}
// A resting goal uses the same words on the goal and the team line.
for (const w of [400, 790, 1300]) {
  const page = await openPage(wasm, w, 860)
  const label = w === 790 ? 'Waiting for @silver-birch-tree-garden and @copper-maple-tree-garden' : 'Waiting for @elm and @ash'
  const waiting = { label, since: 1000, provider: 'claude', model: '', ceiling: 'plan' }
  const goals = [{ project_id: 'alpha', text: 'Release', iteration: 2, active: true, status: 'pursuing', waiting }]
  page.send('flesh_apply_snapshot', snap({ goals,
    subagents: [agent('elm', 'running'), agent('ash', 'idle', waits)] }))
  page.send('flesh_apply_threads', { threads: [thread('main/alpha')] })
  page.send('flesh_radial_commit', 'glob_raw')
  const frame = page.draw()
  const at = control(frame, label + ', show who')?.rect
  const lines = frame.runs.filter(r => r.text === label)
  const clear = control(frame, /^Clear( goal)?$/)?.rect
  const heading = lines.find(r => clear && Math.abs(r.y - clear[1]) < 22)
  if (w === 790) {
    const preview = frame.runs.find(r => r.text === 'Release')
    say(heading?.cut && preview && preview.x < clear[0] && preview.w > 40, 'room for the goal beside two long names')
  }
  say(heading, `${w}: waiting goal above the composer`)
  say(at && lines.some(r => r.y >= at[1] && r.y <= at[1] + at[3]), `${w}: waiting team line`)
  say(!names(page).some(t => /Try again|Go on|Waiting for you/.test(t)), `${w}: a resting goal needs no intervention`)
  for (const remote of [false, true]) {
    const child = remote ? agent('elm', 'waiting', { environment_id: 'desk' }) : agent('elm', 'running')
    page.send('flesh_apply_snapshot', snap({ goals, subagents: [child], user_prompts: remote ? [] : [question('elm')] }))
    const asking = page.draw()
    const where = control(asking, /^Clear( goal)?$/)?.rect
    say(control(asking, '1 agent waits for you, show who'), `${w}: team shows a question (remote ${remote})`)
    say(where && asking.runs.some(r => r.text === '1 agent waits for you' && Math.abs(r.y - where[1]) < 22), `${w}: goal shows a question (remote ${remote})`)
  }
  page.close()
}

// A goal that an error stopped says so and starts again; before and after it is pursued
for (const [w, h] of [[1300, 860], [400, 820], [267, 547]]) {
  const page = await openPage(wasm, w, h), what = `a goal, ${w} px`, texts = () => page.draw().runs.filter(r => !r.cut).map(r => r.text)
  const show = status => page.send('flesh_apply_snapshot', snap({ goals: [{ project_id: 'alpha', text: 'ship it', active: true, iteration: 3, status }] }))
  show('pursuing')
  if (w === 1300) {
    const { runs } = page.draw()
    const head = runs.find(r => r.text === 'Pursuing goal · #3')
    const goal = runs.find(r => r.text === 'ship it')
    const gap = goal?.x - (head?.x + head?.w)
    say(gap >= 0 && gap <= 20, `${what}: gap after short heading is ${gap} px`)
  }
  say(texts().includes('Pursuing goal · #3') && !names(page).includes('Try again'), `${what}: while it goes on`)
  show('failed')
  const said = texts(), again = control(page.draw(), 'Try again'), clear = control(page.draw(), /^Clear/)
  say(said.includes('Goal stopped by an error') && !said.some(t => /^Pursuing goal/.test(t)), `${what}: ${said.filter(t => /goal/i.test(t))}`)
  say(again && clear && again.rect[0] + again.rect[2] <= clear.rect[0] && clear.rect[0] + clear.rect[2] <= w, `${what}: the buttons do not fit`)
  say((w < 780) || said.includes('Try again, or send a message to go on'), `${what}: it does not say how to go on`)
  while (page.read('flesh_pop_outbound')) { /* from opening the page */ }
  page.press('Try again')
  const rpc = JSON.parse(page.read('flesh_pop_outbound') || 'null')
  say(rpc?.endpoint === '/api/goal/set' && JSON.parse(rpc.body_json).text === 'ship it', `${what}: "Try again" sends ${JSON.stringify(rpc)}`)
  say(texts().includes('Pursuing goal'), `${what}: it still looks stopped after that`)
  show('stopped')
  const halted = texts()
  say(halted.includes('Goal stopped') && !halted.some(t => /^Pursuing goal/.test(t)) && !names(page).includes('Try again'), `${what}: after Stop it says ${halted.filter(t => /goal/i.test(t))}`)
  say(w < 780 || halted.includes('Press Go on, or send a message'), `${what}: after Stop it does not say how to go on`)
  page.press('Go on')
  const on = JSON.parse(page.read('flesh_pop_outbound') || 'null')
  say(on?.endpoint === '/api/goal/set' && JSON.parse(on.body_json).text === 'ship it', `${what}: "Go on" sends ${JSON.stringify(on)}`)
  say(texts().includes('Pursuing goal'), `${what}: it still looks stopped after "Go on"`)
  page.close()
}
console.log(`${checked - bad}/${checked} right`)
if (bad) process.exit(1)
