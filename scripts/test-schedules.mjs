#!/usr/bin/env node
// Draws the composer without a browser and checks that scheduled messages stay behind their clock until someone opens them:
//   node scripts/test-schedules.mjs [surface.wasm]
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { boxes, control, openPage } from './page.mjs'

const here = file => fileURLToPath(new URL(file, import.meta.url))
const wasm = readFileSync(process.argv[2] ?? here('../apps/web/surface.wasm'))
const snapshot = JSON.parse(readFileSync(here('fixtures/corners.json'), 'utf8'))
const NOW = 1800000000, CLOCK = /scheduled, next|^Scheduled: /
const long = ['claude', 'antigravity', 'opencode', 'codex'] // names of different length share the toolbar with the clock
let bad = 0, checked = 0
const say = (ok, text) => { checked++; if (!ok) { bad++; console.log('✖', text) } }

const lines = snapshot.a2ui_jsonl.split('\n').map(line => {
  const m = JSON.parse(line), agent = m.updateDataModel?.surfaceId === 'agent-console' && m.updateDataModel.value.agent
  if (agent) agent.logs = Array.from({ length: 60 }, (_, i) => `< line ${i} of the chat`)
  return JSON.stringify(m)
}).join('\n')
const items = n => Array.from({ length: n }, (_, i) => ({ ...snapshot.schedules[i % 2], id: `sch-${i}`, title: `Message ${i}`, next_run_unix: NOW + 480 * (3 - i % 3) }))

for (const [w, h] of [[1300, 860], [400, 820], [390, 800]]) for (const agent of [false, true]) {
  const page = await openPage(wasm, w, h), what = `${agent ? 'subagent, ' : ''}${w}×${h}`
  const show = (n, more) => { page.send('flesh_apply_snapshot', { ...snapshot, a2ui_jsonl: lines, queue: [], is_running: false, schedules: items(n), ...more }); page.send('flesh_set_clock', { now: NOW, offset_min: 60 }) }
  const helper = { id: 'ag-1', handle: 'helper', title: 'helper', project_id: 'alpha', project_path: '/home/me/alpha', parent_id: '', workspace_thread_id: 'main/alpha', status: 'idle', task: 'x', logs: Array.from({ length: 60 }, (_, i) => `< line ${i} of the chat`) }
  const look = () => {
    const f = page.draw(), clock = control(f, CLOCK), composer = boxes(f).filter(b => b.r[0] === 24).at(-1)
    const last = f.runs.filter(r => /line 59 of/.test(r.text)).at(-1)
    return { clock, name: clock && (clock.name || clock.value), rows: f.runs.filter(r => /^Message \d/.test(r.text)).length, composer, last: last ? last.y + last.h : NaN,
      top: Math.min(composer.y, ...f.runs.filter(r => /^Message \d/.test(r.text)).map(r => r.y - 12)), frame: f }
  }
  const more = agent ? { subagents: [helper] } : {}
  show(0, more)
  if (agent) { if (w < 780) page.tap(25, 24); page.press('Expand subagents'); page.press(/helper/) } else page.send('flesh_radial_commit', 'glob_raw')
  const none = look()
  say(!none.clock && !none.rows, `${what}: nothing scheduled, but there is a clock or a list`)
  for (const n of [1, 3]) {
    show(n, more)
    const folded = look()
    say(folded.clock, `${what}, ${n}: no clock`)
    if (!folded.clock) continue
    say(folded.rows === 0, `${what}, ${n}: the list is open by itself`)
    say(folded.last === none.last, `${what}, ${n}: the chat moved from ${none.last} to ${folded.last} for a folded list`)
    say(folded.name === (n === 1 ? 'Scheduled: Message 0, today 09:24' : '3 scheduled, next today 09:08'), `${what}, ${n}: the clock says "${folded.name}"`)
    page.press(CLOCK)
    const open = look()
    say(open.rows === n && open.top < open.composer.y, `${what}, ${n}: ${open.rows} rows after pressing the clock`)
    say(open.last + 16 <= open.top && open.last > 60, `${what}, ${n}: the chat ends at ${open.last}, the list starts at ${open.top}`)
    page.press(CLOCK)
    const closed = look()
    say(closed.rows === 0 && closed.last === none.last, `${what}, ${n}: ${closed.rows} rows after pressing again, the chat ends at ${closed.last}`)
  }
  // The last one is cancelled while the list is open: the next one stays folded
  if (look().clock) page.press(CLOCK)
  show(0, more); look(); show(1, more)
  say(look().rows === 0, `${what}: a new message opened the list`)
  page.close()
}
const widths = new Map()
// Everything in the toolbar fits, also with the longest names and the button that only phones have
for (const w of [390, 1300]) for (const provider of long) for (const n of [1, 3, 12]) for (const running of [false, true]) {
  const page = await openPage(wasm, w, 800)
  page.send('flesh_apply_snapshot', { ...snapshot, queue: [], is_running: running, active_provider_id: provider, schedules: items(n) })
  page.send('flesh_set_clock', { now: NOW, offset_min: 60 })
  const f = page.draw(), composer = boxes(f).filter(b => b.r[0] === 24).at(-1), goal = control(f, /persistent goal/)
  const row = f.controls.filter(c => goal && Math.abs(c.rect[1] + c.rect[3] / 2 - goal.rect[1] - 16) < 2 && c.rect[0] >= composer.x).map(c => c.rect).sort((a, b) => a[0] - b[0])
  const what = `${w} px, ${provider}, ${n} scheduled${running ? ', running' : ''}`
  // On a phone the harness, the pen and +Queue get a row above the others when they do not all fit in one
  const top = row.length < 5 ? f.controls.map(c => c.rect).filter(r => row[0] && Math.abs(r[1] + r[3] / 2 - row[0][1] + 20) < 6 && r[1] > composer.y && r[3] < 36 && r[2] < 300).sort((a, b) => a[0] - b[0]) : []
  say(!top.length || w < 780, `${what}: the toolbar has two rows`)
  say(row.length + top.length >= (w < 780 && running ? 7 : 6), `${what}: ${row.length + top.length} buttons in the toolbar`)
  for (const line of [row, top]) say(line.every((r, i) => !i || r[0] >= line[i - 1][0] + line[i - 1][2] - .1), `${what}: buttons overlap: ${line.map(r => `${Math.round(r[0])}-${Math.round(r[0] + r[2])}`).join(' ')}`)
  say(Math.max(...[...row, ...top].map(r => r[0] + r[2])) <= composer.x + composer.w - 7, `${what}: the toolbar runs out of the composer`)
  // The model selector is not squeezed: its text is as wide as it is while nothing runs
  const pick = top[0] ?? row[row.length - (w < 780 && running ? 4 : 3)] ?? [0, 0, 0, 0]
  for (const r of f.runs.filter(r => r.x >= pick[0] && r.x < pick[0] + pick[2] && Math.abs(r.y + r.h / 2 - pick[1] - pick[3] / 2) < 12)) {
    const full = running ? widths.get(w + r.text) : r.w
    widths.set(w + r.text, full)
    say(r.w >= full - .5, `${what}: "${r.text}" has ${Math.round(r.w)} of ${Math.round(full)} px`)
  }
  page.close()
}
console.log(bad ? `${bad} of ${checked} checks failed` : `ok: ${checked} checks, scheduled messages stay behind their clock`)
process.exit(bad ? 1 : 0)
