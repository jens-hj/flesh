#!/usr/bin/env node
// Right-clicks everywhere on and around queued messages, in the chat and on a subagent's page, without a browser:
//   node scripts/test-queue-menu.mjs [surface.wasm]
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { EV } from '../apps/web/ui-web/abi.js'
import { boxes, control, openPage } from './page.mjs'

const here = file => fileURLToPath(new URL(file, import.meta.url))
const wasm = readFileSync(process.argv[2] ?? here('../apps/web/surface.wasm'))
const snapshot = JSON.parse(readFileSync(here('fixtures/corners.json'), 'utf8'))
let bad = 0, checked = 0
const say = (ok, text) => { checked++; if (!ok) { bad++; console.log('✖', text) } }

const chatQueue = Array.from({ length: 3 }, (_, i) => ({ ...snapshot.queue[0], id: 50 + i, prompt: `Waiting ${i + 1}` }))
const agentQueue = Array.from({ length: 3 }, (_, i) => ({ id: 70 + i, from_handle: 'user', to_handle: 'helper', body: `Waiting ${i + 1}`, mode: 'queue', typed_by: snapshot.queue[0].typed_by, timestamp: 0 }))
const helper = { id: 'ag-1', handle: 'helper', title: 'helper', project_id: 'alpha', project_path: '/home/me/alpha', workspace_thread_id: 'main/alpha', status: 'running', task: 'x' }

/** A page with three queued messages in view, in the chat or for an agent. */
async function open(w, h, agent, view = 'glob_raw', running = true) {
  const page = await openPage(wasm, w, h)
  const snap = { ...snapshot, is_running: running, schedules: [], queue: agent ? [] : chatQueue, subagents: agent ? [{ ...helper, message_queue: agentQueue }] : [] }
  if (page.send('flesh_apply_snapshot', snap) === 0) throw Error('The page refused the test data')
  if (agent) { if (w < 780) page.tap(25, 24); page.press('Expand subagents'); page.press(/helper/) } else if (view) page.send('flesh_radial_commit', view)
  while (page.read('flesh_pop_outbound')) { /* requests from opening the page */ }
  return page
}
/** Where the rows and what surrounds them are. */
function places(page, phone = false) {
  const f = page.draw(), rows = f.runs.filter(r => /^Waiting \d/.test(r.text)).map(r => ({ text: r.text, x: r.x, y: r.y + r.h / 2 }))
  // On a phone the buttons are in the line above the text
  const buttons = i => f.controls.filter(c => c.rect[2] < 30 && Math.abs(c.rect[1] + c.rect[3] / 2 - rows[i].y + (phone ? 14 : 0)) < (phone ? 18 : 4)).map(c => ({ name: c.name || c.value, x: c.rect[0], y: c.rect[1] + c.rect[3] / 2, w: c.rect[2] })).sort((a, b) => a.x - b.x)
  const all = boxes(f), around = all.filter(b => b.y < rows[0].y - 20 && b.y + b.h > rows[2].y + 10 && b.x < rows[0].x && b.w > 200 && b.h < 500).sort((a, b) => a.w * a.h - b.w * b.h)[0]
  return { rows, buttons, around, composer: all.filter(b => b.r[0] === 24).at(-1) }
}

for (const agent of [false, true]) for (const [w, h] of [[1300, 860], [400, 820]]) for (const view of agent ? ['agent'] : ['glob_raw', '']) {
  const where = `${agent ? "a subagent's queue" : view ? 'the queue in the chat' : 'the queue in the workspace'}, ${w}×${h}`
  const page = await open(w, h, agent, view), phone = w < 780, at = places(page, phone)
  if (at.rows.length !== 3 || !at.around) throw Error(`${where}: the test data does not show`)
  for (const [i, row] of at.rows.entries()) {
    const b = at.buttons(i), first = b[0], last = b.at(-1)
    const spots = phone ? { 'the text': [row.x + 10, row.y], 'the checkbox': [first.x + 14, first.y], 'the end of the text': [last.x + 20, row.y], 'the place above the text': [row.x + 6, last.y] } : { 'the text': [row.x + 10, row.y], 'the grip': [row.x - 40, row.y], 'the checkbox': [first.x + 9, row.y], 'the edge before the checkbox': [first.x - 2, row.y], 'the gap after the checkbox': [first.x + first.w + 3, row.y],
      'the padding above the checkbox': [first.x + 9, row.y - 12], 'the edge after the buttons': [last.x + last.w + 2, row.y], 'the gap before the buttons': [b[1].x - 4, row.y] }
    for (const [k, x] of b.slice(1).entries()) { spots[`"${x.name}"`] = [x.x + 13, x.y]; if (k) spots[`the gap before "${x.name}"`] = [x.x - 2.5, x.y] }
    say(b.length === 4, `${where}: row ${i + 1} has ${b.length} controls`)
    for (const [name, spot] of Object.entries(spots)) {
      const menu = page.menuAt(...spot)
      say(menu?.title === `Queue #${i + 1}`, `${where}, row ${i + 1}, ${name}: ${menu ? `menu "${menu.title}"` : 'no menu'}`)
    }
  }
  const { x, y, w: bw, h: bh } = at.around, mid = x + bw / 2
  const none = { 'between two rows': [mid, phone ? at.rows[0].y + 13 : (at.rows[0].y + at.rows[1].y) / 2], 'the title': [x + 60, at.rows[0].y - (phone ? 52 : 28)], 'the left edge': [x + 1, at.rows[1].y], 'the right edge': [x + bw - 1, at.rows[1].y], 'the top edge': [mid, y + 1], 'the bottom edge': [mid, y + bh - 1] }
  if (!agent) Object.assign(none, { 'the strip above the composer': [mid, at.composer.y - 4], 'the strip above the composer, left': [x + 3, at.composer.y - 7], 'beside the queue': [x - 5, at.rows[1].y], 'beside the queue, right': [x + bw + 5, at.rows[1].y], 'beside the strip': [x - 5, at.composer.y - 4], 'the composer': [mid, at.composer.y + 5] })
  for (const [name, spot] of Object.entries(none)) {
    const menu = page.menuAt(...spot)
    say(!menu, `${where}, ${name}: menu "${menu?.title}"`)
  }
  // Away from the queue there is a menu as before
  say(page.menuAt(mid, 150), `${where}: no menu on the page above`)
  page.close()
}
{ // Without a queue or an ACTIVE bar the space above the composer belongs to the page
  const page = await openPage(wasm, 1300, 860)
  page.send('flesh_apply_snapshot', { ...snapshot, is_running: false, schedules: [], queue: [] }); page.draw()
  const c = boxes(page.draw()).filter(b => b.r[0] === 24).at(-1)
  say(page.menuAt(c.x + 300, c.y - 4), 'nothing queued: no menu above the composer')
  page.close()
}

