#!/usr/bin/env node
// Draws FLESH without a browser and follows a steering message from Enter until its turn runs, frame by frame, with the
// states and events that the daemon sends on the way:
//   node scripts/test-steer.mjs [surface.wasm]
// In every frame the message is in the chat exactly once and never in the queue.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { EV } from '../apps/web/ui-web/abi.js'
import { boxes, control, MESH, openPage } from './page.mjs'

const here = file => fileURLToPath(new URL(file, import.meta.url))
const wasm = readFileSync(process.argv[2] ?? here('../apps/web/surface.wasm'))
const snapshot = JSON.parse(readFileSync(here('fixtures/corners.json'), 'utf8'))
let bad = 0, checked = 0
const say = (ok, text) => { checked++; if (!ok) { bad++; if (bad < 60) console.log('✖', text) } }

const V = '[Claude Code · Opus 5.6]', TEXT = 'no, do it the other way', OTHER = 'and keep it short'
const tool = { id: 's1', kind: 'command', title: 'cargo build', detail: '', status: 'running' }
const work = '[work] Worked for 5s · Ran 1 command\n- command cargo build'
const story = [`> ${V} the first question`, '[work] Worked for 9s · Ran 1 command\n- command ls', 'The first answer', `> ${V} the second question`]
const chat = logs => snapshot.a2ui_jsonl.split('\n').map(line => {
  const m = JSON.parse(line), agent = m.updateDataModel?.surfaceId === 'agent-console' && m.updateDataModel.value.agent
  if (agent) agent.logs = logs
  return JSON.stringify(m)
}).join('\n')
const item = (id, prompt, mode, more) => ({ id, prompt, agent: 'claude', model: 'claude-opus-5-6', mode, project_id: snapshot.project_id, prev_prompt: mode === 'steer' ? 'the second question' : '', typed_by: 'owner', attachments: [], citations: [], ...more })
const base = { ...snapshot, queue: [], schedules: [], user_prompts: [], subagents: [], active_run_id: 1, turn_id: 1, queue_paused: false, is_running: true, active_prompt: 'the second question' }
const state = (logs, more) => ({ ...base, a2ui_jsonl: chat(logs), ...more })
const live = { is_thinking: false, active_phase: 'Running command', live_activities: [tool], live_stream_text: 'I had begun to write' }
const none = { is_thinking: true, active_phase: 'Thinking', live_activities: [], live_stream_text: '' }
const settings = { settings: snapshot.settings }
const queueView = s => { const { queue, queue_paused, is_running, subagents, turn_id, active_prompt, live_activities, live_stream_text, active_phase, is_thinking } = s; return { queue, queue_paused, is_running, subagents, turn_id, active_prompt, live_activities, live_stream_text, active_phase, is_thinking, finishing: false, waits_for: '', logs: s.logs } }
const event = (type, d) => ({ type, thread_id: `main/${snapshot.project_id}`, run_id: 'r', d })

/** The rounded card around a line of text. */
const cardOf = (f, run) => boxes(f).filter(b => b.x < run.x && b.y < run.y && b.x + b.w > run.x && b.y + b.h > run.y).sort((a, b) => a.w * a.h - b.w * b.h)[0]
const rowsWith = (f, text) => f.runs.filter(r => r.text.includes(text))

