#!/usr/bin/env node
// Quotes into a message, removes them, undoes that, changes a queued message and sends, without a browser:
//   node scripts/test-quotes.mjs [surface.wasm]
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { control, MESH, openPage } from './page.mjs'

const here = file => fileURLToPath(new URL(file, import.meta.url))
const wasm = readFileSync(process.argv[2] ?? here('../apps/web/surface.wasm'))
const snapshot = JSON.parse(readFileSync(here('fixtures/corners.json'), 'utf8'))
let bad = 0, checked = 0
const say = (ok, text) => { checked++; if (!ok) { bad++; console.log('✖', text) } }
const same = (got, want, text) => say(JSON.stringify(got) === JSON.stringify(want), `${text}: ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`)

const helper = { id: 'ag-1', handle: 'helper', title: 'helper', project_id: 'alpha', project_path: '/home/me/alpha', workspace_thread_id: 'main/alpha', status: 'running', task: 'x', logs: ['>> [STEER] [Message from @user]: Go on', 'The helper is done'] }
const logs = ['> [Claude Code · Opus] How do I share it?', 'An atomic is enough for a counter.']
const chat = snapshot.a2ui_jsonl.split('\n').map(line => {
  const m = JSON.parse(line), agent = m.updateDataModel?.surfaceId === 'agent-console' && m.updateDataModel.value.agent
  if (agent) agent.logs = logs
  return JSON.stringify(m)
}).join('\n')

async function open(w, h, agent) {
  const page = await openPage(wasm, w, h), e = page.exports, handle = window.__fleshWasm.handle
  if (page.send('flesh_apply_snapshot', { ...snapshot, a2ui_jsonl: chat, schedules: [], queue: [], subagents: agent ? [helper] : [] }) === 0) throw Error('The page refused the test data')
  if (agent) { if (w < 780) page.tap(25, 24); page.press('Expand subagents'); page.press(/helper/) } else page.send('flesh_radial_commit', 'glob_raw')
  while (page.read('flesh_pop_outbound')) { /* requests from opening the page */ }
  // The page's input box: what is typed goes in, and what the app wants inserted lands behind it
  const type = text => {
    const bytes = new TextEncoder().encode(text), ptr = e.blood_alloc(bytes.length || 1, 16) >>> 0
    new Uint8Array(e.memory.buffer, ptr, bytes.length).set(bytes)
    e.flesh_set_prompt(handle, ptr, bytes.length, 38)
    e.blood_free(ptr, bytes.length || 1)
  }
  return Object.assign(page, {
    type, text: () => page.read('flesh_get_prompt'),
    quote(text, more = {}) { page.send('flesh_add_citation', { id: '', source: 'agent', text, context: '', ...more }); page.land() },
    land() { const tok = page.read('flesh_take_inline_insert'); if (tok) type(`${page.text().trimEnd()} ${tok} `.trimStart()) },
    rows: () => page.draw().runs.filter(r => /^QTE #\d+ · /.test(r.text)).map(r => r.text),
    sent: () => { const got = JSON.parse(page.read('flesh_pop_outbound') || 'null'); return got && { path: got.endpoint, ...JSON.parse(got.body_json) } },
  })
}

for (const [w, h] of [[1300, 860], [400, 820]]) {
  const at = `${w}×${h}`
  { // Number, remove, undo
    const p = await open(w, h)
    p.type('Why')
    p.quote('An atomic is enough')
    same(p.text(), 'Why [QTE #1] ', `${at}, one quote`)
    p.type('Why [QTE #1] and')
    p.quote('second', { source: 'user' })
    p.type('Why [QTE #1] and [QTE #2] now')
    same(p.rows(), ['QTE #1 · AGENT', 'QTE #2 · YOU'], `${at}, the rows above the text`)
    p.type('Why and [QTE #2] now')
    same(p.rows(), ['QTE #2 · YOU'], `${at}, its tag deleted`)
    p.type('Why [QTE #1] and [QTE #2] now')
    same(p.rows(), ['QTE #1 · AGENT', 'QTE #2 · YOU'], `${at}, undone`)
    p.type('Why [QTE #1] and [QTE #2] or [QTE #2]')
    p.type('Why [QTE #1] and [QTE #2] or')
    same(p.rows().length, 2, `${at}, one of two equal tags deleted`)
    p.press('Remove citation')
    same([p.text(), p.rows()], ['Why and [QTE #2] or', ['QTE #2 · YOU']], `${at}, the first row removed`)
    say(p.exports.flesh_prompt_keeps_undo?.(window.__fleshWasm.handle) === 1, `${at}: undo does not take the removal back`)
    p.type('Why [QTE #1] and [QTE #2] or')
    same(p.rows(), ['QTE #1 · AGENT', 'QTE #2 · YOU'], `${at}, the removal undone`)
    p.type('Why')
    p.quote('third')
    same([p.text(), p.rows()], ['Why [QTE #3] ', ['QTE #3 · AGENT']], `${at}, numbers of removed quotes stay unused`)
    p.press(/^QTE #3 · /)
    p.land()
    same(p.text(), 'Why [QTE #3] [QTE #3] ', `${at}, the row pressed`)
    p.close()
  }
  { // Send, and start again at 1
    const p = await open(w, h)
    p.type('Is this right:')
    p.quote('An atomic is enough')
    p.send('flesh_embed_event', { type: 'cite', kind: 'hunk', path: 'src/a.rs', line_start: 3, line_end: 5, side: 'old', text: 'fn a() {}' })
    p.land()
    same(p.rows(), ['QTE #1 · AGENT', 'QTE #2 · src/a.rs:3-5 (old)'], `${at}, chat and diff`)
    p.press(/^(Send|Steer now|Queue).*\(/)
    const { prompt, citations } = p.sent() ?? {}, [a, b] = citations ?? []
    same(prompt, 'Is this right: [QTE #1] [QTE #2]', `${at}, sent`)
    same([a?.id, a?.message, a?.context], ['QTE #1', 'How do I share it?', 'An atomic is enough for a counter.'], `${at}, where the chat quote comes from`)
    same([b?.id, b?.kind, b?.path, b?.line_start, b?.line_end, b?.side], ['QTE #2', 'hunk', 'src/a.rs', 3, 5, 'old'], `${at}, where the diff quote comes from`)
    p.quote('x')
    same(p.text(), '[QTE #1] ', `${at}, the next message`)
    p.close()
  }
  { // A text that came from another device and was then deleted by hand must not be sent
    const p = await open(w, h)
    p.send('flesh_apply_mesh_snapshot', MESH)
    p.send('flesh_draft_arrived', { key: '|main/alpha', draft: { text: 'from elsewhere', attachments: [], citations: [] } })
    same(p.text(), 'from elsewhere', `${at}, a draft from another device`)
    p.type('')
    const left = JSON.parse(p.read('flesh_drafts_changed')).changed.map(c => c.draft.text)
    same(left, [''], `${at}, deleted by hand`)
    p.close()
  }
  { // To a subagent
    const p = await open(w, h, true)
    p.quote('The helper')
    p.type('[QTE #1] sure?')
    p.press(/^(Send|Steer now|Queue).*\(/)
    const got = p.sent()
    same([got?.path, got?.message, got?.citations?.[0]?.id, got?.citations?.[0]?.message], ['/api/agents/message', '[QTE #1] sure?', 'QTE #1', 'Go on'], `${at}, to a subagent`)
    p.close()
  }
}
if (bad) console.log(`${bad} of ${checked} checks failed`)
else console.log(`ok: ${checked} checks, quotes and their tags stay together`)
process.exit(bad ? 1 : 0)
