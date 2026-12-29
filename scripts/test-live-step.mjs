#!/usr/bin/env node
// Draws FLESH without a browser and checks what the status line says about the running step: which tool, what a command is
// for, and since when, all from the same step:
//   node scripts/test-live-step.mjs [surface.wasm]
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { openPage } from './page.mjs'
import { createDaemonClock, createStepTime, nextChange, stepTime } from '../apps/web/ui-web/step_time.js'

const here = file => fileURLToPath(new URL(file, import.meta.url))
const wasm = readFileSync(process.argv[2] ?? here('../apps/web/surface.wasm'))
const snapshot = JSON.parse(readFileSync(here('fixtures/corners.json'), 'utf8'))
let bad = 0, checked = 0
const say = (ok, text) => { checked++; if (!ok) { bad++; console.log('✖', text) } }

const PHASE = 27, TIME = 28, NOW = 1800000000, clean = t => t.replace(/\u200B/g, '')
const step = more => ({ id: 's1', kind: 'command', title: 'Run `make site`', detail: '$ make site', about: 'Build the site', status: 'running', no_output: true, started_unix: NOW - 42, ...more })
const base = { ...snapshot, queue: [], schedules: [], is_running: true, is_thinking: false, live_stream_text: '', active_phase: 'Running command', live_activities: [step()] }
const agent = more => ({ id: 'ag-1', handle: 'helper', title: 'helper', project_id: 'alpha', project_path: '/home/me/alpha', parent_id: '', workspace_thread_id: 'main/alpha', status: 'running', task: 'x', logs: [], started_unix: NOW - 700, active_phase: 'Running command', live_activities: [step()], step_since: NOW - 42, ...more })

/** The status line, and the start its time counts from. */
const line = f => {
  const l = f.runs.find(r => r.face === PHASE), time = f.runs.filter(r => r.face === TIME)
  return { text: l && clean(l.text), l, since: time.map(t => parseInt(t.text, 36)), time: time[0] }
}
const open = async (w, snap) => {
  const page = await openPage(wasm, w, 860)
  page.exports.flesh_set_motion(page.handle, 1)
  page.send('flesh_set_clock', { now: NOW, offset_min: 0 })
  page.send('flesh_apply_snapshot', { ...base, ...snap }); page.send('flesh_radial_commit', 'glob_raw'); page.draw()
  return page
}
const agentPage = async (w, more) => {
  const page = await open(w, { is_running: false, live_activities: [], active_phase: '', subagents: [agent(more)] })
  page.send('flesh_resume', { project_id: 'alpha', raw_chat: true, subagent_id: 'ag-1' })
  if (w < 780) page.press('Open menu')
  page.press('Expand subagents'); page.press(/helper/)
  return page
}

// 267 px is a phone at an interface size of 150 %
for (const w of [1300, 400, 267]) {
  const cases = [
    ['a description', {}, 'Build the site'],
    ['only the name of a program', { live_activities: [step({ about: 'npm' })] }, 'npm'],
    ['a long description', { live_activities: [step({ about: 'abcdefghij'.repeat(8) })] }, 'abcdefghij'],
  ]
  for (const [what, snap, want] of cases) {
    const page = await open(w, snap), f = page.draw(), got = line(f), lead = w > 300 ? 'Running command · ' : ''
    say(got.text?.startsWith((lead + want).slice(0, 12)) && (w < 1300 || got.text.startsWith(lead + want)), `${w} px, ${what}: the line says "${got.text}"`)
    say(w > 400 || got.text?.includes(want.slice(0, 7)), `${w} px, ${what}: "${got.text}" leaves no room for what it is for`)
    say(got.since.join() === String(NOW - 42), `${w} px, ${what}: the time counts from ${got.since}`)
    const stop = f.controls.find(c => /^Stop active run/.test(c.value || c.name))
    say(got.time.x + got.time.w <= stop.rect[0] + .1 && got.l.x + got.l.w <= got.time.x + got.time.w - 40, `${w} px, ${what}: text, time and Stop lie on each other`)
    say(stop.rect[0] + stop.rect[2] <= w && f.runs.filter(r => Math.abs(r.y - got.l.y) < 4 && r.face === PHASE).length === 1, `${w} px, ${what}: more than one line`)
    page.close()
  }
  { // The page of an agent, and the bar over a workspace
    const page = await agentPage(w), f = page.draw(), said = f.runs.map(r => clean(r.text)).filter(t => /Build the/.test(t))
    say(said.length >= 1 && line(f).since.includes(NOW - 42), `${w} px, an agent's page: ${JSON.stringify(said)}, since ${line(f).since}`)
    page.close()
  }
}