/** Watches every frame from now on. `texts` in the order in which they have to stand. */
function watch(page, what, texts, h) {
  let seen = 0, last = null, jumps = 0
  return {
    look(f, when) {
      seen++
      const label = `${what}, ${when}, frame ${seen}`
      say(!f.runs.some(r => /^QUEUED/.test(r.text) && !/QUEUED FOLLOW-UPS \(1\)/.test(r.text)), `${label}: the queue counts it`)
      say(!f.runs.some(r => r.text === 'STEER'), `${label}: a queue row says STEER`)
      const at = texts.map(t => {
        const rows = rowsWith(f, t)
        say(rows.length === 1, `${label}: "${t}" shows ${rows.length} times`)
        return rows[0]
      })
      if (at.some(r => !r)) return
      for (let i = 1; i < at.length; i++) say(at[i].y > at[i - 1].y, `${label}: the order is wrong`)
      for (const r of at) {
        const card = cardOf(f, r), you = f.runs.find(y => y.text === 'YOU' && Math.abs(y.x - card?.x) < 40 && y.y > card?.y && y.y < r.y)
        say(card && you, `${label}: it does not look like the user's message`)
      }
      const line = f.runs.findLast(r => /^(Thinking|About to start|Working|Running command|Waiting for .*)$/.test(r.text) && r.y > at.at(-1).y)
      const pos = { y: at[0].y, line: line && line.y - at.at(-1).y, stop: !!f.controls.find(c => /^Stop /.test(c.value) && c.rect[1] > at.at(-1).y) }
      if (last && Math.abs(pos.y - last.y) > .6) { jumps++; this.moved.push(`${when}: ${Math.round(pos.y - last.y)} px`) }
      if (last?.stop) say(pos.stop, `${label}: Stop is gone`)
      if (last?.line && pos.line) say(Math.abs(pos.line - last.line) < .6, `${label}: the last line moved by ${pos.line - last.line} px`)
      last = pos
    },
    moved: [],
    get jumps() { return jumps }, get seen() { return seen },
  }
}

const sizes = [[1300, 860], [400, 820]]
const raw = p => p.send('flesh_radial_commit', 'glob_raw')
const put = (page, text) => page.send('flesh_set_prompt', text)
/** Presses the send button and lets no time pass on the way. */
const enter = page => {
  const c = page.sendAt, at = [c[0] + c[2] / 2, c[1] + c[3] / 2]
  page.event(EV.move, 0, ...at); page.event(EV.down, 0, ...at); return page.event(EV.up, 0, ...at)
}
const SEND = /^(Send|Steer now) \(Enter\)$/
/** Settles the page, drops what it asked for so far, and finds the send button. */
const ready = (page, text) => {
  put(page, text); page.sendAt = control(page.draw(), SEND).rect
  while (page.read('flesh_pop_outbound')) { /* only what follows */ }
}

// What the daemon sends after a steer in a running chat, in both orders that happen
const marker = t => `>> STEER ${V} interrupting active turn -> ${t}`
const turn = t => `> [STEER] ${V} ${t}`
const queued = [...story, marker(TEXT)], ended = [...queued, work, 'I had begun to write', '[Claude Code] Interrupted (steered)'], begun = [...ended, turn(TEXT)]
const withLogs = (logs, more) => ({ ...state(logs, more), logs })
const S = {
  sent: withLogs(queued, { ...live, queue: [item(7, TEXT, 'steer')] }),
  ended: withLogs(ended, { ...live, live_activities: [], live_stream_text: '', queue: [item(7, TEXT, 'steer')] }),
  begun: withLogs(begun, { ...none, turn_id: 3, active_prompt: TEXT }),
}
const full = s => p => p.send('flesh_apply_snapshot', { ...s, ...settings })
const part = s => p => p.send('flesh_apply_queue', queueView(s))
const delta = s => p => p.send('flesh_apply_event', event('a2ui_delta', { a2ui_jsonl: s.a2ui_jsonl }))
const status = st => p => p.send('flesh_apply_event', event('thread_update', { thread: { id: `main/${snapshot.project_id}`, project_id: snapshot.project_id, title: 'Main', kind: 'main', status: st } }))
const answered = (body, error = '') => p => p.exports.flesh_sent_answered ? p.send('flesh_sent_answered', { body, error }) : 0
const words = p => p.send('flesh_apply_event', event('stream_delta', { text: '', replace: true, phase: 'Thinking', thinking: true, finishing: false }))
const orders = {
  'the answer first': [['answer', S.sent], ['delta', S.sent], ['delta', S.ended], ['idle'], ['delta', S.begun], ['running'], ['part', S.begun], ['words']],
  'the events first': [['delta', S.sent], ['part', S.sent], ['answer', S.sent], ['part', S.ended], ['part', S.begun], ['delta', S.begun], ['words']],
  'a late queue': [['answer', S.sent], ['delta', S.ended], ['delta', S.begun], ['words'], ['idle'], ['running'], ['part', S.begun]],
  'the start before the answer': [['part', S.begun], ['answer', S.begun], ['words']],
}
for (const [w, h] of sizes) for (const [order, steps] of Object.entries(orders)) for (const pause of [2, 60]) {
  const page = await openPage(wasm, w, h), what = `${w} px, ${order}, ${pause * 16} ms between`
  page.send('flesh_apply_snapshot', { ...withLogs(story, live), ...settings }); raw(page); page.draw(); page.draw()
  ready(page, TEXT); enter(page)
  const eye = watch(page, what, [TEXT], h)
  eye.look(page.frame(), 'after Enter')
  const rpc = JSON.parse(page.read('flesh_pop_outbound') || 'null')
  say(rpc && JSON.parse(rpc.body_json).mode === 'steer', `${what}: nothing was sent`)
  for (let i = 0; i < pause; i++) eye.look(page.frame(), 'waiting for the daemon')
  for (const [kind, s] of steps) {
    if (kind === 'answer') { answered(rpc?.body_json ?? '')(page); full(s)(page) }
    else ({ delta: () => delta(s)(page), part: () => part(s)(page), idle: () => status('idle')(page), running: () => status('running')(page), words: () => words(page) })[kind]()
    for (let i = 0; i < pause; i++) eye.look(page.frame(), `after ${kind}`)
  }
  say(eye.jumps <= 2, `${what}: the message moved ${eye.jumps} times (${eye.moved.join(', ')})`)
  const end = page.draw()
  say(!end.runs.some(r => /cargo build|About to start/.test(r.text)), `${what}: the last turn's steps stand under the new message`)
  page.close()
}

