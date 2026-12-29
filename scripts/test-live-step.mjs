#!/usr/bin/env node
// Draws FLESH without a browser and checks what the status line says about the running step: which tool, what a command is
// for, and since when, all from the same step:
//   node scripts/test-live-step.mjs [surface.wasm]
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { MESH, openPage } from './page.mjs'
import { createDaemonClock, createStepTime, nextChange, stepTime } from '../apps/web/ui-web/step_time.js'

const here = file => fileURLToPath(new URL(file, import.meta.url))
const wasm = readFileSync(process.argv[2] ?? here('../apps/web/surface.wasm'))
const snapshot = JSON.parse(readFileSync(here('fixtures/corners.json'), 'utf8'))
let bad = 0, checked = 0
const say = (ok, text) => { checked++; if (!ok) { bad++; console.log('✖', text) } }

const PHASE = 27, TIME = 28, NOW = 1800000000, clean = t => t.replace(/\u200B/g, ''), THREAD = 'main/alpha'
const step = more => ({ id: 's1', kind: 'command', title: 'Run `make site`', detail: '$ make site', status: 'running', ...more })
const base = { ...snapshot, queue: [], schedules: [], is_running: true, turn_id: 5, is_thinking: false, live_stream_text: '', active_phase: 'Running command', live_activities: [step()] }
const agent = more => ({ id: 'ag-1', handle: 'helper', title: 'helper', project_id: 'alpha', project_path: '/home/me/alpha', parent_id: '', workspace_thread_id: THREAD, status: 'running', task: 'x', logs: [], started_unix: NOW - 700, active_phase: 'Running command', live_activities: [step()], ...more })

/** The status line, and the start its time counts from. */
const line = f => {
  const l = f.runs.find(r => r.face === PHASE), time = f.runs.filter(r => r.face === TIME)
  return { text: l && clean(l.text), l, since: time.map(t => parseInt(t.text, 36)), time: time[0] }
}
const event = (page, type, d, run = 'r1', thread_id = THREAD) => page.send('flesh_apply_event', { type, thread_id, run_id: run, d })
/** What the daemon says about the running step, to the page that has the chat open. */
const live = (page, d, run, thread) => event(page, 'live_step', { id: 's1', tool: '', about: 'Build the site', since: NOW - 42, ...d }, run, thread)
/** A whole frame of the daemon: first about the step, then the text and the steps. */
const frame = (page, run, about, activities, delta = {}) => {
  live(page, about, run)
  event(page, 'stream_delta', { text: '', thinking: false, phase: 'Running command', ...delta }, run)
  event(page, 'activity_patch', { activities }, run)
  return line(page.draw())
}
const open = async (w, snap, about = {}) => {
  const page = await openPage(wasm, w, 860)
  page.exports.flesh_set_motion(page.handle, 1)
  page.send('flesh_set_clock', { now: NOW, offset_min: 0 })
  page.send('flesh_apply_snapshot', { ...base, ...snap }); page.send('flesh_radial_commit', 'glob_raw')
  if (about) live(page, about)
  page.draw()
  return page
}
const says = (got, text, since, what) => say(got.text === text && got.since.join() === String(since), `${what}: "${got.text}" since ${got.since}`)