// Every entry does its work on the message that was clicked, here the second
const actions = { q_force: /promote|force/, q_cancel: /remove|cancel/ }
const labels = menu => menu.slices.flatMap(s => [s.label, ...(s.subs ?? []).map(x => x.label)])
for (const agent of [false, true]) {
  const what = agent ? "subagent's menu" : 'menu', id = agent ? 71 : 51
  const second = p => { const r = places(p).rows[1]; return [r.x + 10, r.y] }
  let page = await open(1300, 860, agent)
  const menu = page.menuAt(...second(page))
  if (!menu) { say(false, `${what}: none`); page.close(); continue }
  const has = labels(menu)
  say(['Steer now', 'Edit', 'Select', 'Remove', 'Clear Sel'].every(x => has.includes(x)), `${what}: ${has.join(', ')}`)
  say(has.includes('Edit UI') !== agent, `${what}: ${has.join(', ')}`)
  page.close()
  for (const [action, path] of Object.entries(actions)) {
    page = await open(1300, 860, agent)
    page.menuAt(...second(page), action)
    const sent = page.read('flesh_pop_outbound'), left = page.draw().runs.filter(r => /^Waiting \d/.test(r.text)).map(r => r.text)
    say(path.test(sent) && sent.includes(String(id)) && sent.includes('ag-1') === agent, `${what}, ${action}: sends ${sent.slice(0, 200) || 'nothing'}`)
    // The chat's list waits for the daemon's answer
    if (agent && action === 'q_cancel') say(left.join() === 'Waiting 1,Waiting 3', `${what}, ${action}: leaves ${left}`)
    page.close()
  }
  page = await open(1300, 860, agent)
  const chosen = () => page.draw().controls.filter(c => /^Deselect message/.test(c.name || c.value)).length
  page.menuAt(...second(page), 'q_select')
  say(chosen() === 1, `${what}, q_select: ${chosen()} selected`)
  say(labels(page.menuAt(...second(page))).includes('Deselect'), `${what}: a selected message has no "Deselect"`)
  page.menuAt(...second(page), 'q_clear_sel')
  say(chosen() === 0, `${what}, q_clear_sel: ${chosen()} selected`)
  page.menuAt(...second(page), 'q_edit')
  const edits = places(page)
  say(control(page.draw(), /^The queued message/) && [0, 1, 2].map(i => edits.buttons(i).length).join() === '4,3,4', `${what}, q_edit: the second message is not being edited`)
  page.close()

  // The left button works as before
  page = await open(1300, 860, agent)
  let at = places(page)
  page.tap(at.buttons(0)[0].x + 9, at.rows[0].y)
  say(chosen() === 1, `${what}: clicking the checkbox selects ${chosen()}`)
  page.tap(at.buttons(0)[0].x + 9, at.rows[0].y)
  const [gx, gy] = [at.rows[0].x - 40, at.rows[0].y]
  page.event(EV.move, 0, gx, gy); page.event(EV.down, 0, gx, gy)
  for (let k = 1; k <= 10; k++) page.event(EV.move, 0, gx, gy + 4 * k)
  page.event(EV.up, 0, gx, gy + 40)
  at = places(page)
  say(at.rows.map(r => r.text.at(-1)).join('') === '213', `${what}: dragging the first row down gives ${at.rows.map(r => r.text.at(-1)).join('')}`)
  while (page.read('flesh_pop_outbound')) { /* the new order */ }
  page.tap(at.buttons(2).at(-1).x + 13, at.rows[2].y)
  say(/remove|cancel/.test(page.read('flesh_pop_outbound')), `${what}: the button that removes a message does not`)
  page.close()
}
console.log(bad ? `${bad} of ${checked} checks failed` : `ok: ${checked} checks, right-clicks on the queue open its menu`)
process.exit(bad ? 1 : 0)
