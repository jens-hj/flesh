#!/usr/bin/env node
// Draws the sidebar without a browser and checks the open project's card and its threads:
//   node scripts/test-sidebar.mjs [surface.wasm]
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { EV } from '../apps/web/ui-web/abi.js'
import { STATUS_MARK_SLOT } from '../apps/web/ui-web/embeds.js'
import { boxes, control, openPage } from './page.mjs'

const here = file => fileURLToPath(new URL(file, import.meta.url))
const wasm = readFileSync(process.argv[2] ?? here('../apps/web/surface.wasm'))
const snapshot = JSON.parse(readFileSync(here('fixtures/corners.json'), 'utf8'))
let bad = 0, checked = 0
const say = (ok, text) => { checked++; if (!ok) { bad++; console.log('✖', text) } }

const link = { ...snapshot.projects[0].links[0], owner_root: false }
const project = (id, name, links = 2) => {
  const path = `/home/me/${id}`, all = Array.from({ length: links }, (_, i) => ({ ...link, id: `lnk-${i}`, label: `folder ${i}`, target: `${path}/${i}` }))
  return { ...snapshot.projects[0], id, name, path, managed_root: `/home/me/.flesh/projects/${id}`, links: all }
}
const projects = name => [project('alpha', name), project('beta', 'beta', 1), project('bare', 'bare', 0)]
const configs = list => list.map(p => ({ ...snapshot.project_configs[0], project_id: p.id, name: p.name, links: p.links }))
const thread = (id, project_id, title, more) => ({ id, project_id, title, status: 'idle', created_at: 1, last_activity_at: 1, ...more })
const LONG = 'A project whose name is far too long to fit beside the button'
const threads = [thread('p1', 'alpha', 'Pinned', { pinned: true }), thread('main/alpha', 'alpha', 'Main'), thread('t1', 'alpha', 'Deploy')]

for (const [w, h] of [[1300, 860], [400, 820]]) for (const name of ['alpha', LONG]) {
  const page = await openPage(wasm, w, h), what = `${w}×${h}, ${name.slice(0, 9)}`, phone = w < 780
  const show = status => {
    page.send('flesh_apply_snapshot', { ...snapshot, queue: [], schedules: [], is_running: false, projects: projects(name), project_configs: configs(projects(name)) })
    page.send('flesh_apply_threads', { threads: threads.map((t, i) => i === 1 ? { ...t, status } : t) })
  }
  const sent = () => { const out = []; for (let k = 0; k < 40; k++) { const m = page.read('flesh_pop_outbound'); if (!m) break; out.push(m) } return out }
  const middle = c => c.rect[1] + c.rect[3] / 2
  show('idle')
  if (phone) page.press('Open menu')
  let f = page.draw()
  const add = control(f, `New thread in ${name}`), card = control(f, new RegExp(`^${name}, `, 'i')), row = t => control(page.draw(), new RegExp(`^${t}, `))
  say(add, `${what}: no button for a new thread`)
  say(!f.runs.some(r => /^THREADS/.test(r.text)), `${what}: a title row stands above the threads`)
  if (!add || !card) { say(card, `${what}: no card`); page.close(); continue }
  say(Math.abs(middle(add) - middle(card)) <= 1, `${what}: the button is ${middle(add) - middle(card)} px off the middle of the card`)
  say(card.rect[0] + card.rect[2] - add.rect[0] - add.rect[2] === 7, `${what}: the button ends ${card.rect[0] + card.rect[2] - add.rect[0] - add.rect[2]} px before the card`)
  const label = f.runs.find(r => r.y > card.rect[1] && r.y < middle(card) && name.startsWith(r.text.slice(0, 5)))
  say(label && Math.min(label.x + label.w, label.clip?.[0] + label.clip?.[2] || Infinity) <= add.rect[0], `${what}: the name runs under the button`)

  // One line, except where links are missing
  const beta = control(f, /^beta, /i), bare = control(f, /^bare, /i), lines = c => new Set(f.runs.filter(r => r.x < c.rect[0] + c.rect[2] && r.y > c.rect[1] && r.y < c.rect[1] + c.rect[3]).map(r => Math.round(r.y))).size
  say(!f.runs.some(r => /^\d+ links?/.test(r.text)) && !/link/i.test(card.name + card.value + beta.name + beta.value), `${what}: a card names its links`)
  say(card.rect[3] === (phone ? 40 : 36) && beta.rect[3] === card.rect[3], `${what}: the cards are ${card.rect[3]} and ${beta.rect[3]} px high`)
  say(lines(card) === 1 && lines(bare) === 2 && /No links/.test(bare.name + bare.value), `${what}: ${lines(card)} lines with links, ${lines(bare)} without`)

  // The threads belong to the card above them, not to the next one
  const first = row('Pinned'), last = row('Deploy'), next = control(f, /^beta, /i)
  const above = first.rect[1] - card.rect[1] - card.rect[3], below = next.rect[1] - last.rect[1] - last.rect[3]
  say(above >= 0 && above * 2 <= below, `${what}: ${above} px to the card, ${below} px to the next project`)

  // A new state moves nothing
  show('running')
  const moved = control(page.draw(), `New thread in ${name}`)
  say(moved && moved.rect.join() === add.rect.join(), `${what}: the button moved with the status`)
  show('idle')

  // Another project shows its button to the pointer, a phone always
  const other = () => control(page.draw(), 'New thread in beta')
  say(!!other() === phone, `${what}: the closed project ${phone ? 'has no' : 'has a'} button`)
  if (!phone) { page.hover(/^beta, /i); say(other() && control(page.draw(), /^beta, /i).rect[3] === beta.rect[3], `${what}: no button on the project under the pointer`) }

  // Only the button: the form opens where the thread will be, and the card is not pressed
  sent(); page.press(`New thread in ${name}`)
  const form = control(page.draw(), 'Create'), pinned = row('Pinned'), main = row('Main')
  say(form && form.rect[1] > pinned.rect[1] && form.rect[1] < main.rect[1], `${what}: the form is not between the pinned and the other threads`)
  say(!sent().some(m => /select|activate/i.test(m)), `${what}: the button also pressed the card`)
  if (form) {
    page.press('Create')
    const made = sent().filter(m => m.includes('/api/threads/create'))
    say(made.length === 1 && made[0].includes('alpha'), `${what}: ${made.length} threads made`)
    say(!control(page.draw(), 'Create'), `${what}: the form stayed open`)
  }
  page.press(`New thread in ${name}`); page.press(`New thread in ${name}`)
  say(!control(page.draw(), 'Create'), `${what}: a second press does not fold the form`)

  // In a project that is not open
  if (!phone) page.hover(/^beta, /i)
  page.press('New thread in beta')
  const below2 = control(page.draw(), 'Create')
  say(below2 && below2.rect[1] > control(page.draw(), /^beta, /i).rect[1], `${what}: no form under the closed project`)
  if (below2) { sent(); page.press('Create'); say(sent().some(m => m.includes('/api/threads/create') && m.includes('beta')), `${what}: no thread made in the closed project`) }
  page.close()
}

