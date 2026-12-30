#!/usr/bin/env node
// Draws the sidebar without a browser and checks the open project's card and its threads:
//   node scripts/test-sidebar.mjs [surface.wasm]
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { EV } from '../apps/web/ui-web/abi.js'
import { STATUS_MARK_SLOT } from '../apps/web/ui-web/embeds.js'
import { boxes, control, MESH, openPage } from './page.mjs'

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

// A closed project still owns its sidebar tree. The menu and the row open the same exact id.
for (const how of ['press', 'menu']) {
  const page = await openPage(wasm, 1300, 860), list = projects('alpha')
  const agent = { id: 'ag-print', handle: 'printer', title: 'Book printing', project_id: 'beta', project_path: list[1].path,
    parent_id: '', workspace_thread_id: 'main/beta', status: 'running', task: 'Print the book' }
  page.send('flesh_apply_snapshot', { ...snapshot, projects: list, project_configs: configs(list), subagents: [agent], is_running: false })
  page.press('Expand agents')
  const row = /^@printer,/
  if (how === 'press') page.press(row)
  else {
    const [x, y, w, h] = control(page.draw(), row).rect
    const menu = page.menuAt(x + w / 2, y + h / 2, 'sub_open')
    say(JSON.stringify(menu).includes('sub_open'), 'no Open action for the closed project’s agent')
  }
  const f = page.draw()
  say(!page.read('flesh_resume_point') && f.runs.some(r => r.text === '@printer' && r.x > 260),
    `beta’s agent did not open via ${how} while alpha was open`)
  page.close()
}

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
  say(card.rect[3] === (phone ? 44 : 36) && beta.rect[3] === card.rect[3], `${what}: the cards are ${card.rect[3]} and ${beta.rect[3]} px high`)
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

