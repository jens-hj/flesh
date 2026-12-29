#!/usr/bin/env node
// Draws FLESH without a browser and checks what the chat shows of its log, with "Show event logs" off and on:
//   node scripts/test-chat-lines.mjs [surface.wasm]
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { boxes, control, openPage } from './page.mjs'

const here = file => fileURLToPath(new URL(file, import.meta.url))
const wasm = readFileSync(process.argv[2] ?? here('../apps/web/surface.wasm'))
const snapshot = JSON.parse(readFileSync(here('fixtures/corners.json'), 'utf8'))
let bad = 0, checked = 0
const say = (ok, text) => { checked++; if (!ok) { bad++; console.log('✖', text) } }

const V = '[Claude Code · Opus 5.6]'
const events = [
  '[Claude Code] Claude finished', '[subagent] Spawned @helper (ag-1, codex) for worker', '[worktree] /tmp/tree (branch flesh/helper)',
  `>> DISPATCH ${V} first question`, `>> STEER ${V} interrupting active turn -> second question`, '[Claude Code] Interrupted (steered)',
  '[subagent] Messaged @helper [steered (interrupting)]: look at this', '[subagent] @helper (ag-1) completed: all good',
]
const log = [
  events[3], `> ${V} first question`, events[4], '[work] Worked for 5s · Ran 1 command\n- command Run ls', 'I had begun with it', events[5],
  `> [STEER] ${V} second question`, events[0], 'First answer', events[1], events[2], events[6], events[7],
  '[subagent] @other (ag-2) failed: the build broke', '✕ No such provider', '[Claude Code] Claude exited with code 1',
  '[message not applied] the panel is gone', '[FLESH] Restarted while a run was going on', 'Second answer',
]
const kept = [/^first question$/, /Worked for 5s/, /I had begun with it/, /^second question$/, /First answer/, /@other .* failed/, /No such provider/, /exited with code 1/, /not applied/, /\[FLESH\]/, /Second answer/]
const EVENT = /DISPATCH|^STEER$|interrupting active turn|Claude finished|Spawned|Messaged|\[worktree\]|Interrupted \(steered\)|completed: all good/
const chat = logs => snapshot.a2ui_jsonl.split('\n').map(line => {
  const m = JSON.parse(line), agent = m.updateDataModel?.surfaceId === 'agent-console' && m.updateDataModel.value.agent
  if (agent) agent.logs = logs
  return JSON.stringify(m)
}).join('\n')
const base = { ...snapshot, queue: [], schedules: [], is_running: false, live_activities: [], live_stream_text: '', user_prompts: [] }
const main = (logs, on) => ({ ...base, a2ui_jsonl: chat(logs), settings: { ...snapshot.settings, show_event_logs: on } })
const agent = (logs, on) => ({ ...main([], on), subagents: [{ id: 'ag-1', handle: 'helper', title: 'helper', project_id: 'alpha', project_path: '/home/me/alpha', parent_id: '', workspace_thread_id: 'main/alpha', status: 'idle', task: 'x', logs }] })
const openAgent = p => { if (control(p.draw(), 'Open menu')) p.press('Open menu'); p.press('Expand subagents'); p.press(/helper/) }
const raw = p => p.send('flesh_radial_commit', 'glob_raw')
const views = {
  'the chat': [1300, 2400, main, raw], 'the chat, phone': [400, 2600, main, raw],
  'the split view': [1500, 2400, main, p => p.exports.flesh_dispatch_shortcut(p.handle, 3)],
  "a subagent's page": [1300, 2400, agent, openAgent], "a subagent's page, phone": [400, 2600, agent, openAgent],
}
const texts = f => f.runs.map(r => r.text)
for (const [name, [w, h, snap, open]] of Object.entries(views)) {
  const page = await openPage(wasm, w, h)
  page.send('flesh_apply_snapshot', snap(log, false)); open(page); page.draw()
  let f = page.draw()
  const shows = texts(f)
  for (const line of kept) say(shows.filter(t => line.test(t)).length === 1, `${name}: ${line} shows ${shows.filter(t => line.test(t)).length} times`)
  for (const t of shows) say(!EVENT.test(t), `${name}: "${t}" shows without event logs`)
  // Where a line is left out, the next one closes up
  const y = re => f.runs.find(r => re.test(r.text)).y
  const gap = y(/@other .* failed/) - y(/First answer/)
  say(gap > 10 && gap < 40, `${name}: ${gap} px from the answer to the next line that shows`)
  // The switch works at once and on old lines
  page.send('flesh_apply_snapshot', snap(log, true)); page.draw()
  const all = texts(page.draw())
  for (const re of [/Claude finished/, /Spawned @helper/, /\[worktree\]/, /Interrupted \(steered\)/, /Messaged @helper/, /completed: all good/, /DISPATCH/, /^STEER$/]) say(all.some(t => re.test(t)), `${name}: ${re} is missing with event logs`)
  for (const line of kept) say(all.some(t => line.test(t)), `${name}: ${line} is missing with event logs`)
  page.send('flesh_apply_snapshot', snap(log, false)); page.draw()
  say(texts(page.draw()).join('\n') === shows.join('\n'), `${name}: switching back shows something else`)
  page.close()
}

{ // Hidden lines do not count towards "Show earlier messages"
  const page = await openPage(wasm, 1300, 860), many = Array.from({ length: 70 }, (_, i) => [`> ${V} question ${i}`, events[0]]).flat()
  page.send('flesh_apply_snapshot', main(many, false)); raw(page); page.draw()
  say(!texts(page.draw()).some(t => /earlier/.test(t)), '70 messages with 70 hidden lines ask to show earlier ones')
  page.close()
}

{ // The switch stands in the settings, with a sentence, and sends the change
  for (const [w, h] of [[1300, 1400], [400, 2200]]) {
    const page = await openPage(wasm, w, h)
    page.send('flesh_apply_snapshot', main(log, false)); page.press('Settings')
    if (!control(page.draw(), 'Show event logs')) page.press(w < 780 ? 'Style' : 'Appearance & Layout')
    const f = page.draw()
    say(f.runs.some(r => r.text === 'Show event logs'), `${w} px: the settings have no switch for it`)
    const c = control(f, 'Show event logs')
    if (c) {
      while (page.read('flesh_pop_outbound')) { /* only what follows */ }
      page.press('Show event logs')
      const sent = page.read('flesh_pop_outbound')
      say(/show_event_logs\\*":true/.test(sent), `${w} px: the switch sent "${sent.slice(0, 80)}"`)
    }
    page.close()
  }
}

console.log(bad ? `${bad} of ${checked} checks failed` : `ok: ${checked} checks`)
process.exit(bad ? 1 : 0)