// A second line adds room for itself. Compare the drawn text bounds with the same
// agents before the build, including the selected frame and a clipped long name.
for (const [w, h] of [[1300, 860], [1067, 720], [390, 844]]) for (const settings of [{}, { theme_mode: 'light' }, { no_gore: true }]) {
  const page = await openPage(wasm, w, h), phone = w < 780
  const what = `${w}×${h} ${settings.no_gore ? 'Business' : settings.theme_mode || 'dark'}`
  const subagents = ['chat-fixes', 'builder', 'agent-with-a-name-that-overflows-the-sidebar', 'reader'].map(id => ({
    id, handle: id, title: id, project_id: 'alpha', project_path: '/home/me/alpha', parent_id: '', workspace_thread_id: 'main/alpha', status: 'running', task: 'x',
  }))
  const show = builds => {
    page.send('flesh_apply_snapshot', { ...snapshot, settings: { ...snapshot.settings, ...settings }, subagents, builds })
    page.send('flesh_apply_threads', { threads: [threads[1]] })
  }
  show([])
  page.motion(1)
  if (phone) page.press('Open menu')
  page.press('Expand subagents')
  page.press(/^@builder,/)
  if (phone) page.press('Open menu')
  const measure = f => subagents.map(({ id }) => {
    const [x, y, width, height] = control(f, new RegExp(`^@${id},`)).rect
    const lines = f.runs.filter(r => r.x >= x && r.x < x + width && r.y + r.h / 2 >= y && r.y + r.h / 2 < y + height)
    const top = Math.min(...lines.map(r => r.y)) - y, bottom = y + height - Math.max(...lines.map(r => r.y + r.h))
    return { x, y, height, top, bottom, count: lines.length }
  })
  const before = measure(page.draw())
  show(subagents.slice(0, 3).map(({ id }, i) => ({
    thread: id, project: 'alpha', owner: '@' + id, gb: 6, since: i ? 0 : 100, ahead: i, blocker: '@chat-fixes',
  })))
  const frame = page.draw(), after = measure(frame)
  const marks = frame.surfaces.filter(s => s.visible && s.slotId === STATUS_MARK_SLOT)
  let growth = 0
  for (const [i, row] of after.entries()) {
    const base = before[i], name = `${what} @${subagents[i].id}`
    say(base.count === 1 && row.count === (i < 3 ? 2 : 1), `${name} has ${row.count} lines`)
    say(row.top >= base.top - .01 && row.bottom >= base.bottom - .01 && Math.abs(row.top - row.bottom) < 1,
      `${name} margins ${row.top}, ${row.bottom} px, one line ${base.top}, ${base.bottom} px`)
    say(row.y === base.y + growth && row.height === base.height + (i < 3 ? 16 : 0), `${name} moved or resized beyond the detail line`)
    say(marks.some(({ rect: [x, y, , h] }) => x >= row.x && x < row.x + 20 && y + h / 2 === row.y + row.height / 2), `${name} mark off centre`)
    growth += row.height - base.height
  }
  const selected = after[1]
  say(boxes(frame).some(b => b.x === selected.x && b.y === selected.y && b.h === selected.height), `${what} selection does not fit the row`)
  page.close()
}
// What each running agent does: one icon in one column, which moves nothing and changes at most once a second
for (const [w, h] of [[1300, 860], [400, 820]]) {
  const page = await openPage(wasm, w, h), what = `agents, ${w} px`, phone = w < 780
  const act = (kind, title = 'x') => ({ live_activities: [{ id: 'a', kind, title, detail: '', status: 'running' }] })
  const agent = (id, handle, more) => ({ id, handle, title: handle, project_id: 'alpha', project_path: '/home/me/alpha', parent_id: '', workspace_thread_id: 'main/alpha', status: 'running', task: 'x', active_phase: 'Thinking', logs: [], ...more })
  const agents = [
    agent('ag-1', 'runs', act('command')), agent('ag-2', 'reads', act('read')), agent('ag-3', 'child', { parent_id: 'ag-2', ...act('search') }),
    agent('ag-4', 'writes', { active_phase: 'Responding' }), agent('ag-5', 'a-handle-that-is-far-too-long-for-this-row', act('edit')),
    agent('ag-6', 'builds'), agent('ag-7', 'thinks'), agent('ag-8', 'tells', act('command', 'mcp__flesh__flesh_message_agent')), agent('ag-9', 'idles', { status: 'idle' }), agent('ag-10', 'failed', { status: 'failed' }),
  ]
  const says = { runs: 'Running command', reads: 'Reading files', writes: 'Writing an answer', 'a-handle': 'Editing files', builds: 'Waiting for', thinks: 'Thinking', tells: 'Using tool' }
  page.send('flesh_apply_snapshot', { ...snapshot, queue: [], schedules: [], is_running: false, projects: projects('alpha'), project_configs: configs(projects('alpha')), subagents: agents, builds: [{ thread: 'ag-6', project: 'x', owner: '@builds', gb: 3, since: 0, ahead: 1, blocker: '@other' }] })
  page.send('flesh_apply_threads', { threads })
  if (phone) page.press('Open menu')
  page.press('Expand subagents')
  if (!phone) page.event(EV.move, 0, 900, 400)
  const row = (f, name) => f.controls.find(c => (c.name || c.value).startsWith(`@${name}`)), text = c => `${c?.name} ${c?.value}`
  let f = page.draw()
  for (const [name, words] of Object.entries(says)) say(text(row(f, name)).includes(words), `${what}: @${name} says "${text(row(f, name))}"`)
  for (const name of ['idles', 'failed']) say(!Object.values(says).some(t => text(row(f, name)).includes(t)), `${what}: @${name} says "${text(row(f, name))}"`)
  const long = f.runs.find(r => r.text.startsWith('@a-handle')), box = row(f, 'a-handle').rect, end = box[0] + box[2] - (phone ? 52 : 25)
  say((long.bounds?.[2] ? long.bounds[0] + long.bounds[2] : long.x + long.w) <= end + 1, `${what}: a long name runs into the icon`)
  // The daemon says what agents do that are not open
  const news = (id, step, at) => page.send('flesh_apply_event', { type: 'agent_step', thread_id: id, d: { agent: id, step }, at })
  const places = f => JSON.stringify([f.controls.filter(c => (c.name || c.value).startsWith('@')).map(c => c.rect), f.runs.filter(r => r.text.startsWith('@')).map(r => [r.x, r.y])])
  const before = places(f)
  say(news('ag-1', 'read', 5000) === 1 && text(row(page.frame(), 'runs')).includes('Reading files'), `${what}: the first change does not show at once`)
  let drawn = 0
  for (let i = 0; i < 40; i++) drawn += news(`ag-${[1, 2, 4, 7][i % 4]}`, ['command', 'search', 'edit'][i % 3], 5010 + i * 20)
  say(drawn === 0, `${what}: ${drawn} of 40 quick changes drew the page`)
  say(text(row(page.frame(), 'runs')).includes('Reading files'), `${what}: an icon changed twice within a second`)
  f = page.draw()
  say(!text(row(f, 'runs')).includes('Reading files'), `${what}: the last change never shows`)
  say(places(f) === before, `${what}: a new icon moved the rows`)
  page.close()
}

console.log(bad ? `${bad} of ${checked} checks failed` : `ok: ${checked} checks, threads follow their project's card`)
process.exit(bad ? 1 : 0)