{ // The page of an agent hears only which tool and since when. What an older step was about must not stand beside it.
  const page = await agentPage(1300)
  const news = (d, at) => { page.send('flesh_apply_event', { type: 'agent_step', thread_id: 'ag-1', d: { agent: 'ag-1', ...d }, at }); page.frame(1200)
    const f = page.draw(), { since } = line(f), t = f.runs.filter(r => r.face === TIME).sort((a, b) => b.x - a.x)[0]
    return { since, text: f.runs.filter(r => t && r !== t && r.x > 300 && r.x < t.x && Math.abs(r.y - t.y) < 6).map(r => clean(r.text)).join() }
  }
  let got = news({ step: 'command', tool: '', since: NOW - 11 }, 5000)
  say(got.text === 'Running command' && got.since.every(s => s === NOW - 11) && got.since.length, `the next command of an agent: "${got.text}" since ${got.since}`)
  got = news({ step: 'tool', tool: 'flesh/message_agent', since: NOW - 10 }, 9000)
  say(got.text === 'Message Agent' && got.since.every(s => s === NOW - 10), `a tool of an agent: "${got.text}" since ${got.since}`)
  got = news({ step: 'tool', tool: 'a private title', since: NOW - 10 }, 13000)
  say(got.text === 'Using tool', `a name that is none: "${got.text}"`)
  page.close()
}
{
  const page = await open(1300)
  const steps = (phase, thinking, ...activities) => {
    page.send('flesh_apply_event', { type: 'stream_delta', d: { text: '', thinking, phase } })
    page.send('flesh_apply_event', { type: 'activity_patch', d: { activities } })
    return line(page.draw())
  }
  const says = (got, text, since, what) => say(got.text === text && got.since.join() === String(since), `${what}: "${got.text}" since ${got.since}`)
  // Between two steps nothing runs a command
  says(steps('Running command', false, step({ status: 'done' })), 'Thinking', '', 'after a command')
  const measure = step({ id: 's2', kind: 'tool', title: 'mcp__draftbench__measure', tool: 'draftbench/measure', about: '', started_unix: NOW - 90 })
  says(steps('Using tool', false, step({ status: 'done' }), measure), 'Measure · draftbench', NOW - 90, 'a tool')
  // Two at once: words and time are those of the newest that still runs
  const search = more => step({ id: 's3', kind: 'search', title: 'Search `x`', tool: 'web_search', about: '', started_unix: NOW - 80, ...more })
  const build = more => step({ id: 's4', started_unix: NOW - 30, ...more })
  says(steps('Searching', false, search(), build()), 'Running command · Build the site', NOW - 30, 'a search and a command')
  says(steps('Searching', false, search({ status: 'done' }), build()), 'Running command · Build the site', NOW - 30, 'the search is over')
  says(steps('Running command', false, search(), build({ status: 'done' })), 'Searching the web', NOW - 80, 'the command is over')
  says(steps('Thinking', true, step({ id: 't', kind: 'thinking', title: 'Hm', about: '', started_unix: NOW - 60 })), 'Thinking', NOW - 60, 'a thought')
  says(steps('Responding', false), 'Responding', '', 'an answer')
  page.close()
}
{ // What the command printed, and an older daemon that says none of this
  const texts = async (more, snap) => {
    const page = await open(1300, { live_activities: [step(more)], ...snap })
    const row = page.frame().controls.find(c => /Run .?make/.test(c.value || c.name)) ?? page.frame().runs.filter(r => /^Run .?make/.test(clean(r.text))).map(r => ({ rect: [r.x, r.y, r.w, r.h] }))[0]
    page.tap(row.rect[0] + 20, row.rect[1] + row.rect[3] / 2)
    const f = page.draw(), out = f.runs.map(r => clean(r.text)), l = line(f)
    page.close()
    return { out, l }
  }
  let { out } = await texts({})
  say(out.includes('$ make site') && out.includes('No output yet'), 'an unfolded command does not say that there is no output yet')
  out = (await texts({ no_output: false, output: Array.from({ length: 20 }, (_, i) => `line ${i + 21}`).join('\n') })).out
  say(out.includes('$ make site') && out.join('\n').includes('line 40') && !out.includes('No output yet'), 'an unfolded command does not show the end of its output')
  const old = await texts({ no_output: undefined, about: undefined, started_unix: undefined })
  say(old.l.text === 'Running command' && !old.l.since.length && !old.out.includes('No output yet'), `with an older daemon: "${old.l.text}"`)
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
