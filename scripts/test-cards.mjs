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
  for (const prefix of ['Synthesized tones', 'System alerts', 'Saved on this device']) {
    check(style.some(r => r.text.startsWith(prefix.split(' ')[0]) && r.text.length < 48), prefix + ' wraps')
  }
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
  const selected = () => p.draw().runs.some(r => r.text === '✓')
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
  assert.ok(!has('Save securely'))
  p.press(/Expand Review secret/)
  assert.ok(has('Save securely'))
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
  q.press(/^Fold QUEUED/)
  assert.ok(!control(q.draw(), 'Remove queued message'))
  q.press(/^Expand QUEUED/)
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
assert.deepEqual(failures, [])
console.log('ok: folding cards, phone settings, agent headers and short quotes')