{ // A start that takes long says so, once, below the message
  const page = await openPage(wasm, 1300, 860)
  page.send('flesh_apply_snapshot', { ...withLogs(story, live), ...settings }); raw(page); page.draw()
  ready(page, TEXT); enter(page)
  let first = 0
  for (let i = 0; i < 100; i++) if (page.frame().runs.some(r => r.text === 'About to start')) { first ||= i }
  say(first * 16 > 600 && first * 16 < 900, `the page says that the message is about to start after ${first * 16} ms`)
  part({ ...S.sent, waits_for: 'beta' })(page)
  page.send('flesh_apply_queue', { ...queueView(S.sent), waits_for: 'beta' })
  say(page.draw().runs.some(r => r.text === 'Waiting for beta'), 'the page does not say what the message waits for')
  page.close()
}

{ // Nothing runs: the message stands there at once, and the last line comes with the run
  const page = await openPage(wasm, 1300, 860), quiet = { is_running: false, active_prompt: '', live_activities: [], live_stream_text: '' }
  const calm = story.slice(0, 3)
  page.send('flesh_apply_snapshot', { ...withLogs(calm, quiet), ...settings }); raw(page); page.draw()
  ready(page, TEXT); enter(page)
  const eye = watch(page, 'an idle chat', [TEXT]); eye.look(page.frame(), 'after Enter')
  const body = JSON.parse(page.read('flesh_pop_outbound')).body_json
  answered(body)(page); full(withLogs([...calm, `>> DISPATCH ${V} ${TEXT}`], { ...quiet, queue: [item(7, TEXT, 'steer', { prev_prompt: '' })] }))(page)
  for (let i = 0; i < 6; i++) eye.look(page.frame(), 'in the queue')
  part(withLogs([...calm, `>> DISPATCH ${V} ${TEXT}`, `> ${V} ${TEXT}`], { ...none, turn_id: 2, active_prompt: TEXT }))(page)
  for (let i = 0; i < 6; i++) eye.look(page.frame(), 'running')
  say(!eye.jumps, `an idle chat: the message moved (${eye.moved.join(', ')})`)
  page.close()
}

{ // Two quick ones with another message queued behind them
  const page = await openPage(wasm, 1300, 860), later = item(5, 'and later this', 'queue')
  page.send('flesh_apply_snapshot', { ...withLogs(story, { ...live, queue: [later] }), ...settings }); raw(page); page.draw(); page.draw()
  ready(page, TEXT); enter(page); page.frame()
  put(page, OTHER); enter(page)
  const eye = watch(page, 'two quick ones', [TEXT, OTHER]); eye.look(page.frame(), 'after Enter')
  const [one, two] = [1, 2].map(() => JSON.parse(page.read('flesh_pop_outbound')).body_json)
  const go = (s, when) => { s(page); for (let i = 0; i < 4; i++) eye.look(page.frame(), when) }
  const both = [item(7, TEXT, 'steer'), item(8, OTHER, 'steer'), later], logs = [...queued, marker(OTHER)]
  answered(one)(page); go(full(withLogs(queued, { ...live, queue: [both[0], later] })), 'the first answer')
  answered(two)(page); go(full(withLogs(logs, { ...live, queue: both })), 'the second answer')
  const done = [...logs, work, 'I had begun to write', '[Claude Code] Interrupted (steered)', turn(TEXT), turn(OTHER)]
  go(delta(withLogs(done, {})), 'the new log')
  go(part(withLogs(done, { ...none, turn_id: 4, queue: [later] })), 'the new queue')
  say(page.draw().runs.some(r => r.text === 'QUEUED FOLLOW-UPS (1)'), 'two quick ones: the message behind them left the queue')
  page.close()
}

