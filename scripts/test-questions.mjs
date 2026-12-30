// node scripts/test-questions.mjs [surface.wasm] [--browser]
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { openPage, control } from './page.mjs'
import { EV, A11Y_FLAG } from '../apps/web/ui-web/abi.js'

const wasm = readFileSync(process.argv[2] && process.argv[2] !== '--browser' ? process.argv[2] : new URL('../apps/web/surface.wasm', import.meta.url))
const fixture = JSON.parse(readFileSync(new URL('fixtures/corners.json', import.meta.url)))
const questions = [
  { id: 'memory', question: 'How much memory?', options: ['48 GB', '24 GB', '8 GB'].map(label => ({ label, description: 'Build allowance' })) },
  { id: 'settings', question: 'Restore settings?', options: ['All of them', 'Only agent memory', 'Leave as they are now'].map(label => ({ label })) },
]
const card = { kind: 'async_question', id: 'ask', thread_id: 'main/alpha', project_id: 'alpha', title: 'Build limits', blocking: false, questions }

for (const w of [393, 1250]) {
  const page = await openPage(wasm, w, w < 780 ? 1050 : 1320)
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
  if (w === 393) {
    const small = page.event(EV.resize, 0, w, 505)
    assert.ok(control(small, 'Answer 2')?.rect[3] >= 43, 'keep the focused answer above the keyboard')
  }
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

  show({ ...card, id: 'reverse' })
  page.press('Only agent memory')
  assert.ok(disabled() && find('Question 1 is open'))
  page.press(/^24 GB/)
  page.press(/^48 GB/)
  page.press('Submit')
  assert.deepEqual(sent().map(a => a.selected), [['48 GB'], ['Only agent memory']])

  // The same option label may be offered twice.
  show({ ...card, id: 'repeat', questions: [questions[1], { ...questions[1], id: 'followup' }] })
  type(1, 'Only agent memory')
  assert.ok(disabled() && find('Question 2 is open'))
  assert.equal(page.draw().controls.filter(c => /^Only agent memory, chosen/.test(c.name || c.value)).length, 1)
  type(2, 'Local only')
  page.press('Submit')
  assert.deepEqual(sent(), [
    { question_id: 'settings', selected: ['Only agent memory'], other_text: '' },
    { question_id: 'followup', selected: [], other_text: 'Local only' },
  ])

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
  show({ ...card, id: 'one', questions: [{ ...questions[1], allow_other: false }] })
  assert.ok(!find('Answer 1'))
  page.press('Only agent memory')
  page.press('Submit')
  assert.deepEqual(sent()[0].selected, ['Only agent memory'])

  show({ ...card, id: 'plain-a', questions: [{ id: 'why', question: 'Why?' }] })
  type(1, 'Prior answer')
  show({ ...card, id: 'plain-b', questions: [{ id: 'why', question: 'Why?' }] })
  assert.ok(!find('Answer 1').value && disabled())
  const secret = id => show({ ...card, title: 'Sample', kind: 'secret', id, questions: [], blocking: true })
  secret('first')
  page.press(/^Enter (the secret|Sample)/)
  for (const c of 'Example') page.event(EV.text, 0, 0, c.codePointAt(0) / 16)
  assert.ok(find(/^Enter (the secret|Sample)/).value)
  secret('second')
  assert.ok(!find(/^Enter (the secret|Sample)/).value, 'new requests must start empty')
  page.press(/^Save/)
  assert.equal(page.read('flesh_pop_outbound'), '')
  secret('first')
  assert.ok(!find(/^Enter (the secret|Sample)/).value)
  for (const decline of [false, true]) {
    const id = decline ? 'declined' : 'saved'
    secret(id)
    page.press('Enter the secret')
    for (const c of 'Example') page.event(EV.text, 0, 0, c.codePointAt(0) / 16)
    page.press(decline ? 'Decline' : /^Save/)
    const req = JSON.parse(JSON.parse(page.read('flesh_pop_outbound')).body_json)
    assert.ok(req.prompt_id === id && req.decline === decline && req.value === (decline ? '' : 'Example'))
    secret(id)
    assert.ok(!find('Enter the secret').value)
  }
  show({ ...card, id: 'empty', questions: [] })
  assert.ok(disabled() && page.draw().runs.some(r => r.text.includes('No questions')))

  for (const [kind, button, endpoint] of [['secret', 'Decline', 'secret'], ['approval', 'Deny', 'approve']]) {
    show({ ...card, kind, id: kind, questions: [], blocking: true })
    assert.ok(!find('Submit') && !find('Answer 1'))
    page.press(button)
    assert.equal(JSON.parse(page.read('flesh_pop_outbound')).endpoint, '/api/prompts/' + endpoint)
  }
  page.close()
}
console.log('ok: question choices, typed answers, open questions, retry and scrolling on phone and desktop')
if (process.argv.includes('--browser')) await import('./test-question-press.mjs')
