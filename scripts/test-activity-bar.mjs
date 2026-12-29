#!/usr/bin/env node
// Draws FLESH without a browser and checks that the bar above the composer is there only while the live card of the run is
// out of sight, and that a run can always be stopped:
//   node scripts/test-activity-bar.mjs [surface.wasm]
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { EV } from '../apps/web/ui-web/abi.js'
import { boxes, control, openPage } from './page.mjs'

const here = file => fileURLToPath(new URL(file, import.meta.url))
const wasm = readFileSync(process.argv[2] ?? here('../apps/web/surface.wasm'))
const snapshot = JSON.parse(readFileSync(here('fixtures/corners.json'), 'utf8'))
let bad = 0, checked = 0
const say = (ok, text) => { checked++; if (!ok) { bad++; console.log('✖', text) } }

const CHAT_END = 9003, STOP = /^Stop /, SUM = /ran 2 commands/i
const steps = [1, 2].map(n => ({ id: `s${n}`, kind: 'command', title: `step ${n}`, detail: 'out', status: 'done' }))
const logs = n => Array.from({ length: n }, (_, i) => `${i % 2 ? '<' : '>'} line ${i} of the chat`)
const chat = (n, keep = () => true) => snapshot.a2ui_jsonl.split('\n').filter(l => keep(JSON.parse(l))).map(line => {
  const m = JSON.parse(line), agent = m.updateDataModel?.surfaceId === 'agent-console' && m.updateDataModel.value.agent
  if (agent) agent.logs = logs(n)
  return JSON.stringify(m)
}).join('\n')
const onlyChat = m => Object.values(m)[0].surfaceId === 'agent-console'
const helper = more => ({ id: 'ag-1', handle: 'helper', title: 'helper', project_id: 'alpha', project_path: '/home/me/alpha', parent_id: '', workspace_thread_id: 'main/alpha', status: 'running', task: 'x', active_phase: 'Thinking', is_thinking: true, live_activities: steps, logs: logs(60), ...more })
const base = { ...snapshot, queue: [], schedules: [], a2ui_jsonl: chat(60), is_running: true, is_thinking: true, active_phase: 'Thinking', live_activities: steps, live_stream_text: '' }
const queue = n => snapshot.queue.slice(0, n)

/** What shows: the bar, the Stop buttons on screen, the rows of the queue, and the end of the chat. */
function look(f, h) {
  const stops = f.controls.filter(c => STOP.test(c.value) && c.rect[1] >= 0 && c.rect[1] + c.rect[3] <= h)
  const composer = boxes(f).filter(b => b.r[0] === 24).at(-1)
  // The bar is the only place that has both the totals and what comes next in one line
  const bar = f.runs.find(r => /ran 2 commands · |^@helper · |^Main · /i.test(r.text) && r.y < composer.y)
  const tray = boxes(f).filter(b => Math.abs(b.w - composer.w) < 1 && Math.abs(b.y + b.h + 8 - composer.y) < .1).at(-1)
  return { f, bar, stops, composer, tray, queued: f.runs.some(r => /^QUEUED/.test(r.text)), dividers: 0 }
}
const settle = page => { page.draw(); page.draw(); return page.draw() }
const wheel = (page, [x, y], by) => { page.event(EV.move, 0, x, y); page.event(EV.scroll, 0, 0, by); page.event(EV.move, 0, 5, 5) }

const views = {
  'the chat': { size: [1300, 860], open: p => p.send('flesh_radial_commit', 'glob_raw'), at: [700, 300] },
  'the chat, phone': { size: [400, 820], open: p => p.send('flesh_radial_commit', 'glob_raw'), at: [200, 300] },
  'the split view': { size: [1300, 860], open: p => p.exports.flesh_dispatch_shortcut(p.handle, 3), at: [1100, 300], starts: 'up' },
  'a workspace that is the chat': { size: [1300, 860], open: () => {}, snap: { a2ui_jsonl: chat(60, onlyChat) }, at: [700, 300], starts: 'up' },
  "a subagent's page": { size: [1300, 860], open: p => { p.press('Expand subagents'); p.press(/helper/) }, snap: { is_running: false, subagents: [helper()] }, at: [700, 300], agent: true },
  "a subagent's page, phone": { size: [400, 820], open: p => { p.press('Open menu'); p.press('Expand subagents'); p.press(/helper/) }, snap: { is_running: false, subagents: [helper()] }, at: [200, 300], agent: true },
}
for (const [name, view] of Object.entries(views)) for (const waiting of [0, 2]) {
  const [w, h] = view.size, page = await openPage(wasm, w, h), what = `${name}, ${waiting} queued`
  page.send('flesh_apply_snapshot', { ...base, queue: queue(waiting), queue_paused: view.agent && waiting > 0, ...view.snap })
  view.open(page)
  settle(page)
  const check = (when, seen) => {
    const got = look(settle(page), h)
    say(!!got.bar === !seen, `${what}, ${when}: the bar is ${got.bar ? 'there' : 'gone'}`)
    say(got.stops.length === 1, `${what}, ${when}: ${got.stops.length} Stop buttons on screen`)
    say(got.queued === waiting > 0, `${what}, ${when}: the queue is ${got.queued ? 'there' : 'gone'}`)
    if (seen && !waiting) say(!got.tray, `${what}, ${when}: an empty box of ${got.tray?.h} px stands above the composer`)
    if (waiting && got.tray) {
      const first = got.f.runs.find(r => /^QUEUED/.test(r.text))
      if (seen) say(first.y - got.tray.y < 20, `${what}, ${when}: ${Math.round(first.y - got.tray.y)} px of nothing above the queue`)
    }
    if (got.stops[0]) say(got.stops[0].rect[2] === 28 && got.stops[0].rect[3] === 28, `${what}, ${when}: Stop is ${got.stops[0].rect.slice(2)}`)
    return got
  }
  if (view.starts === 'up') { check('at its start', false); wheel(page, view.at, -9000) }
  const end = check('at its end', true)
  // The button stands on the last line of the card, at its right end
  const line = end.f.runs.filter(r => r.text === 'Thinking').at(-1), stop = end.stops[0]
  say(line && stop && Math.abs(line.y + line.h / 2 - stop.rect[1] - 14) < 3 && stop.rect[0] > line.x + line.w, `${what}: Stop is not at the right of the last line`)
  wheel(page, view.at, 700)
  check('scrolled up', false)
  wheel(page, view.at, -9000)
  check('back at its end', true)
  // Stop from the card
  const button = look(settle(page), h).stops[0]
  if (button) {
    while (page.read('flesh_pop_outbound')) { /* only what follows */ }
    page.tap(button.rect[0] + 14, button.rect[1] + 14)
    const sent = page.read('flesh_pop_outbound')
    say(/cancel/.test(sent), `${what}: Stop sent "${sent.slice(0, 80)}"`)
    let popped = 0
    for (let i = 0; i < 60; i++) if (look(page.frame(), h).bar || page.frame().runs.some(r => /FLATLINE|STOPPED/.test(r.text))) popped++
    say(!popped || view.agent, `${what}: the bar came for ${popped} frames after Stop`)
  }
  page.close()
}

