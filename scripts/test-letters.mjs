#!/usr/bin/env node
// Draws FLESH without a browser and checks that names in letters of more than one byte, such as @Bjørn, never end the page:
//   node scripts/test-letters.mjs [surface.wasm]
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { openPage } from './page.mjs'

const here = file => fileURLToPath(new URL(file, import.meta.url))
const wasm = readFileSync(process.argv[2] ?? here('../apps/web/surface.wasm'))
const snapshot = JSON.parse(readFileSync(here('fixtures/corners.json'), 'utf8'))
const V = '[Claude Code · Opus 5.6]'
const names = ['@Bjørn', '@Zoë', '@an“x”', '@me…', '@ok🙂', '@a🙂', '@Joe\u0308l', '@', '@é', '@ü', '@ui', '@ui[', '@ui[ø', '@Søren', '@猫猫']
const places = {
  text: s => `Ask ${s}`, 'text before more': s => `Ask ${s} about it`, 'a line of its own': s => s, brackets: s => `(${s})`, heading: s => `# For ${s}`, 'small heading': s => `### ${s}`,
  list: s => `- ${s}`, 'task list': s => `- [ ] ${s}`, 'numbered list': s => `1. ${s}`, quote: s => `> ${s}`, table: s => `| ${s} | x |\n| --- | --- |\n| b | ${s} |`,
  bold: s => `**Ask ${s} now**`, italic: s => `*Ask ${s} now*`, 'both': s => `***${s}***`, struck: s => `~~${s}~~`, link: s => `[${s}](https://example.com)`, code: s => '`' + s + '`',
  'code block': s => '```\n' + s + '\n```', 'own message': s => `> ${V} ask ${s}`, event: s => `[subagent] @other (ag-9) failed: ${s} said no`, result: s => `[Result from subagent @other (ag-9)]: ${s}`,
}
const chat = logs => snapshot.a2ui_jsonl.split('\n').map(line => {
  const m = JSON.parse(line), a = m.updateDataModel?.surfaceId === 'agent-console' && m.updateDataModel.value.agent
  if (a) a.logs = logs
  return JSON.stringify(m)
}).join('\n')
let bad = 0, checked = 0
async function survives(what, logs, more = {}, then = () => {}) {
  checked++
  const page = await openPage(wasm, 1300, 1600)
  try {
    page.send('flesh_apply_snapshot', { ...snapshot, queue: [], schedules: [], user_prompts: [], subagents: [], is_running: false, live_activities: [],
      live_stream_text: '', a2ui_jsonl: chat(logs), ...more })
    page.send('flesh_resume', { project_id: 'alpha', raw_chat: true })
    page.draw()
    then(page)
    if (!page.draw().runs.some(r => r.text === 'The end')) throw Error('the last line is missing')
    page.close()
  } catch (e) { bad++; console.log('✖', what, '-', String(e.message).split('\n')[0]) }
}
for (const name of names) {
  for (const [place, line] of Object.entries(places)) await survives(`${JSON.stringify(name)} as ${place}`, [`> ${V} hello`, line(name), `> ${V} next`, 'The end'])
  await survives(`${JSON.stringify(name)} in a reply that grows`, [`> ${V} hello`, 'The end'], { is_running: true, active_phase: 'Thinking', live_stream_text: `Ask ${name}` })
  // What the page sends for each key, with the caret at every place of the text
  const text = `Ask ${name}, then 🙂 Zoë`
  await survives(`typing ${JSON.stringify(text)}`, [`> ${V} hello`, 'The end'], {}, page => {
    for (let to = 0; to <= text.length; to++) for (let at = 0; at <= to; at++) type(page, text.slice(0, to), at)
  })
}
/** The message box after a key: its text, its height and how many bytes stand behind the caret. */
function type(page, text, caret) {
  const { exports: e, handle } = page, enc = new TextEncoder(), bytes = enc.encode(text), ptr = e.blood_alloc(Math.max(bytes.length, 1), 16) >>> 0
  new Uint8Array(e.memory.buffer, ptr, bytes.length).set(bytes)
  e.flesh_set_prompt(handle, ptr, bytes.length, 38, enc.encode(text.slice(caret)).length)
  e.blood_free(ptr, Math.max(bytes.length, 1))
}
console.log(bad ? `${bad} of ${checked} checks failed` : `ok: ${checked} checks, names in any letters leave the page alive`)
process.exit(bad ? 1 : 0)