{ // What still belongs in the queue: queued by hand, and everything while it is paused
  const page = await openPage(wasm, 1300, 860)
  const held = withLogs(queued, { ...live, queue: [item(7, TEXT, 'queue')] })
  page.send('flesh_apply_snapshot', { ...held, ...settings }); raw(page); page.draw()
  let f = page.draw()
  say(f.runs.some(r => r.text === 'QUEUED FOLLOW-UPS (1)') && rowsWith(f, TEXT).length === 1, 'a queued message is not in the queue, or also in the chat')
  page.send('flesh_apply_snapshot', { ...held, queue: [item(7, TEXT, 'steer')], queue_paused: true, is_running: false, ...settings }); page.draw(); f = page.draw()
  say(f.runs.some(r => r.text === 'QUEUED (1) · PAUSED') && rowsWith(f, TEXT).length === 1, 'a paused message is not in the queue, or also in the chat')
  // "Steer now" moves it into the chat at once
  page.send('flesh_apply_snapshot', { ...held, ...settings }); page.press('Steer now')
  f = page.frame()
  const story1 = f => f.runs.some(r => r.text.includes('The first answer'))
  say(!f.runs.some(r => /^QUEUED/.test(r.text)) && rowsWith(f, TEXT).length === 1, `"Steer now" leaves the message in the queue`)
  say(story1(f), '"Steer now" empties the chat')
  // Two that were picked become one message
  page.send('flesh_apply_snapshot', { ...held, queue: [item(7, TEXT, 'queue'), item(8, OTHER, 'queue'), item(9, 'and later this', 'queue')], ...settings }); page.draw()
  page.press(/^Select queued message/, 0); page.press(/^Select queued message/, 0); page.press(/^Steer selected|^Steer now with/)
  f = page.frame()
  say(story1(f) && rowsWith(f, TEXT).length === 1 && rowsWith(f, OTHER).length === 1 && f.runs.some(r => r.text === 'QUEUED FOLLOW-UPS (1)'), 'two picked messages do not move into the chat at once')
  page.close()
}

{ // A message that could not be sent stays, with the reason and its text back in the composer
  const page = await openPage(wasm, 1300, 860)
  page.send('flesh_apply_snapshot', { ...withLogs(story, live), ...settings }); raw(page); page.draw()
  ready(page, TEXT); enter(page); page.frame()
  answered(JSON.parse(page.read('flesh_pop_outbound')).body_json, 'FLESH did not answer')(page)
  full(withLogs(story, live))(page); page.draw()
  const f = page.draw()
  say(f.runs.some(r => /Not sent: FLESH did not answer/.test(r.text)), 'a message that was not sent gives no reason')
  say(rowsWith(f, TEXT).length >= 1, 'a message that was not sent is gone')
  page.close()
}

