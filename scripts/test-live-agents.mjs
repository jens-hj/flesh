#!/usr/bin/env node
// Presses the rows of the ready-made "Agents" card without a browser.
//   node scripts/test-live-agents.mjs [surface.wasm]
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { A11Y_ACT, EV, ROLE } from '../apps/web/ui-web/abi.js'
import { boxes, openPage } from './page.mjs'

const here = file => fileURLToPath(new URL(file, import.meta.url))
const wasm = readFileSync(process.argv[2] ?? here('../apps/web/surface.wasm'))
const base = JSON.parse(readFileSync(here('fixtures/corners.json'), 'utf8'))
let checked = 0, bad = 0
const check = (ok, what) => { checked++; if (!ok) { bad++; console.log(`✖ ${what}`) } }

const agent = (handle, status, more) => ({ id: 'ag-' + handle, handle, title: handle, project_id: 'alpha', project_path: '/home/me/alpha', parent_id: '', workspace_thread_id: 'main/alpha', status, task: 'x', harness: 'claude', ...more })
const crew = [agent('type-setter', 'running'), agent('proof-reader', 'waiting'), agent('book-binder', 'failed'), agent('press-far', 'running', { environment_id: 'node-1' }), agent('ink-maker', 'idle')]
const a2ui = parts => [
  { createSurface: { surfaceId: 'workspace', title: 'Work', root: 'root' } },
  { updateComponents: { surfaceId: 'workspace', components: [{ id: 'root', component: 'Column', children: parts.map(c => c.id) }, ...parts] } },
  { beginRendering: { surfaceId: 'workspace', root: 'root' } },
].map(m => JSON.stringify(m)).join('\n')
const card = { id: 'crew', component: 'Live', props: { source: 'agents' } }
const command = { id: 'cmd', component: 'Live', props: { source: 'command', command: './status.sh' } }
const snapshot = more => ({ ...base, queue: [], schedules: [], prompts: [], subagents: crew, a2ui_jsonl: a2ui([card]), ...more })

const open = async (w, h, more) => {
  const p = await openPage(wasm, w, h)
  if (!p.send('flesh_apply_snapshot', snapshot(more))) throw Error('The page refused the test data')
  // Rows of the card, not of the sidebar
  p.row = name => p.draw().controls.find(c => (c.value || c.name).startsWith(`Open ${name},`))
  p.at = name => { const r = p.row(name)?.rect; return r && [r[0] + r[2] / 2, r[1] + r[3] / 2] }
  // The page of an agent has a button that leaves it
  p.shows = name => p.draw().runs.some(r => r.text === '@' + name) && !p.row(crew[0].handle)
  return p
}

for (const [w, h] of [[1300, 860], [867, 900], [390, 820], [260, 820]]) {
  for (const a of crew) {
    const p = await open(w, h), row = p.row(a.handle)
    check(row?.role === ROLE.button, `${w} px: "${a.handle}" is no button`)
    if (row) {
      check(row.rect[3] >= (w < 780 ? 44 : 24), `${w} px: "${a.handle}" is ${row.rect[3]} px high`)
      // Near the right end, far from the name
      p.tap(row.rect[0] + row.rect[2] - 6, row.rect[1] + 4)
      check(p.shows(a.handle), `${w} px: a press on "${a.handle}" does not open its page`)
      check(p.exports.flesh_nav_step(p.handle, -1) === 1 && p.row(a.handle), `${w} px: back does not lead to the card`)
    }
    p.close()
  }
}

// Hover and press change neither place nor size, and stay inside the card
for (const [w, h] of [[1300, 860], [390, 820]]) {
  const p = await open(w, h), before = crew.map(a => [...(p.row(a.handle)?.rect ?? [])]), [x, y] = p.at('proof-reader') ?? [0, 0]
  const plain = boxes(p.draw()).length
  p.event(EV.move, 0, x, y)
  const over = p.draw(), shape = boxes(over).find(b => Math.abs(b.y + b.h / 2 - y) < 1 && b.h === before[1][3])
  check(shape && boxes(over).length > plain, `${w} px: a row does not change under the pointer`)
  const around = shape && boxes(over).filter(b => b.r[0] === 20 && b.x < shape.x && b.x + b.w > shape.x + shape.w && b.y < shape.y && b.y + b.h > shape.y + shape.h).at(-1)
  check(around && shape.x - around.x >= 12 && around.x + around.w - shape.x - shape.w >= 12, `${w} px: the shape under the pointer touches the card`)
  check(JSON.stringify(crew.map(a => [...(p.row(a.handle)?.rect ?? [])])) === JSON.stringify(before), `${w} px: rows move under the pointer`)
  p.send('flesh_apply_snapshot', snapshot({ builds: [{ thread: 'ag-type-setter', project: 'alpha', owner: '@type-setter', gb: 6, since: 100, ahead: 0, blocker: '' }] }))
  check(JSON.stringify(crew.map(a => [...(p.row(a.handle)?.rect ?? [])])) === JSON.stringify(before), `${w} px: rows move when an agent starts to build`)
  p.close()
}