// The open project and its only thread share one row; with a second thread the project becomes a heading above them
const agentOf = (id, thread_id = 'main/alpha') => ({ id, handle: id, title: id, project_id: 'alpha', project_path: '/home/me/alpha', parent_id: '', workspace_thread_id: thread_id, status: 'running', task: 'x', active_phase: 'Thinking', logs: [] })
for (const [w, h] of [[1300, 860], [400, 820]]) {
  const page = await openPage(wasm, w, h), what = `one row, ${w} px`, phone = w < 780
  const base = { ...snapshot, queue: [], schedules: [], is_running: false, subagents: [agentOf('a'), agentOf('b')] }
  const show = (list, more = {}, name = 'alpha') => {
    page.send('flesh_apply_snapshot', { ...base, projects: projects(name), project_configs: configs(projects(name)), ...more })
    page.send('flesh_apply_threads', { threads: list })
  }
  const main = more => thread('main/alpha', 'alpha', 'alpha', more), deploy = thread('t1', 'alpha', 'Deploy')
  const said = c => c?.name || c?.value || '', row = (f, name) => f.controls.find(c => said(c).startsWith(name))
  const sent = () => { const out = []; for (let k = 0; k < 40; k++) { const m = page.read('flesh_pop_outbound'); if (!m) break; out.push(m) } return out }
  const inside = (f, c) => f.runs.filter(r => r.y > c.rect[1] && r.y < c.rect[1] + c.rect[3] && r.x > c.rect[0] && r.x < c.rect[0] + c.rect[2]).map(r => r.text)
  const framed = (f, c) => boxes(f).some(b => b.x === c.rect[0] && b.y === c.rect[1] && b.w === c.rect[2] && b.h === c.rect[3])
  const drawer = () => { if (phone && !control(page.draw(), 'Close menu')) page.press('Open menu') }
  const away = () => page.event(EV.move, 0, phone ? 200 : 900, 640)
  page.send('flesh_apply_mesh_snapshot', MESH)
  show([main()]); drawer(); away()
  let f = page.draw(), one = row(f, 'alpha, ')
  say(said(one) === 'alpha, Main, 2 agents working' && !row(f, 'Main'), `${what}: it says "${said(one)}", and the thread ${row(f, 'Main') ? 'has' : 'has no'} row`)
  say(inside(f, one).join(' ') === 'alpha / Main 2', `${what}: it shows "${inside(f, one).join(' ')}"`)
  say(framed(f, one) && one.rect[3] === (phone ? 44 : 36), `${what}: no frame, or ${one.rect[3]} px high`)

  // The agents hang directly below it, and folding moves only what follows
  page.press('Expand subagents'); away(); f = page.draw()
  say(row(f, '@a').rect[1] - one.rect[1] - one.rect[3] <= 2 && row(f, '@a').rect[0] === 42, `${what}: the agents are at ${row(f, '@a').rect}`)
  page.press('Collapse subagents'); away()
  say(!row(page.draw(), '@a'), `${what}: the agents stay unfolded`)
  page.press('Expand subagents'); away()

  // Pressing it opens Main, also from an agent's page
  page.press(/^@a,/); drawer(); away(); f = page.draw()
  say(!f.controls.some(c => /^alpha, /.test(said(c)) && boxes(f).some(b => b.x === c.rect[0] && b.y === c.rect[1] && b.h === 30)), `${what}: a second frame`)
  sent(); page.press(/^alpha, Main/)
  say(sent().some(m => m.includes('/api/projects/open') && m.includes('alpha')), `${what}: it does not open its project`)
  drawer(); away()

  // One menu for both. The thread's entries are in it only while the row is shared
  const at = c => [c.rect[0] + 60, c.rect[1] + c.rect[3] / 2], entries = m => (m?.slices ?? []).flatMap(x => [x.action, ...x.subs.map(b => b.action)])
  for (const [action, words] of [['th_fork', ['/api/threads/fork', 'main/alpha']], ['th_pin', ['/api/threads/organize', 'pin']]]) {
    sent(); const menu = page.menuAt(...at(row(page.draw(), 'alpha, ')), action), got = sent().join(' ')
    say(menu?.title === 'alpha' && ['proj_goal', 'proj_arch', 'proj_rm', 'th_fork', 'th_pin'].every(a => entries(menu).includes(a)), `${what}: the menu has ${entries(menu)}`)
    say(words.every(x => got.includes(x)), `${what}: ${action} sends ${got}`)
  }
  show([main()], { subagents: [] })
  sent(); say(entries(page.menuAt(...at(row(page.draw(), 'alpha, ')), 'th_settle')).includes('th_settle') && sent().join().includes('settle'), `${what}: an idle thread cannot be settled`)
  show([main()], {}); away()

  // From one row to a heading and back: nothing jumps, and the agents are only pushed
  page.motion(1)
  const film = list => {
    page.draw(); const path = []
    page.send('flesh_apply_threads', { threads: list })
    for (let i = 0; i < 24; i++) { const f = page.frame(16); const r = ['@a', 'beta, ', 'alpha, '].map(n => row(f, n).rect); path.push([...r.map(x => x[1]), r[0][0] % 15 === 42 % 15 ? 0 : 1]) }
    return path
  }
  const steps = (path, k) => path.slice(1).map((p, i) => p[k] - path[i][k])
  for (const [way, list, sign] of [['splits', [deploy, main()], 1], ['joins', [main()], -1]]) {
    const path = film(list)
    for (const [k, name] of [[0, 'the first agent'], [1, 'the next project']]) {
      const s = steps(path, k), total = path.at(-1)[k] - path[0][k]
      say(Math.sign(total) === sign && Math.abs(total) >= 45 && Math.max(...s.map(Math.abs)) <= 24, `${what}, it ${way}: ${name} moves ${path.map(p => p[k])}`)
      say(s.every(d => d * sign >= -.5), `${what}, it ${way}: ${name} turns round: ${s}`)
    }
    say(new Set(path.map(p => p[2])).size === 1, `${what}, it ${way}: the name moves`)
    say(path.slice(0, 8).some(p => p[3] > 0) && path.at(-1)[3] === 0, `${what}, it ${way}: half-open rows ${path.map(p => p[3])}`)
  }
  page.motion(0)
  const still = film([deploy, main()])
  say(still.every(p => p.join() === still.at(-1).join()), `${what}: it moves although nothing should`)
  page.motion(1); away(); f = page.draw()

  // The heading has no frame and no thread's words; only the open thread is framed
  const head = row(f, 'alpha, '), rows = ['Deploy, ', 'Main, '].map(n => row(f, n))
  say(said(head) === 'alpha, Agents working' && inside(f, head).join() === 'alpha' && !framed(f, head), `${what}: the heading says "${said(head)}", shows "${inside(f, head)}"${framed(f, head) ? ' and has a frame' : ''}`)
  say(rows.map(r => framed(f, r)).join() === 'false,true', `${what}: frames ${rows.map(r => framed(f, r))}`)
  say(rows.every(r => r.rect[3] === (phone ? 36 : 30) && r.rect[0] === head.rect[0] + 15), `${what}: thread rows at ${rows.map(r => r.rect)}`)
  say(!entries(page.menuAt(...at(head))).some(a => a.startsWith('th_')), `${what}: the heading has the menu of a thread`)
  sent(); page.press(/^Deploy, /); drawer(); away(); f = page.draw()
  say(framed(f, row(f, 'Deploy, ')) && !framed(f, row(f, 'Main, ')), `${what}: the frame does not follow the open thread`)
  sent(); page.press(/^alpha, /); say(sent().some(m => m.includes('/api/projects/open')), `${what}: the heading opens nothing`)
  drawer(); away()

  // Several states, each in one row and in the heading
  const says = (text, why) => { const got = said(row(page.draw(), 'alpha, ')); say(got === text, `${what}, ${why}: "${got}"`) }
  show([main(), thread('t1', 'alpha', 'Deploy', { unread_count: 1 })], { subagents: [] }); says('alpha, Unread', 'an unread thread')
  show([main({ settled_at: 5 })], { subagents: [] }); says('alpha, Main, Settled', 'a settled thread')
  show([main({ status: 'failed' })], { subagents: [] }); says('alpha, Main, Failed', 'a failed thread')
  show([{ ...main(), title: 'Release' }], { subagents: [] }); says('alpha, Release, Idle', 'another name')
  say(inside(page.draw(), row(page.draw(), 'alpha, ')).join(' ') === 'alpha / Release', `${what}: another name does not show`)
  page.send('flesh_apply_threads', { threads: [] }); says('alpha, Main, Idle', 'before the threads are known, as on another machine')
  show([main(), { ...deploy, archived_at: 9 }], { subagents: [] }); says('alpha, Main, Idle', 'an archived thread')
  page.press(/^Show archived/); away(); say(row(page.draw(), 'Deploy, ') && row(page.draw(), 'Main, '), `${what}: the archived thread does not come back`)
  page.press(/^Hide archived/); away(); says('alpha, Main, Idle', 'archived threads hidden again')
  show([main()], { subagents: [], archived_paths: ['/home/me/alpha'] })
  page.press(/^Show archived/); away(); f = page.draw()
  say(row(f, 'alpha, Main') && inside(f, row(f, 'alpha, ')).includes('ARCH'), `${what}: an archived project shows "${row(f, 'alpha, ') && inside(f, row(f, 'alpha, '))}"`)
  page.press(/^Hide archived/); away()

  // Unsent text: a pen in the row while another chat is open
  show([main()]); page.press(/^@a,/); page.send('flesh_draft_marks', ['main/alpha']); drawer(); away()
  says('alpha, Main, 2 agents working, unsent text', 'a draft'); page.send('flesh_draft_marks', [])

  // A build adds its line, and nothing is cut
  const before = row(page.draw(), 'alpha, ').rect[3]
  show([main()], { builds: [{ thread: 'main/alpha', project: 'alpha', owner: 'alpha', gb: 6, since: 100, ahead: 0, blocker: '' }] }); f = page.draw(); one = row(f, 'alpha, ')
  say(one.rect[3] === before + (phone ? 12 : 16) && inside(f, one).some(t => /^Building/.test(t)), `${what}: with a build ${one.rect[3]} px, ${inside(f, one)}`)

  // The name of the thread gives way first, then it goes, and only then is the project's name cut
  const shownAt = list => { show(list[1], {}, list[0]); away(); const f = page.draw(), c = row(f, list[0]); return f.runs.filter(r => r.y > c.rect[1] && r.y < c.rect[1] + c.rect[3] && r.x > c.rect[0] && r.x < c.rect[0] + c.rect[2]).map(r => ({ ...r, end: Math.min(r.x + r.w, r.clip?.[2] ? r.clip[0] + r.clip[2] : Infinity), limit: control(f, 'Collapse subagents').rect[0] })) }
  const longThread = shownAt(['alpha', [{ ...main(), title: LONG }]]), longBoth = shownAt([LONG, [{ ...main(), title: LONG }]])
  say(longThread[0].text === 'alpha' && longThread[1].text === '/' && longThread[0].end < longThread[1].x, `${what}: with a long thread it shows ${longThread.map(r => r.text)}`)
  if (!phone) say(!longBoth.some(r => r.text === '/'), `${what}: with two long names it shows ${longBoth.map(r => r.text)}`)
  for (const r of [longThread, longBoth].flat()) say(/^\d$/.test(r.text) || r.end <= r.limit, `${what}: "${r.text}" runs into the buttons`)

  // The rail folds away and comes back with the same row
  if (!phone) {
    show([main()]); page.press('Collapse sidebar'); page.draw(); say(!row(page.draw(), 'alpha, Main'), `${what}: it stays in the folded sidebar`)
    page.press('Expand sidebar'); page.draw(); says('alpha, Main, 2 agents working', 'the sidebar unfolded')
    // The buttons for the thread come where they cut no name, and move nothing
    show([main()], { subagents: [] }); away(); const was = JSON.stringify(row(page.draw(), 'alpha, ').rect)
    page.hover(/^alpha, /); f = page.draw()
    say(control(f, 'Fork thread') && control(f, 'Settle thread') && JSON.stringify(row(f, 'alpha, ').rect) === was, `${what}: no buttons under the pointer, or they moved the row`)
  } else say(control(page.draw(), 'Project menu'), `${what}: no button for the menu`)
  page.close()
}

console.log(bad ? `${bad} of ${checked} checks failed` : `ok: ${checked} checks, threads follow their project's card`)
process.exit(bad ? 1 : 0)