{ // Scrolling slowly over the edge and resting there: the bar moves once each way and the text never jumps
  const page = await openPage(wasm, 1300, 860)
  page.send('flesh_apply_snapshot', base); page.send('flesh_radial_commit', 'glob_raw'); settle(page)
  let was = false, flips = 0
  const mark = f => f.runs.find(r => /line 5[0-9] of/.test(r.text)), pass = (n, by) => {
    for (let i = 0; i < n; i++) {
      const before = mark(page.frame())
      if (by) { page.event(EV.move, 0, 700, 300); page.event(EV.scroll, 0, 0, by) }
      const f = page.frame(), after = f.runs.find(r => r.text === before?.text), bar = !!look(f, 860).bar
      if (before && after) say(Math.abs(after.y - before.y - by) < 1.1, `the text moved by ${after.y - before.y} px for ${by} px of scrolling`)
      if (bar !== was) { flips++; was = bar }
    }
  }
  pass(60, 2); pass(60, 0)
  say(flips === 1, `scrolling up over the edge moved the bar ${flips} times`)
  flips = 0
  // Every place around the edge, a second in each: it may settle once
  for (let i = 0; i < 40; i++) { const at = flips; pass(1, -2); pass(20, 0); say(flips - at <= 1, `the bar moved ${flips - at} times while the chat rested`) }
  say(flips === 1, `scrolling back over the edge moved the bar ${flips} times`)
  page.close()
}

{ // While the bar folds and unfolds, a chat at its end stays there
  const page = await openPage(wasm, 1300, 860)
  page.send('flesh_apply_snapshot', { ...base, is_running: false, live_activities: [] }); page.send('flesh_radial_commit', 'glob_raw'); settle(page)
  const pinned = f => { const s = id => f.surfaces.find(x => x.slotId === id).rect, view = s(9001), end = s(CHAT_END); return Math.abs(end[1] + 1 - view[1] - view[3]) < 1.5 }
  page.send('flesh_apply_snapshot', { ...base, live_activities: [] })
  let shown = 0
  for (let i = 0; i < 40; i++) { const f = page.frame(); if (f.runs.some(r => /Thinking · /.test(r.text))) shown++; say(pinned(f), `frame ${i} of a new run: the chat left its end`) }
  say(!shown, `the bar came for ${shown} frames at the start of a run on screen`)

  // The reply moves into the chat: nothing pops up, and a run that takes long to finish says so with Stop beside it
  page.send('flesh_apply_event', { type: 'reply', d: { logs: ['< The answer'] } })
  let early = 0
  for (let i = 0; i < 38; i++) { const f = page.frame(); if (look(f, 860).stops.length || f.runs.some(r => /Finishing up|Responding/.test(r.text))) early++; say(pinned(f), `frame ${i} after the reply: the chat left its end`) }
  say(!early, `something about the run showed for ${early} frames after the reply`)
  const late = look(settle(page), 860)
  say(late.f.runs.filter(r => r.text === 'Finishing up').length === 1 && late.stops.length === 1 && !late.bar, `a run that takes long to finish: ${late.stops.length} Stop buttons, the bar is ${late.bar ? 'there' : 'gone'}`)
  page.close()
}

{ // The workspace has no live card, so the bar comes at once and leads to the chat
  const page = await openPage(wasm, 1300, 860)
  page.send('flesh_apply_snapshot', { ...base, is_running: false }); settle(page)
  say(!look(settle(page), 860).bar, 'the workspace shows a bar without a run')
  page.send('flesh_apply_snapshot', base)
  let first = 0
  for (let i = 1; i < 40 && !first; i++) if (look(page.frame(), 860).bar) first = i
  say(first && first <= 4, `the bar came after ${first} frames in the workspace`)
  page.send('flesh_apply_snapshot', { ...base, subagents: [helper()] }); settle(page)
  page.press('Expand subagents'); page.press(/helper/)
  say(look(settle(page), 860).bar?.text.startsWith('Main · '), "the main chat's run has no bar on a subagent's page")
  page.close()
}
if (bad) console.log(`${bad} of ${checked} checks failed`)
else console.log(`ok: ${checked} checks, the activity bar is there only when it is needed`)
process.exit(bad ? 1 : 0)