// Between down and up the list changes: the agent that was pressed opens, wherever its row is now
for (const [what, more] of [
  ['the chat starts to work', { is_running: true }],
  ['an agent before it leaves', { subagents: crew.slice(1) }],
  ['another order', { subagents: [...crew].reverse() }],
  ['new words', { subagents: crew.map(a => a.handle === 'proof-reader' ? { ...a, status: 'running' } : a) }],
]) {
  const p = await open(1300, 860), at = p.at('proof-reader') ?? [0, 0]
  p.event(EV.move, 0, ...at); p.event(EV.down, 0, ...at)
  p.send('flesh_apply_snapshot', snapshot(more)); p.draw()
  p.event(EV.up, 0, ...at)
  check(p.shows('proof-reader'), `an update during the press (${what}): not the agent that was pressed`)
  p.close()
}
{
  const p = await open(1300, 860), at = p.at('proof-reader') ?? [0, 0]
  p.event(EV.move, 0, ...at); p.event(EV.down, 0, ...at)
  p.send('flesh_apply_snapshot', snapshot({ subagents: crew.filter(a => a.handle !== 'proof-reader') }))
  p.event(EV.up, 0, ...at)
  check(p.row('type-setter') && p.row('ink-maker'), 'an agent that is gone leaves the card or opens another one')
  p.close()
}
// The same card can survive a change of workspace. The press cannot.
const beta = { ...base.projects[0], id: 'beta', name: 'beta', path: '/home/me/beta' }
const switchProject = { projects: [...base.projects, beta], project_id: 'beta', project_name: 'beta', project_path: beta.path }
const foreign = agent('elsewhere', 'running', { project_id: 'beta', workspace_thread_id: 'main/beta' })
for (const [what, more] of [
  ['different project', { ...switchProject, subagents: [...crew, foreign] }],
  ['different thread', null],
  ['foreign id', { subagents: [crew[0], { ...foreign, id: crew[1].id }] }],
  ['foreign handle', { subagents: [crew[0], { ...foreign, handle: crew[1].id }] }],
  ['local handle', { subagents: [crew[0], agent(crew[1].id, 'running')] }],
]) {
  const p = await open(1300, 860), at = p.at('proof-reader')
  const before = p.row('proof-reader').id
  p.event(EV.move, 0, ...at); p.event(EV.down, 0, ...at)
  if (more) p.send('flesh_apply_snapshot', snapshot(more))
  else p.send('flesh_resume', { project_id: 'alpha', thread_id: 't1' })
  const during = p.draw()
  if (!more || more.project_id) check(!during.controls.some(c => c.id === before), `${what}: stale control is still active`)
  p.event(EV.up, 0, ...at)
  const here = JSON.parse(p.read('flesh_resume_point') || 'null')
  check(here?.thread_id === (more ? 'main/' + (more.project_id ?? 'alpha') : 't1') && !here.raw_chat, `${what}: opened a page on release`)
  p.close()
}
// An intervening switch cancels the gesture even if the original snapshot returns before Up.
{
  const p = await open(1300, 860), at = p.at('proof-reader')
  p.event(EV.move, 0, ...at); p.event(EV.down, 0, ...at)
  p.send('flesh_apply_snapshot', snapshot(switchProject))
  p.send('flesh_apply_snapshot', snapshot())
  p.event(EV.up, 0, ...at)
  check(p.row('proof-reader'), 'a cancelled press revived on returning to the project')
  p.close()
}
{
  const p = await open(390, 820, { subagents: crew.slice(0, 2).map(a => ({ ...a, title: 'Paper', status: 'idle' })) })
  for (const a of crew.slice(0, 2)) {
    check(p.draw().controls.some(c => c.role === ROLE.button && (c.value || c.name).startsWith(`Open Paper @${a.handle},`)), `duplicate title lacks @${a.handle}`)
  }
  p.close()
}
// Down here and up somewhere else is no press
{
  const p = await open(1300, 860), a = p.at('proof-reader') ?? [0, 0], b = p.at('ink-maker') ?? [0, 0]
  p.event(EV.move, 0, ...a); p.event(EV.down, 0, ...a); p.event(EV.move, 0, ...b); p.event(EV.up, 0, ...b)
  check(p.row('type-setter'), 'a press that ends on another row opens something')
  p.close()
}
// The chat itself
{
  const p = await open(1300, 860, { is_running: true })
  const at = p.at('Main chat')
  if (at) p.tap(...at)
  check(at && !p.row('type-setter') && p.exports.flesh_nav_step(p.handle, -1) === 1 && p.row('type-setter'), 'the row of the main chat does not open it, with a way back')
  p.close()
}
// Right button: the menu of the workspace, and nothing opens
{
  const p = await open(1300, 860), at = p.at('proof-reader') ?? [0, 0], menu = p.menuAt(...at)
  check(menu && JSON.stringify(menu).includes('crew'), `no workspace menu on a row: ${JSON.stringify(menu)}`)
  check(p.row('type-setter'), 'the right button opens a page')
  p.close()
}
// Enter and Space on a row that has the keyboard, and the press of a screen reader
for (const [name, code] of [['Enter', 13], ['Space', 32], ['a screen reader', 0]]) {
  const p = await open(1300, 860), row = p.row('proof-reader')
  if (row) {
    p.raw(EV.a11yAction, code ? A11Y_ACT.focus : A11Y_ACT.press, Number(row.id & 0xffffffffn), Number(row.id >> 32n))
    if (code) { check(p.row('proof-reader') && p.draw().focus === row.id, 'a row takes no focus'); p.raw(EV.key, 0, code) }
  }
  check(p.shows('proof-reader'), `${name} does not open the row`)
  p.close()
}
// The window loses the pointer: nothing opens, and the rows move again
{
  const p = await open(1300, 860), at = p.at('proof-reader') ?? [0, 0]
  p.event(EV.move, 0, ...at); p.event(EV.down, 0, ...at); p.raw(EV.blur)
  p.send('flesh_apply_snapshot', snapshot({ subagents: crew.slice(1) }))
  check(!p.row('type-setter') && p.row('proof-reader'), 'a lost press opens a page or holds the rows')
  p.close()
}
// What a command prints never opens anything, even when it claims to know a thread
{
  const p = await open(1300, 860, { a2ui_jsonl: a2ui([command]) })
  const said = { key: 'workspace:cmd', headline: 'Crew', rows: [{ thread: 'ag-proof-reader', label: 'proof-reader', value: 'working', tone: 'busy', percent: -1 }] }
  p.send('flesh_apply_live', { thread: 'main/alpha', items: [said] })
  const line = p.draw().runs.filter(r => r.text === 'proof-reader').at(-1)
  check(line, 'the row of the command is not drawn')
  check(!p.row('proof-reader'), 'a row from a command is a button')
  if (line) p.tap(line.x + 4, line.y + line.h / 2)
  check(p.draw().runs.some(r => r.text === 'Crew'), 'a row from a command opens something')
  p.close()
}
// A bound component action keeps its definition across data changes, but a different path replaces it.
{
  const components = [{ owner: 'alpha', name: 'flowers', version: 1, description: '', inputs: [], height: 160, hash: 'h' }]
  const p = await open(1300, 860)
  const props = (flower, path) => {
    const action = { name: 'print', context: [{ key: 'flower', value: { path } }] }
    const model = { updateDataModel: { surfaceId: 'workspace', path: '/', value: { flower, other: flower } } }
    const a2ui_jsonl = a2ui([{ id: 'x', component: 'Custom', props: { name: 'flowers' }, action }]) + '\n' + JSON.stringify(model)
    p.send('flesh_apply_snapshot', snapshot({ components, a2ui_jsonl }))
    p.draw()
    return JSON.parse(p.read('flesh_get_embeds'))[0].props
  }
  const a = props('daisy', '/flower'), b = props('rose', '/flower'), c = props('rose', '/other')
  check(a.bindingKey && a.bindingKey === b.bindingKey && a.actionKey !== b.actionKey, 'a value change replaces the binding')
  check(b.bindingKey !== c.bindingKey && b.actionKey === c.actionKey, 'a changed path with the same value keeps the binding')
  p.close()
}
// While the workspace is edited a press belongs to the editor
{
  const p = await open(1300, 860), at = p.at('proof-reader') ?? [0, 0]
  p.send('flesh_radial_commit', 'glob_edit')
  check(!p.row('proof-reader'), 'a row is a button while the workspace is edited')
  p.tap(...at)
  check(p.draw().runs.some(r => r.text === 'ink-maker'), 'a press while the workspace is edited opens a page')
  p.close()
}
console.log(bad ? `${bad} of ${checked} checks failed` : `ok: ${checked} checks, the rows of the Agents card open the agents`)
process.exit(bad ? 1 : 0)
