#!/usr/bin/env node
// Draws FLESH without a browser and checks that nested rounded boxes share one centre at every corner:
// outer radius = inner radius + the distance between their edges. Run it on a built page:
//   node scripts/test-corners.mjs [surface.wasm] [--list]
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { THUMB_RADIUS } from '../apps/web/ui-web/attachments.js'
import { EV } from '../apps/web/ui-web/abi.js'
import { boxes, MESH, openPage } from './page.mjs'
import { openFleet, switchTab, updateMachines } from './fleet-fixture.mjs'
import { isEmbedSlot, STATUS_MARK_SLOT, THUMB_SLOT_BASE, ZOOM_SLOT_BASE } from '../apps/web/ui-web/embeds.js'

const here = file => fileURLToPath(new URL(file, import.meta.url))
const args = process.argv.slice(2), list = args.includes('--list')
const wasm = readFileSync(args.find(a => !a.startsWith('--')) ?? here('../apps/web/surface.wasm'))
const SMALLEST = 4
const SLACK = 1.01 // the 1 px border may count on either side

/** Pairs whose corners sit inside each other's curve but do not share a centre. */
export function mismatches(all) {
  const found = []
  for (const a of all) {
    // The closest box around it, drawn before it
    const around = all.filter(o => o.i < a.i && o.x <= a.x + .1 && o.y <= a.y + .1 && o.x + o.w >= a.x + a.w - .1 && o.y + o.h >= a.y + a.h - .1 && o.w * o.h > a.w * a.h + 1)
      .at(-1) // the last container painted wins when a tray covers a smaller workspace card
    if (!around) continue
    const gap = [a.x - around.x, a.y - around.y, around.x + around.w - a.x - a.w, around.y + around.h - a.y - a.h]
    for (const [k, [gx, gy]] of [[gap[0], gap[1]], [gap[2], gap[1]], [gap[2], gap[3]], [gap[0], gap[3]]].entries()) {
      const R = around.r[k], r = a.r[k]
      const x = k % 3 ? a.x + a.w : a.x, y = k < 2 ? a.y : a.y + a.h
      const [cx, cy, cw, ch] = a.clip ?? [x, y, 0, 0]
      if (x < cx - .1 || x > cx + cw + .1 || y < cy - .1 || y > cy + ch + .1) continue // scrolled out of sight
      // Beside the curve but close to one edge, like a pill in a low strip: it may not be rounder than the strip
      if (R >= 2 && Math.max(gx, gy) >= R && Math.min(gx, gy) < R && Math.max(gx, gy) < 3 * R && r > R + SLACK) {
        found.push({ corner: ['top left', 'top right', 'bottom right', 'bottom left'][k], outer: around, inner: a, text: `rounder than the box around it: ${r.toFixed(1)} in ${R.toFixed(1)}` })
        continue
      }
      if (R < 2 || Math.max(gx, gy) >= R || Math.max(gx, gy) < .1) continue // not inside the curve
      // So far in that the shared centre asks for less than the smallest radius in use: then only "not rounder" counts
      if (R - (gx + gy) / 2 < SMALLEST - SLACK && r <= R) continue
      if (Math.abs(gx - gy) > SLACK || Math.abs(R - r - (gx + gy) / 2) > SLACK) {
        const n = v => Math.round(v * 10) / 10
        found.push({ corner: ['top left', 'top right', 'bottom right', 'bottom left'][k], outer: around, inner: a, text: `outer radius ${n(R)}, inner ${n(r)}, distance ${n(gx)} across and ${n(gy)} down` })
      }
    }
  }
  return found
}

