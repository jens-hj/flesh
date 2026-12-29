#!/usr/bin/env node
// Draws the chat without a browser and checks that its end stays readable above the composer, whatever waits there:
//   node scripts/test-chat-end.mjs [surface.wasm] [--list]
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { EV } from '../apps/web/ui-web/abi.js'
import { boxes, openPage } from './page.mjs'

const here = file => fileURLToPath(new URL(file, import.meta.url))
const args = process.argv.slice(2), list = args.includes('--list')
const wasm = readFileSync(args.find(a => !a.startsWith('--')) ?? here('../apps/web/surface.wasm'))
const snapshot = JSON.parse(readFileSync(here('fixtures/corners.json'), 'utf8'))
const VIEW = 9001, CHAT_TOP = 9002, CHAT_END = 9003 // layout probes, see `sync_chat_scroll_after_step`
const LAST = 'line 59 of the chat'
const CLEAR = 16 // at least this far between the chat and what floats over it
const LEFT = 0.15 // part of the window that the chat keeps

// A long chat, so that there is something to scroll
const lines = snapshot.a2ui_jsonl.split('\n').map(line => {
  const m = JSON.parse(line), agent = m.updateDataModel?.surfaceId === 'agent-console' && m.updateDataModel.value.agent
  if (agent) agent.logs = Array.from({ length: 60 }, (_, i) => `${i % 2 ? '<' : '>'} line ${i} of the chat`)
  return JSON.stringify(m)
}).join('\n')
const queue = n => Array.from({ length: n }, (_, i) => ({ ...snapshot.queue[i % 3], id: 50 + i }))
const quotes = (p, n, from = 1) => { for (let i = 0; i < n; i++) p.send('flesh_add_citation', { id: `quote-${from + i}`, source: 'agent', text: 'A quoted line', context: '' }) }
const file = (p, n, is_image) => p.send('flesh_add_attachment', { id: `att-${n}`, name: is_image ? 'image.png' : 'notes.txt', size: 2048, is_image })
const openSchedules = p => p.press(/scheduled, next/)
const goal = p => p.send('flesh_radial_commit', 'glob_goal')

const FULL = 'five quotes, an image, ten queued and the goal editor'
const states = {
  'nothing': [0],
  'one quote': [0, p => quotes(p, 1)],
  'five quotes': [0, p => quotes(p, 5)],
  'forty quotes': [0, p => quotes(p, 40)],
  'two images and a file': [0, p => { file(p, 1, true); file(p, 2, true); file(p, 3, false) }],
  'three queued': [3],
  'twenty queued': [20],
  'goal editor': [0, goal],
  'the scheduled messages open': [0, openSchedules],
  'five quotes, ten queued and the scheduled messages open': [10, p => { quotes(p, 5); openSchedules(p) }],
  [FULL]: [10, p => { quotes(p, 5); file(p, 1, true); goal(p) }],
}
let bad = 0, checked = 0
const say = (ok, text) => { checked++; if (!ok) bad++; if (!ok || list) console.log(ok ? '✔' : '✖', text) }

/** Where the last line of the chat ends, where the things floating over it start, and where the end of the scrolled area is. */
function look(page) {
  const f = page.draw(), slot = id => f.surfaces.find(s => s.slotId === id).rect
  const line = f.runs.filter(r => r.text.includes(LAST)).at(-1)
  // The composer, and the boxes as wide as it that are stacked on it with 8 px between them
  const all = boxes(f), composer = all.filter(b => b.r[0] === 24).at(-1)
  let top = composer.y
  for (const b of all.filter(b => Math.abs(b.w - composer.w) < 1).sort((a, b) => b.y - a.y)) if (top - b.y - b.h > -.1 && top - b.y - b.h < 9) top = b.y
  const view = slot(VIEW)
  return { last: line ? line.y + line.h : NaN, top, start: slot(CHAT_TOP)[1], pinned: Math.abs(slot(CHAT_END)[1] + 1 - view[1] - view[3]) < 1.5 }
}

