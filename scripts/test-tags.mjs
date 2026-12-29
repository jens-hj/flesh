#!/usr/bin/env node
// Attachments and their tags in the composer, and what is sent with them, without a browser:
//   node scripts/test-tags.mjs [surface.wasm]
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { control, MESH, openPage } from './page.mjs'

const here = file => fileURLToPath(new URL(file, import.meta.url))
const wasm = readFileSync(process.argv[2] ?? here('../apps/web/surface.wasm'))
const snapshot = JSON.parse(readFileSync(here('fixtures/corners.json'), 'utf8'))
let bad = 0, checked = 0
const say = (ok, text) => { checked++; if (!ok) { bad++; console.log('✖', text) } }
const same = (got, want, text) => say(JSON.stringify(got) === JSON.stringify(want), `${text}: ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`)

const file = (n, name) => ({ id: `att-${n}`, name, mime: name.endsWith('.png') ? 'image/png' : 'text/plain', size: 70, path: `/f/att-${n}-${name}`, is_image: name.endsWith('.png'), text_preview: '' })
const DOT = file(1, 'dot.png'), NOTE = file(2, 'note.txt')
const waiting = { id: 41, from_handle: 'user', typed_by: 'owner', body: '[Message from @user]: wait [IMG #1]', mode: 'queue', attachments: [DOT], citations: [] }
const helper = { id: 'ag-1', handle: 'helper', title: 'helper', project_id: 'alpha', project_path: '/home/me/alpha', workspace_thread_id: 'main/alpha', status: 'running', task: 'x', logs: ['The helper is at work'], message_queue: [waiting] }

async function open(w, h, agent) {
  const page = await openPage(wasm, w, h), e = page.exports, handle = window.__fleshWasm.handle
  if (page.send('flesh_apply_snapshot', { ...snapshot, schedules: [], queue: [], subagents: agent ? [helper] : [] }) === 0) throw Error('The page refused the test data')
  page.send('flesh_apply_mesh_snapshot', MESH)
  if (agent) { if (w < 780) page.tap(25, 24); page.press('Expand subagents'); page.press(/helper/) } else page.send('flesh_radial_commit', 'glob_raw')
  e.flesh_get_prompt_rev(handle) // as the page does in every frame: the composer goes to the open chat
  while (page.read('flesh_pop_outbound')) { /* requests from opening the page */ }
  const type = text => {
    const bytes = new TextEncoder().encode(text), ptr = e.blood_alloc(bytes.length || 1, 16) >>> 0
    new Uint8Array(e.memory.buffer, ptr, bytes.length).set(bytes)
    e.flesh_set_prompt(handle, ptr, bytes.length, 38)
    e.blood_free(ptr, bytes.length || 1)
  }
  const land = () => { const tok = page.read('flesh_take_inline_insert'); if (tok) type(`${page.text().trimEnd()} ${tok} `.trimStart()) }
  return Object.assign(page, {
    type, land, text: () => page.read('flesh_get_prompt'),
    attach(f) { page.send('flesh_add_attachment', { ...f, chat: '' }); land() },
    chips: () => page.draw().runs.filter(r => /^(IMG|FILE) #\d+$/.test(r.text)).map(r => r.text),
    files: () => page.draw().controls.filter(c => [c.name, c.value, c.description].includes('Remove attachment')).length,
    sent: () => { const got = JSON.parse(page.read('flesh_pop_outbound') || 'null'); return got && { path: got.endpoint, ...JSON.parse(got.body_json) } },
  })
}

for (const [w, h] of [[1300, 860], [400, 820]]) {
  const at = `${w}×${h}`
  {
    const p = await open(w, h)
    p.type('See')
    p.attach(DOT); p.attach(NOTE)
    same([p.text(), p.chips()], ['See [IMG #1] [FILE #2] ', ['IMG #1', 'FILE #2']], `${at}, two files`)
    p.type('See [FILE #2] ')
    same(p.chips(), ['FILE #2'], `${at}, the last tag deleted`)
    p.type('See [IMG #1] [FILE #2] ')
    same(p.chips(), ['IMG #1', 'FILE #2'], `${at}, that undone`)
    p.type('See [FILE #2] ')
    same(p.chips(), ['FILE #2'], `${at}, that done again`)
    p.type('See [IMG #1] [FILE #2] [IMG #1]'); p.type('See [FILE #2] [IMG #1]')
    same(p.chips(), ['IMG #1', 'FILE #2'], `${at}, one of two equal tags deleted`)
    p.press('Remove attachment')
    same([p.text(), p.chips()], ['See [FILE #2]', ['FILE #2']], `${at}, the first chip removed`)
    say(p.exports.flesh_prompt_keeps_undo(window.__fleshWasm.handle) === 1, `${at}: undo does not take the removal back`)
    p.type('See [FILE #2] [IMG #1]')
    same(p.chips(), ['IMG #1', 'FILE #2'], `${at}, the removal undone`)
    p.type('')
    same(p.chips(), [], `${at}, all text deleted`)
    p.close()
  }
  { // Without a tag it does not depend on the text; the picture still grows
    const p = await open(w, h)
    p.send('flesh_draft_arrived', { key: '|main/alpha', draft: { text: 'plain', attachments: [DOT], citations: [] } })
    p.type('plai'); p.type('')
    same(p.chips(), ['IMG #1'], `${at}, a file that never had a tag`)
    p.press(/^Enlarge dot\.png/)
    say(control(p.draw(), /^Shrink dot\.png/), `${at}: pressing the picture does not enlarge it`)
    p.close()
  }
  { // To a subagent: with text, alone, and in a queued message that is changed
    const p = await open(w, h, true)
    p.attach(DOT); p.attach(NOTE)
    p.type('look [IMG #1] [FILE #2]')
    p.press(/^(Send|Steer now|Queue).*\(/)
    let got = p.sent()
    same([got?.path, got?.message, got?.attachments?.map(a => a.id)], ['/api/agents/message', 'look [IMG #1] [FILE #2]', ['att-1', 'att-2']], `${at}, to a subagent`)
    say(p.draw().runs.some(r => /\+2 attached/.test(r.text)), `${at}: the agent's chat does not show the files that were sent`)
    p.send('flesh_draft_arrived', { key: '|ag-1', draft: { text: '', attachments: [DOT], citations: [] } })
    same(p.files(), 1, `${at}, a file alone`)
    p.press(/^(Send|Steer now|Queue).*\(/)
    got = p.sent()
    same([got?.path, got?.attachments?.length], ['/api/agents/message', 1], `${at}, a file alone to a subagent`)
    p.press(/^(Edit|Change).*queued message/)
    same([p.text(), p.files()], ['wait [IMG #1]', 1], `${at}, a queued message to change`)
    p.attach(NOTE)
    p.press(/^(Send|Steer now|Queue|Save).*\(/)
    got = p.sent()
    same([got?.id, got?.attachments?.map(a => a.id)], [41, ['att-1', 'att-2']], `${at}, the queued message changed`)
    p.close()
  }
}
if (bad) console.log(`${bad} of ${checked} checks failed`)
else console.log(`ok: ${checked} checks, attachments and their tags stay together`)
process.exit(bad ? 1 : 0)