// 267 px is a phone at an interface size of 150 %
for (const w of [1300, 400, 267]) {
  const cases = [['a description', 'Build the site'], ['only the name of a program', 'npm'], ['a long description', 'abcdefghij'.repeat(8)]]
  for (const [what, want] of cases) {
    const page = await open(w, {}, { about: want }), f = page.draw(), got = line(f), lead = w > 300 ? 'Running command · ' : ''
    say(got.text?.startsWith((lead + want).slice(0, 12)) && (w < 1300 || got.text.startsWith(lead + want)), `${w} px, ${what}: the line says "${got.text}"`)
    say(w > 400 || got.text?.includes(want.slice(0, 7)), `${w} px, ${what}: "${got.text}" leaves no room for what it is for`)
    say(got.since.join() === String(NOW - 42), `${w} px, ${what}: the time counts from ${got.since}`)
    const stop = f.controls.find(c => /^Stop active run/.test(c.value || c.name))
    say(got.time.x + got.time.w <= stop.rect[0] + .1 && got.l.x + got.l.w <= got.time.x + got.time.w - 40, `${w} px, ${what}: text, time and Stop lie on each other`)
    say(stop.rect[0] + stop.rect[2] <= w && f.runs.filter(r => Math.abs(r.y - got.l.y) < 4 && r.face === PHASE).length === 1, `${w} px, ${what}: more than one line`)
    page.close()
  }
  { // An agent, in the sidebar and on its page: the general words and no time
    const page = await open(w, { is_running: false, live_activities: [], active_phase: '', subagents: [agent()] }, null)
    live(page, {}, 'g1', 'ag-1')
    page.send('flesh_resume', { project_id: 'alpha', raw_chat: true, subagent_id: 'ag-1' })
    if (w < 780) page.press('Open menu')
    page.press('Expand subagents'); page.press(/helper/)
    const f = page.draw(), said = f.runs.map(r => clean(r.text))
    say(!said.some(t => t.includes('Build the')) && !line(f).since.length && said.some(t => t.startsWith('Running command')), `${w} px, the page of an agent knows more than it may`)
    page.close()
  }
}
{ // What was said has to be about the step on the page, in its run and its chat
  for (const [what, about, run, thread] of [['nothing', null], ['another step', { id: 's2' }], ['another chat', {}, 'r1', 'main/beta']]) {
    const page = await open(1300, {}, null)
    if (about) live(page, about, run, thread)
    says(line(page.draw()), 'Running command', '', what)
    page.close()
  }
  let page = await open(1300)
  const names = more => ({ about: '', ...more })
  // Between two steps nothing runs a command
  says(frame(page, 'r1', { id: '', about: '', since: 0 }, [step({ status: 'done' })]), 'Thinking', '', 'after a command')
  const measure = step({ id: 's2', kind: 'tool', title: 'mcp__draftbench__measure' })
  says(frame(page, 'r1', names({ id: 's2', tool: 'draftbench/measure', since: NOW - 90 }), [step({ status: 'done' }), measure], { phase: 'Using tool' }), 'Measure · draftbench', NOW - 90, 'a tool')
  says(frame(page, 'r1', names({ id: 's2', tool: 'a private title', since: NOW - 90 }), [measure], { phase: 'Using tool' }), 'Using tool', NOW - 90, 'a name that is none')
  says(frame(page, 'r1', names({ id: 's2', tool: 'flesh/private_demo', since: NOW - 90 }), [measure], { phase: 'Using tool' }), 'Using tool', NOW - 90, 'a tool that FLESH has not')
  says(frame(page, 'r1', names({ id: 's3', tool: 'flesh/message_agent' }), [step({ id: 's3', kind: 'tool', title: 'mcp__flesh__flesh_message_agent · @ship' })], { phase: 'Using tool' }), 'Message Agent · @ship', NOW - 42, "one of FLESH's own")
  // Two at once: words and time are those of the newest that still runs
  const search = more => step({ id: 's4', kind: 'search', title: 'Search `x`', ...more }), build = more => step({ id: 's5', ...more })
  const ofSearch = names({ id: 's4', tool: 'web_search', since: NOW - 80 }), ofBuild = { id: 's5', since: NOW - 30 }
  says(frame(page, 'r1', ofBuild, [search(), build()]), 'Running command · Build the site', NOW - 30, 'a search and a command')
  says(frame(page, 'r1', ofBuild, [search({ status: 'done' }), build()]), 'Running command · Build the site', NOW - 30, 'the search is over')
  says(frame(page, 'r1', ofSearch, [search(), build({ status: 'done' })], { phase: 'Searching' }), 'Searching the web', NOW - 80, 'the command is over')
  // The next command of the same second, first heard of before its step is on the page
  live(page, { id: 's7', about: 'Check the site', since: NOW - 30 })
  event(page, 'activity_patch', { activities: [build()] })
  says(line(page.draw()), 'Running command', '', 'the words of the next step beside the last')
  says(frame(page, 'r1', { id: 's7', about: 'Check the site', since: NOW - 30 }, [build({ status: 'done' }), step({ id: 's7' })]), 'Running command · Check the site', NOW - 30, 'the next command')
  says(frame(page, 'r1', names({ id: 't', since: NOW - 60 }), [step({ id: 't', kind: 'thinking', title: 'Hm' })], { phase: 'Thinking', thinking: true }), 'Thinking', NOW - 60, 'a thought')
  says(frame(page, 'r1', { id: '', about: '', since: 0 }, [], { phase: 'Responding' }), 'Responding', '', 'an answer')
  // A state without the new words does not take them away, and its steps count
  frame(page, 'r1', { id: 's9' }, [step({ id: 's9' })])
  page.send('flesh_apply_snapshot', { ...base, live_activities: [step({ id: 's9' })] })
  says(line(page.draw()), 'Running command · Build the site', NOW - 42, 'after a whole state')
  // The reply is in the chat, and a hook goes on
  event(page, 'reply', { logs: ['< Done.'] })
  say(!line(page.draw()).since.length, 'a time after the reply')
  page.close()

  // A page that has nothing yet, as after a reload: first the daemon repeats the step, then the text and the steps
  page = await open(1300, { live_activities: [], active_phase: '' }, null)
  says(frame(page, 'r1', {}, [step()]), 'Running command · Build the site', NOW - 42, 'after a reload')
  page.close()
}
{ // One turn is stopped and the next begins
  const queue = more => ({ queue: [], is_running: true, turn_id: 6, live_activities: [], active_phase: '', ...more })
  let page = await open(1300)
  page.send('flesh_apply_queue', queue())
  let got = line(page.draw())
  say(!got.since.length && !/Build|command/.test(got.text ?? ''), `the next turn shows the step of the last: "${got.text}" since ${got.since}`)
  // Its first command has the id that the last turn used
  says(frame(page, 'r2', { about: 'Second', since: NOW - 12 }, [step()]), 'Running command · Second', NOW - 12, 'the first step of the next turn')
  page.close()

  // The first step comes before the state that says there is another turn
  page = await open(1300)
  live(page, { id: 'n1', about: 'Second', since: NOW - 12 }, 'r2')
  say(!line(page.draw()).since.includes(NOW - 42), 'the last run stays on the page when the next one speaks')
  frame(page, 'r2', { id: 'n1', about: 'Second', since: NOW - 12 }, [step({ id: 'n1' })])
  page.send('flesh_apply_queue', queue())
  says(line(page.draw()), 'Running command · Second', NOW - 12, 'a step that came before its turn')
  page.send('flesh_apply_queue', queue({ turn_id: 7 }))
  got = line(page.draw())
  say(!got.since.length && !/Second/.test(got.text ?? ''), `the turn after that shows "${got.text}" since ${got.since}`)
  page.close()

  // Stopped, idle, and then the next message
  page = await open(1300)
  page.send('flesh_apply_queue', queue({ turn_id: 5, is_running: false }))
  say(!line(page.draw()).since.length, 'a time while nothing runs')
  page.send('flesh_apply_queue', queue({ turn_id: 6, live_activities: [step()], active_phase: 'Running command' }))
  says(line(page.draw()), 'Running command', '', 'a state of the next turn with the old id')
  page.close()
}
{ // Another machine is open, with the same project, the same turn and a step with the same id
  const page = await open(1300)
  page.send('flesh_apply_mesh_snapshot', MESH)
  says(line(page.draw()), 'Running command · Build the site', NOW - 42, 'the machines are known')
  page.send('flesh_apply_mesh_snapshot', { ...MESH, active_machine_id: 'm2' })
  page.send('flesh_apply_snapshot', base)
  says(line(page.draw()), 'Running command', '', 'another machine')
  live(page, {})
  says(line(page.draw()), 'Running command', '', 'a late word about this machine')
  // Back again: what was said before may be over
  page.send('flesh_apply_mesh_snapshot', MESH); page.send('flesh_apply_snapshot', base)
  says(line(page.draw()), 'Running command', '', 'back from another machine')
  says(frame(page, 'r1', {}, [step()]), 'Running command · Build the site', NOW - 42, 'back, and the daemon says it again')
  page.close()
}
{ // An agent that rests is open while the chat it belongs to works
  const page = await open(1300, { subagents: [agent({ status: 'idle', live_activities: [], active_phase: '' })] })
  const has = f => f.runs.some(r => clean(r.text).includes('Build the site')) || line(f).since.length > 0
  say(has(page.draw()), 'the chat itself says nothing')
  page.send('flesh_resume', { project_id: 'alpha', raw_chat: true, subagent_id: 'ag-1' })
  page.press('Expand subagents'); page.press(/helper/)
  say(!has(page.draw()), 'the page of an idle agent shows the step of its chat')
  page.close()
}
{ // The first turn of a page that rests: its first step comes before the state that tells of the turn
  const page = await open(1300, { is_running: false, live_activities: [], active_phase: '' }, null)
  const begins = run => event(page, 'thread_update', { thread: { id: THREAD, title: 'Main', project_id: 'alpha', status: 'running', created_at: 1, last_activity_at: 1 } }, run)
  begins('r1')
  frame(page, 'r1', { id: 'r1/1' }, [step({ id: 'r1/1' })])
  // What an older run still says
  frame(page, 'r0', { id: 'r0/9', about: 'Older', since: NOW - 300 }, [step({ id: 'r0/9' })])
  page.send('flesh_apply_queue', { queue: [], is_running: true, turn_id: 6, live_activities: [], active_phase: '' })
  says(line(page.draw()), 'Running command · Build the site', NOW - 42, 'the first step of the first turn')
  // The next one, whose state comes before its first step
  event(page, 'thread_update', { thread: { id: THREAD, title: 'Main', project_id: 'alpha', status: 'idle', created_at: 1, last_activity_at: 1 } })
  begins('r2')
  page.send('flesh_apply_queue', { queue: [], is_running: true, turn_id: 7, live_activities: [], active_phase: '' })
  const got = line(page.draw())
  say(!got.since.length && !/Build|command/.test(got.text ?? ''), `before its first step the next turn shows "${got.text}" since ${got.since}`)
  says(frame(page, 'r2', { id: 'r2/1', about: 'Second' }, [step({ id: 'r2/1' })]), 'Running command · Second', NOW - 42, 'the first step of the turn after that')
  page.close()
}
{ // An older daemon says nothing about the step
  const page = await open(1300, {}, null)
  event(page, 'activity_patch', { activities: [step()] }, '')
  says(line(page.draw()), 'Running command', '', 'with an older daemon')
  page.close()
}
{ // The time itself, which the page writes without drawing the window
  const at = [[0, ''], [9, ''], [10, '10 s'], [42, '42 s'], [59, '59 s'], [60, '1 min'], [185, '3 min'], [7500, '2 h 5 min'], [-30, '']]
  for (const [s, text] of at) say(stepTime(s) === text, `${s} s shows as "${stepTime(s)}"`)
  for (const [ms, wait] of [[0, 10000], [9500, 500], [42300, 700], [59900, 100], [60000, 60000], [185000, 55000], [-5000, 15000]]) say(nextChange(1000, 1000000 + ms) === wait, `after ${ms} ms the next change is in ${nextChange(1000, 1000000 + ms)} ms`)
  // This computer runs two minutes behind the daemon: only the daemon's clock counts
  let ticks = 5000
  const clock = createDaemonClock(() => ticks), server = Date.now() + 120000
  const waits = [], texts = [], ctx = new Proxy({}, { get: (_, k) => k === 'measureText' ? () => ({ width: 20 }) : k === 'fillText' ? t => texts.push(t) : () => {}, set: () => true })
  let made = 0, gone = 0
  const doc = { hidden: false, addEventListener() {}, removeEventListener() {}, createElement: () => (made++, { style: {}, getContext: () => ctx, remove: () => gone++ }) }
  const time = createStepTime({ ownerDocument: doc, appendChild() {} }, null, { setTimeout: (_, ms) => waits.push(ms), clearTimeout() {} }, clock)
  const since = Math.floor(server / 1000) - 42
  const run = { face: TIME, text: since.toString(36), x: 100, y: 10, w: 40, h: 18, size: 12.5, align: 0, bounds: [0, 0, 0, 0], ink: '#888' }
  time.sync([run], 2, 1)
  say(!texts.length && !waits.length, 'a time shows before the daemon has said what time it is')
  clock.set(since * 1000 + 42000, true)
  say(texts.at(-1) === '42 s', `42 s on the daemon's clock show as ${texts}`)
  ticks += 3000; time.sync([{ ...run, y: 11 }], 2, 1)
  say(texts.at(-1) === '45 s', `3 s later it says ${texts.at(-1)}`)
  // A reading that was long on its way does not turn the time back
  clock.set(since * 1000 + 40000); say(clock.now() === since * 1000 + 45000, 'a late reading turned the clock back')
  clock.set(since * 1000 + 47000); say(clock.now() === since * 1000 + 47000, 'the clock does not follow')
  say(made === 1 && waits.every(ms => ms > 0), `${made} canvases, next in ${waits} ms`)
  clock.reset(); say(clock.now() === null, 'the clock of another machine stays')
  const n = waits.length
  time.sync([], 2, 1)
  say(gone === 1 && waits.length === n, 'the clock goes on without a step')
}
console.log(bad ? `${bad} of ${checked} checks failed` : `The status line names every step, with its time: ${checked} checks passed`)
process.exit(bad ? 1 : 0)