for (const [w, h] of [[1300, 860], [1300, 560], [400, 820]]) for (const [name, [queued, add]] of Object.entries(states)) {
  if (h < 600 && name === FULL) continue // there is no room for all of it in a low window
  const page = await openPage(wasm, w, h), what = `${name}, ${w}×${h}`
  const snap = { ...snapshot, a2ui_jsonl: lines, queue: queue(queued), is_running: queued > 0 }
  if (page.send('flesh_apply_snapshot', snap) === 0) throw Error('The page refused the test data')
  page.send('flesh_radial_commit', 'glob_raw')
  look(page)
  const check = when => {
    const { last, top, pinned } = look(page)
    say(pinned, `${what}${when}: the chat is at its end`)
    say(last + CLEAR <= top, `${what}${when}: the last line ends at ${Math.round(last)}, the first thing over the chat starts at ${Math.round(top)}`)
    say(top >= h * LEFT, `${what}${when}: the chat keeps ${Math.round(top)} of ${h} px`)
  }
  add?.(page)
  check('')
  if (name.includes('quote')) { page.press('Remove citation'); check(', one quote removed') }
  page.close()
}
{ // Popups lie over the chat: it does not move when one opens
  const page = await openPage(wasm, 1300, 860)
  page.send('flesh_apply_snapshot', { ...snapshot, a2ui_jsonl: lines, queue: [], is_running: false })
  page.send('flesh_radial_commit', 'glob_raw')
  const before = look(page)
  const trigger = page.draw().controls.find(c => /^Claude · /.test(c.name || c.value))
  page.tap(trigger.rect[0] + 20, trigger.rect[1] + 10)
  const after = look(page)
  say(page.draw().surfaces.some(s => s.slotId === 9005) && Math.abs(after.last - before.last) < 1, `the model picker moves the chat by ${Math.round(after.last - before.last)} px`)
  page.close()
}
{ // Someone reading further up is not moved
  const page = await openPage(wasm, 1300, 860)
  page.send('flesh_apply_snapshot', { ...snapshot, a2ui_jsonl: lines, queue: [], is_running: false })
  page.send('flesh_radial_commit', 'glob_raw')
  look(page)
  page.event(EV.move, 0, 700, 300); page.event(EV.scroll, 0, 0, 400)
  const before = look(page)
  quotes(page, 5)
  const after = look(page)
  say(!before.pinned && Math.abs(after.start - before.start) < 1, `scrolled up: adding quotes moves the chat by ${Math.round(after.start - before.start)} px`)
  page.close()
}
// When the latest 80 lines roll forward, the same message stays under the reader's eyes.
for (const agentView of [false, true]) {
  const page = await openPage(wasm, 1440, 900)
  const logs = Array.from({ length: 100 }, (_, i) => `message-${i}`)
  const long = lines.split('\n').map(line => {
    const m = JSON.parse(line), agent = m.updateDataModel?.surfaceId === 'agent-console' && m.updateDataModel.value.agent
    if (agent) agent.logs = logs
    return JSON.stringify(m)
  }).join('\n')
  const view = agentView ? 'agent' : 'main'
  const extra = 'An extra reply'
  const agent = { id: 'ag-1', handle: 'helper', title: 'helper', project_id: 'alpha', project_path: '/home/me/alpha',
    workspace_thread_id: 'main/alpha', status: 'running', task: 'example', logs }
  const snap = { ...snapshot, a2ui_jsonl: long, queue: [], is_running: true, subagents: agentView ? [agent] : [] }
  page.send('flesh_apply_snapshot', snap)
  if (agentView) { page.press('Expand subagents'); page.press(/helper/) }
  else page.send('flesh_radial_commit', 'glob_raw')
  page.draw()
  page.event(EV.move, 0, 810, 260); page.event(EV.scroll, 0, 0, 510)
  const anchor = page.draw().runs.find(r => r.text.startsWith('message-') && r.y > 140 && r.y < 470)
  if (agentView) { logs.push(extra); page.send('flesh_apply_snapshot', snap) }
  else page.send('flesh_apply_event', { type: 'reply', d: { logs: [extra] } })
  const after = page.draw().runs.find(r => r.text === anchor.text)
  say(after && Math.abs(after.y - anchor.y) < 1, `a completed reply preserves the visible message in a long ${view} chat`)
  page.send('flesh_radial_commit', 'chat_scroll_bot')
  say(look(page).pinned, `return to the end of a long ${view} chat after a reply`)
  page.close()
}
if (bad) console.log(`${bad} of ${checked} checks failed`)
else console.log(`ok: ${checked} checks, the end of the chat stays in view`)
process.exit(bad ? 1 : 0)