{ // With a quote, and with drafts: the text leaves the composer at Enter, and comes back once when it was not sent
  const quote = { id: '', source: 'agent', text: 'The first answer', context: '' }, tagged = `${TEXT} [QTE #1]`
  const shown = `> [QTE #1] agent: The first answer\n${tagged}`
  for (const fails of [false, true]) {
    const page = await openPage(wasm, 1300, 860), what = `a quote, ${fails ? 'refused' : 'sent'}`
    page.send('flesh_apply_snapshot', { ...withLogs(story, live), ...settings }); page.send('flesh_apply_mesh_snapshot', MESH); raw(page); page.draw(); page.draw()
    put(page, `${TEXT} `); page.send('flesh_add_citation', quote)
    put(page, `${TEXT} ${page.read('flesh_take_inline_insert')}`) // what the input box does
    page.sendAt = control(page.draw(), SEND).rect
    const report = page.read('flesh_drafts_changed')
    say(JSON.parse(report).changed[0]?.draft.text.trim() === tagged, `${what}: the draft is ${report}`)
    while (page.read('flesh_pop_outbound')) { /* only what follows */ }
    enter(page)
    const eye = watch(page, what, [TEXT]); eye.look(page.frame(), 'after Enter')
    const rpc = JSON.parse(page.read('flesh_pop_outbound'))
    say(rpc.sent > 0, `${what}: the request does not name its draft`)
    say(page.read('flesh_get_prompt') === '', `${what}: the composer still has "${page.read('flesh_get_prompt')}"`)
    const waits = item(7, tagged, 'steer', { citations: [{ ...quote, id: 'QTE #1' }] })
    if (fails) {
      answered(rpc.body_json, 'No')(page); page.exports.flesh_draft_settled(page.handle, rpc.sent, 0); page.draw()
      say(page.read('flesh_get_prompt').trim() === tagged, `${what}: the text did not come back`)
      say(!page.draw().controls.some(c => /^Other draft/.test(c.value || c.name)), `${what}: it came back twice`)
    } else {
      answered(rpc.body_json)(page); page.exports.flesh_draft_settled(page.handle, rpc.sent, 1)
      const go = (s, when) => { s(page); for (let i = 0; i < 6; i++) eye.look(page.frame(), when) }
      const said = [...story, marker(tagged)], over = [...said, ...ended.slice(queued.length)]
      go(full(withLogs(said, { ...live, queue: [waits] })), 'in the queue')
      go(delta(withLogs([...over, turn(shown)], {})), 'the new log')
      go(part(withLogs([...over, turn(shown)], { ...none, turn_id: 3, active_prompt: tagged })), 'running')
    }
    page.close()
  }
}

{ // An agent's page: the same from its own queue and log
  const page = await openPage(wasm, 1300, 860)
  const user = t => `[Message from @user]: ${t}`, log = ['[work] Worked for 9s · Ran 1 command\n- command ls', 'My first words']
  const node = more => ({ id: 'ag-1', handle: 'helper', title: 'helper', project_id: snapshot.project_id, project_path: '/home/me/alpha', parent_id: '', workspace_thread_id: `main/${snapshot.project_id}`, status: 'running', task: 'x', active_phase: 'Thinking', is_thinking: true, live_activities: [{ ...tool }], live_stream_text: 'half a word', logs: log, message_queue: [], ...more })
  const quiet = { is_running: false, live_activities: [], live_stream_text: '' }, snap = more => ({ ...withLogs(story, { ...quiet, subagents: [node(more)] }), ...settings })
  page.send('flesh_apply_snapshot', snap()); page.press('Expand subagents'); page.press(/helper/); page.draw(); page.draw()
  ready(page, TEXT); enter(page)
  const eye = watch(page, "an agent's page", [TEXT]); eye.look(page.frame(), 'after Enter')
  const rpc = JSON.parse(page.read('flesh_pop_outbound'))
  say(rpc.endpoint === '/api/agents/message', `an agent's page sent ${rpc.endpoint}`)
  const go = (s, when) => { page.send('flesh_apply_snapshot', s); for (let i = 0; i < 6; i++) eye.look(page.frame(), when) }
  const waits = [{ id: 7, from_id: '', from_handle: 'user', body: user(TEXT), mode: 'steer', prev_prompt: 'x', delivered: false }]
  answered(rpc.body_json)(page)
  go(snap({ logs: [...log, `>> [STEER] ${user(TEXT)}`], message_queue: waits }), 'in the queue')
  go(snap({ logs: [...log, `>> [STEER] ${user(TEXT)}`, work, 'half a word', '[interrupted for steering]'], message_queue: waits, status: 'idle', live_activities: [], live_stream_text: '' }), 'stopped')
  go(snap({ logs: [...log, work, 'half a word', '[interrupted for steering]', `>> [STEER] ${user(TEXT)}`], live_activities: [], live_stream_text: '' }), 'running')
  page.close()
}

console.log(bad ? `${bad} of ${checked} checks failed` : `ok: ${checked} checks`)
process.exit(bad ? 1 : 0)
