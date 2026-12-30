// Device-local folds and narrow card layouts. Run with node scripts/test-cards.mjs surface.wasm
import { readFileSync } from 'node:fs'
import { openPage, control, boxes } from './page.mjs'
import assert from 'node:assert/strict'
import { EV } from '../apps/web/ui-web/abi.js'
const wasm = readFileSync(process.argv[2] || new URL('../apps/web/surface.wasm', import.meta.url))
const fixture = JSON.parse(readFileSync(new URL('fixtures/corners.json', import.meta.url)))
const base = { ...fixture, queue: [], is_running: false }
const request = kind => ({
  kind, id: kind, title: 'Review ' + kind, thread_id: 'main/alpha', project_id: 'alpha',
  status: 'pending', blocking: true, command: 'echo example',
  questions: kind === 'question' ? Array.from({ length: 5 }, (_, i) => ({
    id: 'item' + i, question: 'Choose a colour', options: [{ label: 'Red' }, { label: 'Green' }]
  })) : []
})
const failures = []
for (const w of [375, 390, 250, 260]) {
  const page = await openPage(wasm, w, 960)
  const show = more => { assert.equal(page.send('flesh_apply_snapshot', { ...base, ...more }), 1); return page.draw() }
  const check = (ok, name) => { if (!ok) failures.push(w + ' ' + name) }
  const helper = { id: 'a', handle: 'helper', title: 'helper', project_id: 'alpha', project_path: '/home/me/alpha', parent_id: '', workspace_thread_id: 'main/alpha', status: 'idle', task: 'x', model: 'very-long-model-name', harness: 'codex', effort: 'high' }
  show({ subagents: [helper] })
  page.tap(25, 24)
  page.press('Expand subagents')
  page.press(/helper/)
  const runs = page.draw().runs
  check(runs.some(r => r.text === 'Back'), 'compact agent header')
  check(!runs.some(r => r.text.startsWith('Sending a message') && r.text.length > 60), 'transcript hint wraps')
  page.tap(25, 24)
  page.press('Settings')
  page.press('Style')
  const style = page.draw().runs
  // On as many lines as they need, with no word lost
  const lines = style.map(r => r.text).join(' ')
  for (const text of ['Synthesized tones when an agent finishes, fails, or needs input', 'System alerts while this tab is in the background']) {
    check(lines.includes(text), text + ' is whole')
    if (w < 300) check(!style.some(r => r.text === text), text + ' wraps')
  }
  check(style.some(r => r.text === 'Only for this device'), 'the card says that it is for this device')
  page.close()
}
for (const w of [390, 1300]) {
  const p = await openPage(wasm, w, 880)
  const show = (...kinds) => { p.send('flesh_apply_snapshot', { ...base, user_prompts: kinds.map(request) }); return p.draw() }
  const has = re => control(p.draw(), re)
  show('question')
  if (!has('Fold Review question')) { failures.push('no fold'); p.close(); continue }
  const row = p.draw().runs.find(r => r.text === 'Red')
  p.tap(row.x + 5, row.y + 5)
  const selected = () => p.draw().runs.some(r => r.text === '✓') || !!has(/^Red, chosen/)
  assert.ok(selected())
  p.press('Fold Review question')
  show('question')
  assert.ok(!has('Submit') && has(/Expand Review question, WAITING, 5 questions/))
  p.press(/Expand Review question/)
  assert.ok(selected())

  p.event(EV.move, 0, row.x + 5, row.y + 5)
  p.event(EV.scroll, 0, 0, -90)
  const position = () => p.draw().runs.filter(r => r.text.includes('Choose a colour')).map(r => [r.text, Math.round(r.y)])
  const scrolled = position()
  p.press('Fold Review question')
  show('question')
  p.press(/Expand Review question/)
  if (w >= 780) assert.ok(scrolled[0][0].startsWith('2.'))
  assert.deepEqual(position(), scrolled)
  p.press('Fold Review question')
  show('question', 'approval')
  assert.ok(has(/Expand Review question/) && has('Fold Review approval'))
  p.press('Fold Review approval')
  show('question', 'approval', 'secret')
  assert.ok(has(/Expand Review approval/) && has('Fold Review secret'))
  p.press('Fold Review secret')
  assert.ok(!has(/^Save/))
  p.press(/Expand Review secret/)
  assert.ok(has(/^Save/))
  show()
  p.press(/scheduled, next|^Scheduled:/)
  p.press('Fold Scheduled messages')
  assert.ok(!has('Show what this scheduled message says'))
  p.press(/Expand Scheduled messages/)
  assert.ok(has('Show what this scheduled message says'))
  p.send('flesh_add_citation', { source: 'agent', text: 'WÜW 🧪', id: 'QTE #1', context: '' })
  const frame = p.draw(), composer = boxes(frame).findLast(b => b.r[0] === 24)
  const x = control(frame, 'Remove citation').rect
  assert.ok(x[0] + x[2] < composer.x + composer.w - 20)
  for (let n = 1; n <= 5; n++) p.send('flesh_add_attachment', { id: 'att-' + n, is_image: true, name: 'image.png', size: 2048 })
  assert.ok(!p.draw().runs.some(r => r.text === 'image.png'))
  const seen = new Set()
  for (let n = 0; n < 5; n++) {
    for (const r of p.draw().runs) if (/^IMG #/.test(r.text)) seen.add(r.text)
    if (!has(/^Next attachments/)) break
    p.press(/^Next attachments/)
  }
  assert.equal(seen.size, 5)
  p.close()
  const q = await openPage(wasm, w, 880)
  q.send('flesh_apply_snapshot', fixture)
  q.press(/^Fold queue, \d+ queued/)
  assert.ok(!control(q.draw(), 'Remove queued message'))
  q.press(/^Expand queue, \d+ queued/)
  assert.ok(control(q.draw(), 'Remove queued message'))
  q.send('flesh_radial_commit', 'glob_goal')
  q.press('Fold Persistent goal')
  assert.ok(!control(q.draw(), 'Pursue'))
  q.press(/^Expand Persistent goal/)
  assert.ok(control(q.draw(), 'Pursue'))
  q.close()
}
// A 1600px window at 150% fits all five compact chips without pagination.
for (const w of [1066, 1067]) {
  const page = await openPage(wasm, w, 706)
  page.send('flesh_apply_snapshot', base)
  for (let i = 1; i <= 5; i++) page.send('flesh_add_attachment', { id: 'att-' + i, name: 'image.png', size: 45834, is_image: true })
  const frame = page.draw()
  assert.equal(frame.runs.filter(r => /^IMG #/.test(r.text)).length, 5)
  assert.ok(!control(frame, /^Next attachments/))
  page.close()
}
// On a phone nothing above the composer lies over the tabs, the composer or other text, and what is cut can be read
// elsewhere. The heights are what a browser leaves: a low one, a common one.
const words = 'Should we plant the lavender beside the garden path this spring, so the bees can reach the flowers before the roses open?'
const ask = { ...request('question'), agent_handle: 'workspace', blocking: false, questions: [{ id: 'q', header: 'Planting', question: words, options: [
  { label: 'Yes, plant them', description: 'Marks the sunny border, measures the gaps and records both rows in /garden/plots/north/borders/lavender/early-spring-planting-plan.txt' },
  { label: 'No, I prefer the shade', description: 'Leave the path clear and draw the shaded border on the garden plan' }] }] }
const approve = { ...request('approval'), reason: 'The soil is warm enough and every seedling has a second pair of leaves', risk: 'high', command: 'garden plan --bed north --include lavender --include rosemary --spacing thirty --preview' }
const long = 'measure all shelves in the reading room and count the books on each one before moving to the next shelf'
const goal = status => [{ project_id: 'alpha', text: long, active: true, iteration: 12, status }]
const queue = Array.from({ length: 56 }, (_, i) => ({ id: i + 1, agent: 'claude', mode: 'queue', project_id: 'alpha', prompt: `Waiting ${i + 1}: please check the garden border once more`, from_handle: i % 2 ? 'user' : 'builder', typed_by: i % 2 ? 'owner' : '' }))
const busy = { is_running: true, active_prompt: 'check the garden border', queue }
const states = {
  question: { user_prompts: [ask] }, 'question, busy': { ...busy, goals: goal('pursuing'), user_prompts: [ask] }, approval: { user_prompts: [approve] }, secret: { user_prompts: [{ ...request('secret'), reason: approve.reason }] },
  'two requests': { user_prompts: [ask, approve] }, queue: busy, 'queue and goal': { ...busy, goals: goal('pursuing') }, 'failed goal': { goals: goal('failed') }, 'no schedules': { ...busy, schedules: [] }, idle: { schedules: [] },
}
for (const width of [320, 375, 393, 430]) for (const scale of [1, 1.5]) for (const height of [600, 760]) for (const tab of ['Work', 'Chat']) {
  const w = Math.floor(width / scale), h = Math.floor(height / scale)
  for (const [name, state] of Object.entries(states)) {
    const p = await openPage(wasm, w, h)
    const at = `${width}x${height} at ${scale * 100} %, ${tab}, ${name}: `, check = (ok, what) => { if (!ok) failures.push(at + what) }
    p.send('flesh_apply_snapshot', { ...base, goals: [], user_prompts: [], ...state }); p.press(tab)
    const frame = p.draw(), all = boxes(frame), composer = all.findLast(b => Math.round(b.r[0]) === 24 && b.w > w - 24), under = control(frame, tab)?.rect
    if (!composer || !under) { failures.push(at + 'no composer'); continue }
    const show = b => b.map(Math.round).join(' ')
    const buttons = frame.controls.filter(c => c.rect[2] > 0 && c.rect[3] > 0 && c.name !== '').map(c => ({ n: c.name || c.value, r: c.rect }))
    for (const { n, r } of buttons) check(r[0] >= 0 && r[0] + r[2] <= w + 0.5, `"${n}" is out of the window (${show(r)})`)
    // Everything in the composer, side by side. The buttons of the page scroll on behind it.
    const inside = buttons.filter(({ n, r }) => r[1] > composer.y && !/^(Ask|Steer Claude|Explain project|Fix failing checks|Adapt workspace)/.test(n))
    for (const [i, a] of inside.entries()) for (const b of inside.slice(0, i))
      check(Math.min(a.r[0] + a.r[2], b.r[0] + b.r[2]) - Math.max(a.r[0], b.r[0]) < 0.5 || Math.min(a.r[1] + a.r[3], b.r[1] + b.r[3]) - Math.max(a.r[1], b.r[1]) < 0.5, `"${a.n}" lies over "${b.n}"`)
    if (state.is_running) check(inside.some(b => b.n === '+Queue') && !frame.runs.some(r => r.y > composer.y && r.w < 12 && /…/.test(r.text)), 'the composer cuts its buttons')
    check(frame.controls.some(c => /^(Ask anything|Steer Claude Code)/.test(c.name) && !/Shift/.test(c.name)), 'the hint of the composer does not fit a phone')
    // Texts above the composer that are not scrolled out of sight
    const shows = r => !r.bounds[3] || r.y + r.h / 2 > r.bounds[1] && r.y + r.h / 2 < r.bounds[1] + r.bounds[3]
    const seen = frame.runs.filter(r => r.y > under[1] + under[3] + 8 && r.y + r.h / 2 < composer.y && r.text.trim())
    const [card] = all.filter(b => b.overlay && [20, 13].includes(Math.round(b.r[0])) && b.w > w - 24 && b.y < composer.y).sort((a, b) => a.y - b.y)
    for (const [what, b] of Object.entries({ card, composer })) check(!b || b.alpha > 0.99, `the page shows through the ${what} (${b?.alpha})`)
    if (state.user_prompts) {
      check(card?.y >= under[1] + under[3], `the card lies over the tabs (${card?.y} < ${under[1] + under[3]})`)
      const read = new Set(), reach = new Set()
      for (let n = 0; n < 40; n++) {
        const f = p.draw()
        for (const r of f.runs) if (shows(r) && r.y > (card?.y ?? 0) && r.y + r.h < composer.y) { for (const x of r.text.split(/\s+/)) read.add(x); if (/…/.test(r.text)) read.add('…' + r.text) }
        for (const c of f.controls) if (c.rect[1] >= (card?.y ?? 0) - 1 && c.rect[1] + c.rect[3] <= composer.y) reach.add(c.name || c.value)
        p.event(EV.move, 0, w / 2, (card?.y ?? 0) + 60); p.event(EV.scroll, 0, 0, -24)
      }
      const said = [...read].join(' ')
      for (const r of state.user_prompts) {
        const text = r.kind === 'question' ? [r.title, words, ...r.questions[0].options.map(o => o.label)] : [r.title, r.reason]
        for (const x of text.join(' ').split(' ')) check(read.has(x), `"${x}" cannot be read in ${said.slice(0, 200)}`)
        for (const b of { question: [/^Yes, plant/, /^No, I/, /^Dismiss/, /^Submit/], approval: [/^Deny/, /^Always allow/, /^Approve once/], secret: [/^Decline/, /^Save/] }[r.kind]) check([...reach].some(n => b.test(n)), `${b} cannot be reached`)
      }
      for (const x of read) check(!/^…/.test(x) || /question|@/.test(x), `cut: ${x}`)
      p.close()
      continue
    }
    const text = seen.filter(r => r.overlay && (!card || r.y > card.y) && shows(r))
    for (const [i, a] of text.entries()) for (const b of text.slice(0, i))
      check(Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) < 1 || Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) < 3 || a.y + a.h > composer.y, `"${a.text}" lies over "${b.text}"`)
    if (state.queue && h > 420) {
      const first = control(frame, 'Remove queued message'), row = text.find(r => /^Waiting 1/.test(r.text))
      check(card?.y >= under[1] + under[3] && first && row, `the queue does not show (${card?.y})`)
      check(!row || row.text.length > 16 || row.w > w * 0.55, `the message has no room: "${row?.text}"`)
      if (w < 260) check(text.some(r => r.text === '#1 · @builder'), 'the compact sender does not show')
      else {
        const number = text.find(r => r.text === '#1')
        check(number && text.some(r => r.text === '@builder' && r.y === number.y && r.x > number.x), 'the sender does not show beside #1')
      }
    }
    if (state.goals && h > 480) {
      check(frame.runs.some(r => /^Pursuing goal · #12$|^Goal stopped by an error$/.test(r.text)), 'the state of the goal is cut')
      if (state.goals[0].status === 'pursuing') {
        if (!control(frame, /^Show the whole goal/)) { check(false, 'the goal cannot be read'); p.close(); continue }
        p.press(/^Show the whole goal/)
        const lines = p.draw().runs.filter(r => r.y > under[1] + 60).map(r => r.text).join(' ')
        check(long.split(' ').slice(0, 9).every(x => lines.includes(x)), 'the goal does not unfold')
        check(control(p.draw(), 'Show less of the goal'), 'the goal does not fold again')
      } else check(control(frame, 'Try again') && control(frame, /^Clear/), 'the goal has no buttons')
    }
    p.close()
  }
}
if (failures.length) { console.log(failures.slice(0, 60).map(f => '✖ ' + f).join('\n')); console.log(failures.length + ' wrong'); process.exit(1) }
console.log('ok: folding cards, phone layout at 100 and 150 %, phone settings, agent headers and short quotes')
