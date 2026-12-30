// node scripts/test-questions.mjs [surface.wasm]
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { openPage, control } from './page.mjs'
import { EV, A11Y_FLAG } from '../apps/web/ui-web/abi.js'

const wasm = readFileSync(process.argv[2] ?? new URL('../apps/web/surface.wasm', import.meta.url))
const fixture = JSON.parse(readFileSync(new URL('fixtures/corners.json', import.meta.url)))
const questions = [
  { id: 'memory', question: 'How much memory?', options: ['48 GB', '24 GB', '8 GB'].map(label => ({ label, description: 'Build allowance' })) },
  { id: 'settings', question: 'Restore settings?', options: ['All of them', 'Only agent memory', 'Leave as they are now'].map(label => ({ label })) },
]
const card = { kind: 'async_question', id: 'ask', thread_id: 'main/alpha', project_id: 'alpha', title: 'Build limits', blocking: false, questions }

for (const w of [393, 1250]) {
  const page = await openPage(wasm, w, 1050)
  const show = p => page.send('flesh_apply_snapshot', { ...fixture, queue: [], schedules: [], is_running: false, user_prompts: [p] })
  const find = name => control(page.draw(), name)
  const disabled = () => !!(find('Submit').flags & A11Y_FLAG.disabled)
  const type = (n, text) => {
    page.press('Answer ' + n)
    // page.event converts coordinates to sixteenths. EV.text takes the codepoint directly.
    for (const c of text) page.event(EV.text, 0, 0, c.codePointAt(0) / 16)
  }
  const sent = () => {
    const rpc = JSON.parse(page.read('flesh_pop_outbound'))
    assert.equal(rpc.endpoint, '/api/prompts/answer')
    return JSON.parse(rpc.body_json).answers
  }
  show(card)
  assert.ok(disabled() && find('Question 1 is open'), 'a blank questionnaire must wait')
  page.press(/^48 GB/)
  assert.ok(disabled() && find('Question 2 is open'))
  page.press('Submit')
  assert.equal(page.read('flesh_pop_outbound'), '')
  const at = [...find('Submit').rect]
  type(2, 'Only agent memory')
  assert.ok(find(/^Only agent memory, chosen/) && find(/^48 GB, chosen/))
  assert.deepEqual([...find('Submit').rect], at)
  assert.ok(!disabled())
  page.press('Submit')
  assert.deepEqual(sent(), [
    { question_id: 'memory', selected: ['48 GB'], other_text: '' },
    { question_id: 'settings', selected: ['Only agent memory'], other_text: '' },
  ])
  assert.ok(disabled())
  page.send('flesh_question_failed', 'ask')
  show(card)
  assert.ok(!disabled() && find('Answer 2').value === 'Only agent memory')
  assert.ok(page.draw().runs.some(r => r.text.includes('Send failed')))
  page.press('All of them')
  page.press(/^24 GB/)
  assert.ok(!find(/^48 GB, chosen/) && !find(/^Only agent memory, chosen/))
  page.press('Submit')
  assert.deepEqual(sent().map(a => a.selected), [['24 GB'], ['All of them']])
  show({ ...card, status: 'answered' })
  assert.ok(!find('Submit'))

  show({ ...card, id: 'plan', kind: 'question', blocking: true, questions: [
    { id: 'reason', question: 'Why?' }, { ...questions[1], multi_select: true },
  ] })
  page.press('All of them')
  page.press('Only agent memory')
  type(1, 'Our build')
  type(2, 'Another')
  page.press('Submit')
  assert.deepEqual(sent(), [
    { question_id: 'reason', selected: [], other_text: 'Our build' },
    { question_id: 'settings', selected: ['All of them', 'Only agent memory'], other_text: 'Another' },
  ])
  show({ ...card, id: 'single', questions: [{ id: 'why', question: 'Why?' }] })
  type(1, '   ')
  assert.ok(disabled())
  type(1, 'Custom')
  page.press('Submit')
  assert.equal(sent()[0].other_text, 'Custom')

  show({ ...card, id: 'long', questions: [{ ...questions[0], options: Array.from({ length: 28 }, (_, i) => ({ label: 'Option ' + i })) }, questions[1]] })
  page.press('Option 0')
  assert.ok(!find('Only agent memory'))
  page.press('Question 2 is open')
  page.press('Only agent memory')
  assert.ok(!disabled())
  page.close()
}
console.log('ok: question choices, typed answers, open questions, retry and scrolling on phone and desktop')
