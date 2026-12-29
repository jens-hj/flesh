#!/usr/bin/env node
// Draws FLESH without a browser and checks how steps that used FLESH's own tools look, for every tool the daemon offers:
//   node scripts/test-tool-names.mjs [surface.wasm]
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { openPage } from './page.mjs'

const here = file => fileURLToPath(new URL(file, import.meta.url))
const wasm = readFileSync(process.argv[2] ?? here('../apps/web/surface.wasm'))
const snapshot = JSON.parse(readFileSync(here('fixtures/corners.json'), 'utf8'))
const source = ['mcp', 'control'].map(f => readFileSync(here(`../apps/daemon/${f}.blood`), 'utf8')).join('\n')
const tools = [...new Set([...source.matchAll(/\{\\?"name\\?":\\?"flesh_([a-z_]+)/g)].map(m => m[1]))]
let bad = 0, checked = 0
const say = (ok, text) => { checked++; if (!ok) { bad++; console.log('✖', text) } }
say(tools.length >= 66, `only ${tools.length} tools found in the daemon`)

const WORDMARK = 26, clean = t => t.replace(/\u200B/g, '')
const SPELLINGS = [t => `mcp__flesh__flesh_${t}`, t => `flesh.flesh_${t}`, t => `flesh_${t}`]
const chat = logs => snapshot.a2ui_jsonl.split('\n').map(line => {
  const m = JSON.parse(line), agent = m.updateDataModel?.surfaceId === 'agent-console' && m.updateDataModel.value.agent
  if (agent) agent.logs = logs
  return JSON.stringify(m)
}).join('\n')
const base = { ...snapshot, queue: [], schedules: [], is_running: true, live_stream_text: '', active_phase: 'Using tool' }
const step = (id, title, more) => ({ id, kind: 'tool', title, detail: '', status: 'done', ...more })
/** The texts right of each lettering, on its line. */
const rows = f => f.runs.filter(r => r.face === WORDMARK && r.size < 12).map(l => ({ l, rest: f.runs.filter(r => r !== l && r.x > l.x && r.x < l.x + 300 && Math.abs(r.y + r.h / 2 - l.y - l.h / 2) < 5) }))
const open = async (w, h, snap) => {
  const page = await openPage(wasm, w, h)
  page.send('flesh_apply_snapshot', { ...base, ...snap }); page.send('flesh_radial_commit', 'glob_raw'); page.draw()
  return page
}

for (const [i, spell] of SPELLINGS.entries()) for (let at = 0; at < tools.length; at += 12) {
  const some = tools.slice(at, at + 12), kinds = ['tool', 'read', 'edit', 'search', 'command']
  const page = await open(1300, 1400, { a2ui_jsonl: chat([]), live_activities: some.map((t, n) => step(`t${n}`, spell(t), { kind: kinds[(n + i) % 5] })) })
  const got = rows(page.draw()).map(r => r.rest.map(t => clean(t.text)).join(''))
  say(got.length === some.length, `${got.length} letterings for ${some.length} steps`)
  some.forEach((t, n) => say(got[n]?.toLowerCase() === t.replaceAll('_', ' ') && /^[A-Z]/.test(got[n]), `${spell(t)} shows as "${got[n]}"`))
  page.close()
}

const mixed = [
  step('a', 'Run `ls`', { kind: 'command' }), step('b', 'mcp__flesh__flesh_message_agent · @ship'), step('c', 'mcp__github__pr_create'),
  step('d', 'flesh.flesh_pr_read', { status: 'error' }), step('e', 'flesh_message_agent', { kind: 'thinking' }),
  step('f', 'mcp__flesh__flesh_control · settings.update', { status: 'running', detail: 'more' }),
]
for (const [w, theme_mode, no_gore] of [[1300, 'dark', false], [1300, 'light', false], [1300, 'dark', true], [400, 'dark', false]]) {
  const what = `${w} px, ${theme_mode}${no_gore ? ', Business' : ''}`
  const page = await open(w, 1400, { a2ui_jsonl: chat([]), live_activities: mixed, settings: { ...snapshot.settings, theme_mode, no_gore } })
  const f = page.draw(), got = rows(f), texts = f.runs.map(r => clean(r.text))
  const show = got.map(r => r.rest.map(t => clean(t.text)).join(' ')).join(' | ')
  say(show === 'Message Agent · @ship | PR Read | Control · settings.update', `${what}: ${show}`)
  for (const t of ['mcp__github__pr_create', 'flesh_message_agent', 'Run `ls`']) say(texts.includes(t), `${what}: "${t}" is missing`)
  const inks = got.map(r => String(r.l.ink))
  say(new Set(inks).size === 3, `${what}: done, failed and running look alike`)
  const name = f.controls.find(c => /^FLESH /.test(c.value) && /running/.test(c.value))
  say(name?.value === 'FLESH Control · settings.update, running', `${what}: the row is called "${name?.value}"`)
  for (const { l, rest } of got) {
    say(rest.every(t => t.x >= l.x + l.w), `${what}: a name starts inside the lettering`)
    // Browsers give whole pixels for the height of capitals
    const line = r => r.y + r.h / 2 + Math.ceil(r.size * (r === l ? .65 : .7)) / 2
    say(Math.abs(line(l) - line(rest[0])) < .1, `${what}: the lettering does not stand on the line of the name`)
  }
  page.close()
}

{ // A saved turn shows the same (the latest one is open), and the bar and other plain text say FLESH
  const saved = ['[work] Worked for 5s · Used other tools 2 times\n- tool flesh.flesh_message_agent\n- tool! mcp__flesh__flesh_pr_merge · #12', 'Done']
  const page = await open(1300, 1400, { is_running: false, live_activities: [], a2ui_jsonl: chat(saved) })
  const got = rows(page.draw()).map(r => r.rest.map(t => clean(t.text)).join(' ')).join(' | ')
  say(got === 'Message Agent | PR Merge · #12', `a saved turn shows ${got}`)
  page.close()
  const bar = await openPage(wasm, 1300, 860)
  bar.send('flesh_apply_snapshot', { ...base, a2ui_jsonl: chat(['x']), live_activities: mixed })
  const texts = bar.draw().runs.map(r => clean(r.text))
  say(texts.some(t => /FLESH Control · settings\.update$/.test(t)), `the bar says "${texts.find(t => / · /.test(t))}"`)
  say(!texts.some(t => /flesh_control/.test(t)), 'a raw name shows beside the bar')
  bar.close()
}
// An agent named by its id, tools loaded by their raw names, and totals longer than the phone is wide
for (const w of [1300, 390]) {
  const kinds = ['command', 'read', 'edit', 'search', 'tool', 'command', 'read', 'edit'], open_ = await open(w, 1400, {
    a2ui_jsonl: chat([]), subagents: [{ id: 'ag-5', handle: 'ship', title: 'ship', project_id: 'alpha', project_path: '/home/me/alpha', parent_id: '', status: 'idle', task: '' }],
    live_activities: [
      step('a', 'mcp__flesh__flesh_message_agent · ag-5'), step('b', 'mcp__flesh__flesh_message_agent · ag-77'),
      step('c', 'Search `select:mcp__flesh__flesh_message_agent,mcp__flesh__flesh_merge_agent_queue`', { kind: 'search' }),
      ...kinds.map((kind, n) => step(`k${n}`, `step ${n}`, { kind })),
    ],
  })
  const f = open_.draw(), texts = f.runs.map(r => clean(r.text)), named = rows(f).map(r => r.rest.map(t => clean(t.text)).join(' ')).join(' | ')
  say(named === 'Message Agent · @ship | Message Agent', `${w} px: agents show as "${named}"`)
  say(texts.includes('Load tools · Message Agent, Merge Agent Queue'), `${w} px: loading tools shows as "${texts.find(t => /select|Load/.test(t))}"`)
  const sum = f.runs.find(r => /^Ran 2 commands, /i.test(r.text)), end = sum && (sum.bounds?.[2] ? sum.bounds[0] + sum.bounds[2] : sum.x + sum.w)
  say(sum && end <= w - 12, `${w} px: the totals end at ${end}`)
  open_.close()
}

console.log(bad ? `${bad} of ${checked} checks failed` : `ok: ${checked} checks`)
process.exit(bad ? 1 : 0)