const snapshot = JSON.parse(readFileSync(here('fixtures/corners.json'), 'utf8'))
const live = ['agents', 'usage', 'git', 'ci', 'command'].map(source => ({ id: source, component: 'Live', props: { source } }))
snapshot.templates = [{ id: 'tpl-1', name: 'Live', note: '', created_unix: 0, a2ui_jsonl: [
  { createSurface: { surfaceId: 'workspace', title: 'Live', root: 'root' } },
  { updateComponents: { surfaceId: 'workspace', components: [{ id: 'root', component: 'Grid', columns: 2, children: live.map(c => c.id) }, ...live] } },
  { beginRendering: { surfaceId: 'workspace', root: 'root' } },
].map(line => JSON.stringify(line)).join('\n') }]
const part = (owner, name) => ({ owner, name, version: 3, description: 'Shows how much of the sprint is left, with one bar for each day', inputs: [{ name: 'title', kind: 'text', default_json: '"Sprint"', note: '' }], height: 200, hash: 'h' })
snapshot.components = [part('alpha', 'burndown'), part('', 'release-train')]
// The gear carries no text
const openTemplate = name => (p, w, h) => { p.tap(...(w < 780 ? [w - 25, 24] : [230, h - 30])); p.press('Templates'); p.press(`Try the template ${name}`) }
const openPart = (name, then = () => {}) => (p, w, h) => {
  p.tap(...(w < 780 ? [w - 25, 24] : [230, h - 30])); p.press('Templates')
  p.send('flesh_apply_components', { components: snapshot.components, uses: [{ owner: 'alpha', name: 'burndown', project_id: 'alpha', place: 'workspace', title: 'alpha' }, { owner: '', name: 'release-train', project_id: '', place: 'template', title: 'Weekly overview' }], removed: [], paired: 2 })
  p.press(`Show the component ${name}`); then(p)
}
const schedules = /scheduled, next|^Scheduled: /
const fleetTab = tab => p => { openFleet(p, snapshot); switchTab(p, tab) }
const questionnaire = p => {
  const questions = ['Capacity', 'Settings'].map(id => ({ id, question: id + '?', options: [{ label: 'Keep' }, { label: 'Change' }] }))
  p.send('flesh_apply_snapshot', { ...snapshot, is_running: false, queue: [], user_prompts: [
    { id: 'ask', thread_id: 'main/alpha', project_id: 'alpha', kind: 'async_question', title: 'Review', blocking: false, questions },
  ] })
  p.press('Keep')
}
const screens = [
  ['questions, phone', 393, 852, questionnaire],
  ['questions, phone at 150 %', 262, 568, questionnaire],
  ['questions, desktop at 150 %', 833, 568, questionnaire],
  ['questions, desktop', 1250, 852, questionnaire],
  ['Fleet updates', 1600, 2500, p => { openFleet(p, snapshot, updateMachines()); switchTab(p, 'Map') }],
  ['Fleet updates, phone', 390, 3200, p => { openFleet(p, snapshot, updateMachines()); switchTab(p, 'List') }],
  ['Fleet map, narrow', 867, 2400, fleetTab('Map')],
  ['Fleet list, phone', 240, 2800, fleetTab('List')],
  ['Fleet map, desktop', 1600, 2400, fleetTab('Map')],
  ['workspace, 1300 px', 1300, 860, () => {}],
  ['open schedule, 1300 px', 1300, 860, p => { p.press(schedules); p.press('Cancel', 300) }],
  ['scheduled messages, 1300 px', 1300, 860, p => p.press(schedules)],
  ['scheduled messages, phone', 400, 820, p => p.press(schedules)],
  ['queue selected', 1300, 860, p => p.press('Select all queued messages')],
  ['queue selected, phone', 400, 820, p => p.press('Select all queued messages')],
  ['editing a queued message, 1300 px', 1300, 860, p => p.press('Edit queued message')],
  ['open template, 1300 px', 1300, 860, openTemplate('Adaptive')],
  ['live cards, 1300 px', 1300, 1400, openTemplate('Live')],
  ['open custom component, 1300 px', 1300, 2600, openPart('burndown')],
  ['open shared component, 1300 px', 1300, 2600, openPart('release-train')],
  ['removed custom component, 1300 px', 1300, 2600, openPart('burndown', p => p.press('Remove'))],
  ['removed component that a template still has, 1300 px', 1300, 2600, openPart('release-train', p => p.press('Remove'))],
  ['removed component that a template still has, phone', 400, 3600, openPart('release-train', p => p.press('Remove'))],
  ['open custom component, phone', 400, 3600, openPart('burndown')],
  ['open shared component, phone', 400, 3600, openPart('release-train')],
  ['workspace, phone', 400, 820, () => {}],
  ['editing a queued message, phone', 400, 820, p => p.press('Edit queued message')],
  ['open template, phone', 400, 820, openTemplate('Adaptive')],
  ['live cards, phone', 400, 2400, openTemplate('Live')],
]
// Everything that can wait above the text in the composer. A strip on its own is the one in the corners.
const quote = (id, source = 'agent') => ['flesh_add_citation', { id, source, text: 'A quoted line that is long enough to be cut off somewhere in the row, also on a wide window', context: '' }]
const file = (n, is_image) => ['flesh_add_attachment', { id: `att-${n}`, name: is_image ? 'image.png' : 'notes.txt', size: 2048, is_image }]
const waiting = {
  'a quote': [quote('quote-1')],
  'several quotes': [quote('quote-1'), quote('quote-2', 'user'), quote('quote-3')],
  'an image': [file(1, true)],
  'a file': [file(1, false)],
  'a file and an image': [file(1, false), file(2, true)],
  'an image and a file': [file(1, true), file(2, false)],
  'two files': [file(1, false), file(2, false)],
  'quotes, an image and a file': [quote('quote-1'), quote('quote-2'), file(1, true), file(2, false)],
}
for (const [what, items] of Object.entries(waiting)) {
  const add = p => { for (const [name, value] of items) if (p.send(name, value) !== 1) throw Error(`The page refused ${what}`) }
  screens.push([`${what} in the composer, 1300 px`, 1300, 860, add], [`${what} in the composer, phone`, 400, 820, add])
}
screens.push(['a quote while editing a queued message, 1300 px', 1300, 860, p => { p.press('Edit queued message'); p.send(...quote('quote-1')) }])
for (const [what, button] of [['a quote', 'Remove citation'], ['a file', 'Remove attachment'], ['an image', 'Remove attachment'], ['two files', 'Clear (2)'], ['an image and a file', 'Clear (2)']]) {
  screens.push([`${what} in the composer, pointer on "${button}"`, 1300, 860, p => { for (const item of waiting[what]) p.send(...item); p.hover(button) }])
}
for (const width of [400, 1300]) {
  screens.push(['Feedback project settings ' + width, width, 860, p => {
    p.send('flesh_radial_commit', 'glob_proj_cfg')
    const visible = () => p.draw().runs.some(r => r.text.startsWith('Let agents work'))
    if (visible()) throw Error('Feedback setting visible before access check')
    for (const [allowed, project_id, expected] of [[true, '', false], [true, 'other', false], [false, 'alpha', false], [true, 'alpha', true]]) {
      p.send('flesh_apply_feedback_access', { allowed, project_id, on: false })
      if (visible() !== expected) throw Error('Wrong feedback setting visibility for ' + project_id)
    }
  }])
}
// Every state of a thread and an agent. No word is drawn, so the rows have to say it.
const at = { created_at: 1, last_activity_at: 1 }
const thread = (id, title, status, more) => ({ id, project_id: 'alpha', title, status, ...at, ...more })
const threads = [
  thread('main/alpha', 'Main', 'running'), thread('t1', 'Deploy', 'waiting'), thread('t2', 'Build', 'failed'),
  thread('t3', 'Search', 'idle', { unread_count: 1 }), thread('t4', 'Keys', 'idle', { settled_at: 5 }), thread('t5', 'Notes', 'idle'),
]
const agent = (id, status, parent_id = '') => ({ id, handle: id, title: id, project_id: 'alpha', project_path: '/home/me/alpha', parent_id, workspace_thread_id: 'main/alpha', status, task: 'x' })
const subagents = [agent('typesetter', 'running'), agent('helper', 'running', 'typesetter'), agent('reviewer', 'idle'), agent('builder', 'failed')]
const status = (settings = {}) => (p, w) => {
  p.send('flesh_apply_snapshot', { ...snapshot, subagents, settings: { ...snapshot.settings, ...settings } })
  p.send('flesh_apply_threads', { threads })
  if (w < 780) p.press('Open menu')
  p.press('Expand subagents')
  p.press('Expand subagents')
  const said = p.draw().controls.map(c => c.value)
  for (const name of ['Alpha, Waiting for you', 'Main, Running', 'Deploy, Waiting for you', 'Build, Failed', 'Search, Unread', 'Keys, Settled', 'Notes, Idle', '@typesetter, Running', '@helper, Running', '@reviewer, Idle', '@builder, Failed']) {
    if (!said.some(x => x.toLowerCase().startsWith(name.toLowerCase()))) throw Error(`No row says "${name}"`)
  }
  // The page draws running marks itself, but only when it may move them
  const slots = () => p.draw().surfaces.filter(s => s.slotId === STATUS_MARK_SLOT && s.visible).length
  if (slots() !== 0) throw Error('A running mark moves although the user wants less motion')
  p.motion(1)
  if (slots() < 3) throw Error('Running marks have no slot to move in')
  p.motion(0)
  if (w < 780) return
  p.press('New thread in alpha')
}
screens.push(['every status, 1300 px', 1300, 860, status()], ['every status, Business', 1300, 860, status({ no_gore: true })], ['every status, phone', 400, 820, status()])
const progress = (p, w) => {
  const a2ui_jsonl = snapshot.a2ui_jsonl.split('\n').map(line => {
    const m = JSON.parse(line)
    if (m.updateComponents?.surfaceId === 'workspace') m.updateComponents.components = [{ ...live[0], id: 'root' }]
    return JSON.stringify(m)
  }).join('\n')
  const remote = { ...agent('orchard','running'), remote_id:'seed', environment_id:'garden', news_unix:220, started_unix:100, active_phase:'Editing files' }
  p.send('flesh_apply_snapshot', { ...snapshot, a2ui_jsonl, subagents: [remote, { ...remote,id:'pear',handle:'pear',news_note:'No news from garden for 3 min' }] })
  p.send('flesh_apply_threads', { threads })
  if (w >= 780) {
    const text = p.draw().runs.map(r => r.text).join(' ')
    if (!text.includes('Editing files · Last update') || !text.includes('No news from garden')) throw Error('Missing progress on the Agents card')
  }
}
screens.push(['linked progress', 1300, 860, progress], ['linked progress, phone', 400, 820, progress])
const building = (p, w) => {
  const job = (thread, since) => ({ thread, project: 'alpha', owner: '@' + thread, gb: 6, since, ahead: since ? 0 : 1, blocker: since ? '' : '@typesetter' })
  const a2ui_jsonl = snapshot.a2ui_jsonl.split('\n').map(line => {
    const m = JSON.parse(line)
    if (m.updateComponents?.surfaceId === 'workspace') m.updateComponents.components = [{ ...live[0], id: 'root' }]
    return JSON.stringify(m)
  }).join('\n')
  p.send('flesh_apply_snapshot', { ...snapshot, a2ui_jsonl, subagents, builds: [job('typesetter', 100), job('helper', 0)] })
  p.send('flesh_apply_threads', { threads })
  p.send('flesh_set_clock', { now: 220, offset_min: 0 })
  if (w >= 780 && !p.draw().runs.some(r => r.text === 'Waiting for @typesetter to finish building')) throw Error('Missing build in the Agents live card')
  if (p.send('flesh_set_clock', { now: 240, offset_min: 0 })) throw Error('A build redrew the same minute')
  if (w < 780) p.press('Open menu')
  p.press('Expand subagents')
  p.press('Expand subagents')
  const rows = p.draw().controls.map(c => c.value)
  if (!rows.includes('@typesetter, Running, 1 agent working, Building · 2 min') || !rows.includes('@helper, Running, Waiting for @typesetter to finish building')) throw Error('Missing build status ' + rows.filter(x => x.startsWith('@')).join(' | '))
  p.press(/@helper/)
  const f = p.draw()
  if (!f.runs.some(r => r.text.startsWith('Waiting for @typesetter')) || !f.controls.some(c => c.value === 'Stop @helper')) throw Error('No build line with Stop')
}
screens.push(['build queue', 1300, 860, building], ['build queue, phone', 400, 820, building])
// A text from another device behind its button, and unsent text in other chats. The mark may not move a name.
const drafts = (p, w) => {
  const row = () => p.draw().runs.find(r => r.text === 'Notes')
  const menu = () => { if (w < 780) p.press('Open menu') }
  p.send('flesh_apply_threads', { threads })
  p.send('flesh_apply_mesh_snapshot', MESH)
  menu()
  const before = row()
  p.send('flesh_draft_marks', ['t5'])
  const after = row()
  if (!before || before.x !== after?.x || before.y !== after.y) throw Error('The mark for unsent text moves the name')
  if (!p.draw().controls.some(c => c.value.startsWith('Notes, Idle, unsent text'))) throw Error('No row says that it has unsent text')
  if (w < 780) p.press('Close menu')
  const draft = text => ({ text, attachments: [], citations: [] })
  p.send('flesh_draft_arrived', { key: '|main/alpha', draft: draft('Newest text'), others: [draft('A text from the other device that is too long for a narrow window, so that it has to be cut')] })
  const button = p.draw().controls.find(c => /^Other draft/.test(c.value || c.name))
  if (!button) throw Error('No button for the other draft')
  const text = p.draw().runs.find(r => r.text.startsWith('A text from the other')), end = button.rect[0] + button.rect[2]
  if (end > w - 8 || !text?.bounds[2] || text.bounds[0] + text.bounds[2] > end) throw Error(`The other draft runs out of its button, which ends at ${end}`)
}
screens.push(['two drafts, 1300 px', 1300, 860, drafts], ['two drafts, phone', 400, 820, drafts], ['two drafts, phone at 150%', 267, 547, drafts])
// The live card with Stop on its last line, and the bar in every place it can stand
const busy = { ...snapshot, schedules: [], is_running: true, live_activities: [{ id: 's1', kind: 'command', title: 'step', detail: '', status: 'done' }] }
const chat = (w, queue, up) => p => {
  p.send('flesh_apply_snapshot', { ...busy, queue })
  p.send('flesh_radial_commit', 'glob_raw')
  if (up) { p.draw(); p.event(EV.move, 0, w / 2, 300); p.event(EV.scroll, 0, 0, 500); p.draw(); p.draw() }
}
const longChat = snapshot.a2ui_jsonl.split('\n').map(line => {
  const m = JSON.parse(line), agent = m.updateDataModel?.surfaceId === 'agent-console' && m.updateDataModel.value.agent
  if (agent) agent.logs = Array.from({ length: 60 }, (_, i) => `< line ${i}`)
  return JSON.stringify(m)
}).join('\n')
busy.a2ui_jsonl = longChat
for (const [w, h] of [[1300, 860], [400, 820]]) for (const queue of [[], snapshot.queue]) for (const up of [false, true]) {
  screens.push([`a running chat, ${up ? 'scrolled up' : 'at its end'}, ${queue.length} queued, ${w} px`, w, h, chat(w, queue, up)])
}
screens.push(['a running chat beside the workspace, 1300 px', 1300, 860, p => { p.send('flesh_apply_snapshot', { ...busy, queue: [] }); p.exports.flesh_dispatch_shortcut(p.handle, 3) }])
screens.push(["a running subagent's page, 1300 px", 1300, 860, p => {
  p.send('flesh_apply_snapshot', { ...busy, queue: [], is_running: false, subagents: [{ ...agent('helper', 'running'), logs: ['< text'] }] })
  p.press('Expand subagents'); p.press(/helper/)
}])
for (const [w, h] of [[1300, 860], [400, 820]]) screens.push([`agents that work below the chat, ${w} px`, w, h, p => {
  p.send('flesh_apply_snapshot', { ...busy, queue: [], is_running: false, live_activities: [], subagents: [agent('typesetter', 'running'), agent('helper', 'running', 'typesetter'), { ...agent('next', 'idle'), message_queue: [{ id: 1, body: 'go' }] }] })
  p.send('flesh_radial_commit', 'glob_raw'); p.press(/show who$/); p.hover(/^@helper, .*open its chat$/)
}])
for (const [w, h] of [[1300, 860], [400, 820]]) screens.push([`a message on its way, ${w} px`, w, h, p => {
  p.send('flesh_apply_snapshot', { ...busy, queue: [{ ...snapshot.queue[0], mode: 'steer', project_id: snapshot.project_id }, ...snapshot.queue.slice(1)] }); p.send('flesh_radial_commit', 'glob_raw')
}])
for (const [w, h] of [[1300, 860], [400, 820], [267, 1800]]) screens.push([`the settings for looks, ${w} px`, w, h, p => { p.press('Settings'); p.press(w < 780 ? 'Style' : 'Appearance & Layout') }])
// An ordinary custom component has no attribution row. Field cues belong to the web host.
const beside = p => {
  const cards = [live[2], { id: 'custom', component: 'Custom', props: { name: 'burndown' } }, live[3], live[4]]
  const a2ui_jsonl = snapshot.a2ui_jsonl.split('\n').map(line => {
    const m = JSON.parse(line)
    if (m.updateComponents?.surfaceId === 'workspace') m.updateComponents.components = [{ id: 'root', component: 'Column', children: cards.map(c => c.id) }, ...cards]
    return JSON.stringify(m)
  }).join('\n')
  p.send('flesh_apply_snapshot', { ...snapshot, a2ui_jsonl })
  const frame = p.draw(), part = frame.surfaces.find(s => isEmbedSlot(s.slotId))
  // The page has its full height, with a point of clearance and a point of border on each side
  const [x, y, w, h] = part.rect.map((v, i) => v + [-2, -2, 4, 4][i])
  if (part.rect[3] !== snapshot.components[0].height) throw Error('The frame took part of the component height')
  if (part.radii.some(r => r !== 18)) throw Error(`The part has corners of ${part.radii} in a card of 20 with an inset of 2`)
  const column = boxes(frame).filter(b => b.r[0] === 20 && b.x === x && b.w === w).sort((a, b) => a.y - b.y)
  const gaps = column.slice(1).map((b, i) => b.y - column[i].y - column[i].h)
  if (column.length !== 4 || column[1].y !== y || column[1].h !== h || new Set(gaps).size !== 1) throw Error(`The custom component does not stand like the other cards: ${gaps}`)
  if (frame.runs.some(r => /by an agent/.test(r.text))) throw Error('The card says who made it')
  const words = at => { const { title, note } = p.menuAt(x + 40, at); return `${title}, ${note}` }
  if (words(y + 40) !== 'burndown, by an agent' || words(column[0].y + 20) !== 'git, ') throw Error('The menu does not say who made the component')
}
for (const [what, w, h] of [['1300 px', 1300, 1400], ['phone', 400, 1600], ['phone at 150%', 267, 1600]]) screens.push([`a custom component between other cards, ${what}`, w, h, beside])
let bad = 0, checked = 0
for (const [name, w, h, act, only = () => true] of screens) {
  const page = await openPage(wasm, w, h)
  if (page.send('flesh_apply_snapshot', snapshot) === 0) throw Error('The page refused the test data')
  page.send('flesh_set_clock', { now: 1800000000, offset_min: 60 })
  act(page, w, h)
  const frame = page.draw(), all = boxes(frame), wrong = mismatches(all).filter(only)
  if (list) for (const b of all) console.log(name, b.i, [b.x, b.y, b.w, b.h].map(Math.round).join(), 'r', b.r.join())
  // The page draws the picture itself, over a box from Blood
  if (/image/.test(name)) for (const r of frame.surfaces.filter(s => s.slotId >= THUMB_SLOT_BASE && s.slotId < ZOOM_SLOT_BASE).map(s => 16 - (32 - s.rect[3]) / 2).concat(NaN).slice(0, 1)) {
    if (r !== THUMB_RADIUS) { console.log(`✖ ${name}: thumbnail box has radius ${r}, its picture ${THUMB_RADIUS}`); bad++ }
  }
  checked += all.length; bad += wrong.length
  for (const m of wrong) console.log(`✖ ${name}, ${m.corner}: box at ${Math.round(m.inner.x)},${Math.round(m.inner.y)} (${Math.round(m.inner.w)}×${Math.round(m.inner.h)}) in ${Math.round(m.outer.w)}×${Math.round(m.outer.h)}: ${m.text}`)
  page.close()
}
if (checked < 40) { console.log(`✖ only ${checked} boxes were drawn, the test data does not work`); bad++ }
console.log(bad ? `${bad} corners do not share a centre` : `ok: ${checked} rounded boxes, all nested corners share a centre`)
process.exit(bad ? 1 : 0)
