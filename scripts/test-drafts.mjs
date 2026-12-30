#!/usr/bin/env node
// Unsent text on several devices, with real daemons and a real browser:
//   node scripts/test-drafts.mjs <daemon> [web root] [one|two|agents|busy|tags|far|pair ...]
// The web root needs the built surface.wasm. BROWSER_BIN names a Chromium. The parts run side by side.
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openRig, sleep, until } from './drafts-rig.mjs'
import { openPage } from './page.mjs'

const daemon = resolve(process.argv[2] ?? 'flesh-daemon')
const web = resolve(process.argv[3] ?? fileURLToPath(new URL('../apps/web', import.meta.url)))
const only = process.argv.slice(4)
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const MAIN = 'main/alpha', OTHER = '^Other draft'
let bad = 0, checked = 0
const say = (ok, text) => { checked++; if (!ok) { bad++; console.log('✖', text) } }
const saved = (m, thread = MAIN) => m.api(`/api/drafts?thread=${encodeURIComponent(thread)}`)

/** How often a page with the machine's present state has this text on it, and whether something waits in its queue. */
async function drawn(m, ...texts) {
  const page = await openPage(readFileSync(join(web, 'surface.wasm')), 1300, 1600)
  page.send('flesh_apply_snapshot', JSON.stringify(await m.api('/api/workspace')))
  page.send('flesh_radial_commit', 'glob_raw'); page.draw()
  const { runs } = page.draw()
  page.close()
  return JSON.stringify([...texts.map(t => runs.filter(r => r.text.includes(t)).length), runs.some(r => /^\d+ queued\b/.test(r.text))])
}

const parts = {
  /** Two devices on one machine. */
  async one({ machine, device, port }) {
    const m = await machine('desk', port), [a, b] = await Promise.all([device(m), device(m, { width: 400, height: 820 })])
    for (let i = 0; i < 12; i++) { await a.type('ab '); await sleep(150) }
        say(await b.shows('ab '.repeat(12).trim()), `typed on one device, the other shows "${await b.text()}"`)
    say(await a.js('window.early') === 0, 'saved while the user was typing')
    const n = await a.saves()
    await sleep(2500)
    say(await a.saves() === n && await b.saves() === 0, 'saved again although nothing changed')
    say(await b.js(`document.activeElement !== document.querySelector('.flesh-md-area')`), 'a text that came by itself opened the keyboard')
    say(await a.copies() === 0, 'a copy stays in the browser after the save')

    // A field that is being typed in
    await a.clear(); await b.shows(''); await a.blur()
    await b.type('mine'); await b.js(`document.querySelector('.flesh-md-area').setSelectionRange(2,2)`)
    await sleep(1600)
    await a.shows('mine'); await a.type(' and more'); await sleep(2200); await a.blur()
    say(await b.text() === 'mine' && await b.caret() === 2, `the field in use changed: "${await b.text()}", caret ${await b.caret()}`)
    await b.call('Input.insertText', { text: 'X' }); await b.key('z', 90, 2)
    say(await b.text() === 'mine', `undo gives "${await b.text()}"`)
    await b.call('Input.imeSetComposition', { text: '´', selectionStart: 1, selectionEnd: 1 })
    await a.type('!'); await a.blur(); await sleep(1800)
    say(/´/.test(await b.text()), 'the accent that was being typed is gone')
    await b.call('Input.insertText', { text: 'é' })
    say(await b.text() === 'miéne', `with the accent it is "${await b.text()}"`)
    await b.blur()
    say(await until(() => b.find(OTHER)) && await until(() => a.find(OTHER)), 'no button for the other text')
    say(await b.text() === 'miéne' && await a.shows('miéne'), `the newest is not shown: "${await a.text()}"`)
    await a.press(OTHER)
    say(await a.shows('mine and more!') && await b.shows('mine and more!'), `swapped: "${await a.text()}" and "${await b.text()}"`)
    await sleep(400)
    await b.press(OTHER)
    say(await b.shows('miéne') && await a.shows('miéne'), 'not swapped back')

    // Clearing by hand, then sending
    await a.clear(); await a.blur()
    say(await a.shows('mine and more!') && await b.shows('mine and more!') && await until(async () => !await b.find(OTHER)), `a text was discarded, the other one does not follow: "${await a.text()}", "${await b.text()}", ${JSON.stringify(await saved(m))}`)
    const old = await saved(m)
    await a.type(' Send it'); await a.send()
    say(await a.shows(''), `after sending: "${await a.text()}"`)
    say(await b.shows(''), `sent on one device, the other still shows "${await b.text()}"`)
    const line = await until(async () => (await saved(m)).rev > old.rev)
    say(line && (await until(() => m.turns().length, 15000)) === 1 && /mine and more! Send it/.test(m.turns()[0]), `the message did not arrive: ${JSON.stringify(m.turns()).slice(-200)}, ${JSON.stringify(await saved(m))}`)
    await sleep(1500)
    say(!(await saved(m)).shown.draft.text && await a.copies() === 0, 'the sent text came back')
    // A save that was overtaken by its message
    const local = (await m.api('/api/mesh/status')).local.machine_id, save = more => m.api('/api/drafts/save', { thread_id: MAIN, machine: local, line: 'slow', base: 0, age: 0, draft: { text: 'late' }, ...more })
    await m.api('/api/agent/prompt', { prompt: 'late', draft: { thread_id: MAIN, machine: local, line: 'slow', n: 1, base: 0 } })
    say((await save({ n: 1 })).late && !(await saved(m)).shown.draft.text, 'a late save brought a sent text back')
    say((await save({ n: 1, machine: 'elsewhere' })).status_code === 409, 'took a draft for another machine')
    say((await save({ n: 1, thread_id: 'nobody' })).status_code === 404, 'took a draft for a chat that does not exist')

    // Sending fails
    await a.block('/api/agent/prompt', 500); await a.type('keep me'); await a.send()
    say(await a.shows('keep me') && await b.shows('keep me'), `sending failed, the text is "${await a.text()}"`)
    await a.block('/api/agent/prompt', 0, 2500); await a.send(); await a.shows(''); await a.type('typed since')
    say(await a.shows('typed since') && await until(() => a.find(OTHER)), 'the text that was not sent is lost behind a newer one')
    await a.blur(); await a.block(''); await sleep(1500)
    const kept = async () => { const d = await saved(m); return [d.others[0]?.draft, d.shown.draft].some(x => x?.text.trim() === 'keep me') }
    say(await until(kept, 8000), 'the text that was not sent is not kept')
  },

  /** Reloads, no connection, restarts, other chats. */
  async two({ machine, device, port }) {
    const m = await machine('desk', port), [a, b] = await Promise.all([device(m), device(m)])
    await a.type('half a sen'); await a.open()
    say(await a.shows('half a sen'), `reloaded while typing: "${await a.text()}"`)
    say(await until(async () => await a.copies() === 0, 3500), 'after a reload the machine has to wait for the text')
    await a.type('tence'); await a.blur(); await b.shows('half a sentence')
    // The machine cannot be reached
    await a.block('/api/drafts'); await a.type(' offline'); await sleep(1500)
    say(await a.copies() === 1, 'no copy while the machine is away')
    await a.open()
    say(await a.shows('half a sentence offline'), `reloaded without a connection: "${await a.text()}"`)
    await b.clear(); await b.type('from b'); await b.blur(); await sleep(1500)
    await a.blur(); await a.block(''); await a.js(`dispatchEvent(new Event('online'))`)
    say(await until(async () => (await saved(m)).others.length === 1), 'two texts met after the connection was back, and one is gone')
    say(await a.shows('from b') && await b.shows('from b') && await a.find(OTHER), `the newest is not shown: "${await a.text()}"`)
    say(await until(async () => await a.copies() === 0), 'the copy stays in the browser')
    // An older FLESH without drafts
    await b.block('/api/drafts', 404); await b.type(' only here'); await sleep(1500); await b.open()
    say(await b.shows('from b only here'), `with an older FLESH the text is "${await b.text()}"`)
    await b.block(''); await b.open(); await b.shows('from b only here')
    say(await a.shows('from b only here'), 'not delivered after the update')

    // The machine starts again
    await m.stop(); await m.start()
    const c = await device(m)
    say(await c.shows('from b only here') && await until(() => c.find(OTHER)), `after a restart: "${await c.text()}"`)
    await c.clear(); await c.blur()
    say(await c.shows('half a sentence offline'), `cleared by hand, the other one does not follow: "${await c.text()}"`)
    await c.clear(); await c.blur()
    say(await until(async () => !(await saved(m)).shown.draft.text), 'cleared by hand, still there')

    // Extra threads
    const made = await m.api('/api/threads/create', { project_id: 'alpha', title: 'Second chat' }), id = made.thread?.id ?? made.id
    say(await a.shows(''), `cleared on one device, the other shows "${await a.text()}"`)
    await a.type('for the main chat'); await sleep(1500)
    await a.open(); await a.press('Second chat')
    say(await a.shows(''), `a new chat starts with "${await a.text()}"`)
    await a.type('for the second'); await a.press('^Main\\b')
    say(await a.shows('for the main chat'), `back in the main chat: "${await a.text()}"`)
    say(await until(async () => (await saved(m, id)).shown.draft.text === 'for the second'), 'leaving the chat did not save')
    say(await until(() => a.find('Second chat.*unsent text')), 'no mark at the chat with a draft')
    say(await until(() => b.find('Second chat.*unsent text')), 'no mark on the other device')
    await b.press('Second chat')
    say(await b.shows('for the second'), `the second chat on the other device: "${await b.text()}"`)
    await b.type(' chat'); await b.send()
    say(await until(async () => !await a.find('Second chat.*unsent text')), 'the mark stays after sending')

    // Long
    const long = 'A long line of text. '.repeat(16000)
    await b.press('^Main\\b'); await b.clear()
    await b.js(`(()=>{const a=document.querySelector('.flesh-md-area');a.focus();a.setRangeText(${JSON.stringify(long)});a.dispatchEvent(new Event('input',{bubbles:true}))})()`)
    say(await until(async () => (await saved(m)).shown.draft.text.length === long.length, 15000), `a long text: ${(await saved(m)).shown.draft.text.length} of ${long.length} characters`)
    await b.blur()
    say(await until(async () => (await a.text()).length === long.length, 15000), `a long text on the other device: ${(await a.text()).length}`)
  },

  /** Quotes, images, changing a queued message, and what agents can see. */
  async agents({ machine, device, port }) {
    const m = await machine('desk', port), [a, b] = await Promise.all([device(m), device(m)])
    const file = join(m.home, 'dot.png')
    writeFileSync(file, PNG)
    await a.type('Is this right: '); await a.quote('An atomic is enough'); await sleep(200); await a.attach(file)
    say(await a.shows(/QTE #1.*IMG/), `with a quote and an image: "${await a.text()}"`)
    await a.quote('zebrafish quote', 'user')
    const text = (await a.text()).trim()
    await a.blur()
    say(await b.shows(text), `on the other device: "${await b.text()}"`)
    const d = (await saved(m)).shown.draft
    say(d.citations.length === 2 && d.attachments.length === 1, `kept ${d.citations.length} quotes and ${d.attachments.length} attachments`)
    say((await m.api(`/api/attachments/${d.attachments[0]?.id}/raw`)).status_code === 200, 'the image cannot be read')
    say(await until(() => b.find('Remove citation')), 'no quote behind the tag on the other device')
    await b.send()
    say(await until(() => m.turns().length === 1) && /An atomic is enough/.test(m.turns()[0]) && /zebrafish/.test(m.turns()[0]) && /dot/.test(m.turns()[0]), `sent from the other device: ${m.turns()[0]?.slice(-400)}`)
    say(await a.shows(''), 'the first device still shows it')

    // Changing a queued message
    await a.type('stay busy'); await a.send(); await until(() => m.turns().length === 2)
    await a.type('queued words'); await a.queue(); await a.shows('')
    await a.type('my draft'); await b.shows('my draft')
    await a.press('^(Edit|Change).*message')
    say(await a.shows('queued words'), `the message to change: "${await a.text()}"`)
    await a.type(' changed'); await sleep(1800)
    say(await b.text() === 'my draft' && (await saved(m)).shown.draft.text === 'my draft', `the draft is "${(await saved(m)).shown.draft.text}" while a queued message is changed`)
    await a.send()
    say(await a.shows('my draft'), `afterwards: "${await a.text()}"`)
    writeFileSync(join(m.home, 'go'), '')
    say(await until(() => /queued words changed/.test(m.turns()[2] ?? '')), 'the change did not arrive')

    // Nothing of a draft in what agents and logs get
    await a.clear(); await a.type('zyzzyva secret'); await b.shows('zyzzyva secret')
    const seen = []
    for (const p of ['/api/workspace', '/api/threads', '/api/bootstrap', '/api/events/replay?since_seq=0', `/api/threads/messages?thread_id=${MAIN}`]) if (JSON.stringify(await m.api(p)).includes('zyzzyva')) seen.push(p)
    if (readFileSync(join(m.home, 'log'), 'utf8').includes('zyzzyva')) seen.push('log')
    say(!seen.length, `the draft is in ${seen}`)
    say((await fetch(`${m.url}/api/drafts?thread=${MAIN}`)).status === 401, 'drafts can be read without the token')
  },

  /** Where drafts meet messages on their way: Enter while the agent works, a stopped message sent again, and changing a
   *  queued message next to a draft. */
  async busy({ machine, device, port }) {
    const m = await machine('desk', port), [a, b] = await Promise.all([device(m), device(m)])
    const none = async () => { const d = await saved(m); return !d.shown.draft.text && !d.others.length }
    const queue = async () => (await m.api('/api/workspace')).queue.map(q => q.prompt)
    await a.type('stay busy one'); await a.send(); await until(() => m.turns().length === 1)
    await a.type('other way '); await a.quote('zebrafish quote'); await b.shows(/other way/)
    await a.send()
    say(await a.shows('') && await b.shows('') && await until(none), `Enter while the agent works leaves a draft: ${JSON.stringify(await saved(m))}`)
    say(await until(() => m.turns().length === 2) && /zebrafish/.test(m.turns()[1]) && /other way/.test(m.turns()[1]), 'the steering message did not arrive with its quote')
    await until(async () => await drawn(m, 'other way') === '[1,false]', 4000)
    say(await drawn(m, 'other way') === '[1,false]', `after Enter the chat has the message ${await drawn(m, 'other way')}`)

    // Stopped while a message waits, then that message is sent again
    await a.type('stay busy two'); await a.send(); await until(() => m.turns().length === 3)
    await a.type('waiting words '); await a.quote('axolotl quote'); await a.queue(); await a.shows('')
    await until(async () => (await queue()).length === 1)
    await m.api('/api/agent/cancel', {})
    await until(async () => (await m.api('/api/workspace')).queue_paused)
    say(await drawn(m, 'waiting words') === '[1,true]', `stopped, the queue has the message ${await drawn(m, 'waiting words')}`)
    await a.type('a new thought'); await b.shows('a new thought')
    await a.press('^Steer now')
    say(await until(() => m.turns().length === 4) && /waiting words/.test(m.turns()[3]) && /axolotl/.test(m.turns()[3]), 'the stopped message was not sent again with its quote')
    await until(async () => await drawn(m, 'waiting words') === '[1,false]', 4000)
    say(await drawn(m, 'waiting words') === '[1,false]', `sent again, the chat has the message ${await drawn(m, 'waiting words')}`)
    await sleep(1500)
    const d = await saved(m)
    say(d.shown.draft.text === 'a new thought' && !d.others.length && await a.text() === 'a new thought' && await b.text() === 'a new thought', `sent again, the drafts are ${JSON.stringify(d)}`)

    // A queued message is changed while a draft exists, and then steers
    await a.clear(); await a.type('stay busy three'); await a.send(); await until(() => m.turns().length === 5)
    await a.type('first version'); await a.queue(); await a.shows('')
    await a.type('my own draft'); await b.shows('my own draft')
    await a.press('^(Edit|Change).*message'); await a.shows('first version')
    await a.clear(); await a.type('second version'); await a.send()
    say(await a.shows('my own draft') && await until(async () => String(await queue()) === 'second version'), `changed, the queue is ${await queue()} and the text "${await a.text()}"`)
    say(await drawn(m, 'first version', 'second version') === '[0,1,true]', `changed, the page has both versions ${await drawn(m, 'first version', 'second version')}`)
    await a.press('^Steer now')
    say(await until(() => /second version/.test(m.turns()[5] ?? '')), 'the changed message did not steer')
    await until(async () => await drawn(m, 'first version', 'second version') === '[0,1,false]', 4000)
    say(await drawn(m, 'first version', 'second version') === '[0,1,false]', `after "Steer now" the chat has both versions ${await drawn(m, 'first version', 'second version')}`)
    say(await a.text() === 'my own draft' && (await saved(m)).shown.draft.text === 'my own draft', 'the draft did not survive the change')
  },

  /** Attachments: tags as one piece, chips that follow them, and the way to a subagent. */
  async tags({ machine, device, port }) {
    const m = await machine('desk', port), [a, b] = await Promise.all([device(m), device(m, { width: 400, height: 820 })])
    const dot = join(m.home, 'dot.png'), note = join(m.home, 'note.txt')
    writeFileSync(dot, PNG); writeFileSync(note, 'the word is heliotrope')
    const chips = d => d.js(`[...document.querySelectorAll('#access button, #access-overlay button')].filter(b=>/Remove (attachment|citation)/.test([b.ariaLabel,b.getAttribute('aria-description'),b.textContent].join(' '))).length`)
    const has = (d, n) => until(async () => await chips(d) === n, 4000)
    const caret = n => a.js(`document.querySelector('.flesh-md-area').setSelectionRange(${n},${n})`)
    await a.type('see '); await a.attach(dot); await a.shows(/IMG/); await a.attach(note); await a.shows(/FILE/); await a.quote('An atomic is enough'); await a.shows(/QTE/)
    const full = await a.text()
    say(await has(a, 3), `three chips expected, ${await chips(a)} there`)
    // Every kind of tag, from both sides
    for (const kind of ['IMG', 'FILE', 'QTE']) for (const [key, code, back] of [['Backspace', 8, true], ['Delete', 46, false]]) {
      const tag = new RegExp(`\\[${kind} #\\d+\\]`).exec(full), start = tag.index, end = start + tag[0].length
      await a.focus(); await caret(back ? end : start); await a.key(key, code)
      const want = full.slice(0, start) + full.slice(end)
      say(await until(async () => await a.text() === want, 2000), `${key} at ${kind}: "${await a.text()}"`)
      say(await has(a, 2), `${key} at ${kind} leaves ${await chips(a)} chips`)
      await a.key('z', 90, 2)
      say(await until(async () => await a.text() === full, 2000) && await has(a, 3), `${key} at ${kind}, undone: "${await a.text()}", ${await chips(a)} chips`)
      await a.key('Z', 90, 10)
      say(await until(async () => await a.text() === want, 2000) && await has(a, 2), `${key} at ${kind}, done again: "${await a.text()}", ${await chips(a)} chips`)
      await a.key('z', 90, 2); await until(async () => await a.text() === full, 2000)
    }
    // Inside a tag nothing is special
    const inside = full.indexOf('[IMG') + 3
    await caret(inside); await a.key('Backspace', 8)
    say(await a.text() === full.slice(0, inside - 1) + full.slice(inside), `Backspace inside a tag: "${await a.text()}"`)
    await a.key('z', 90, 2); await until(async () => await a.text() === full, 2000)
    // The chip, and undo
    await a.press('Remove attachment')
    say(await until(async () => !/IMG/.test(await a.text())) && await has(a, 2), `the chip removed: "${await a.text()}"`)
    await a.focus(); await a.key('z', 90, 2)
    say(await until(async () => await a.text() === full, 2000) && await has(a, 3), `the chip back: "${await a.text()}", ${await chips(a)} chips`)
    // On the other device, where one is removed
    await a.blur()
    say(await b.shows(full.trim()) && await has(b, 3), `on the other device: "${await b.text()}", ${await chips(b)} chips`)
    await b.press('Remove attachment')
    say(await until(async () => !/IMG/.test(await a.text()), 8000) && await has(a, 2), `removed there, here it is "${await a.text()}" with ${await chips(a)} chips`)
    const d = (await saved(m)).shown.draft
    say(d.attachments.length === 1 && !/IMG/.test(d.text), `removed there, kept: ${JSON.stringify(d)}`)
    await a.clear(); await a.blur()

    // To a subagent: at rest, at work, and through its queue with a change in between
    const turn = re => m.turns().find(t => re.test(t) && !/Result from subagent/.test(t)), agent = async () => (await m.api('/api/workspace')).subagents[0]
    await m.api('/api/agents/spawn', { task: 'say hi', name: 'eye', harness: 'claude' })
    await until(async () => (await agent())?.status === 'archived')
    // Its row: the bar above the composer names it too while its result arrives
    if (!await a.find('^@eye')) await a.press('^Show archived')
    if (!await until(() => a.find('^@eye'), 1000)) await a.press('^Expand subagents')
    await a.press('^@eye'); await a.shows('')
    await a.type('at rest '); await a.attach(dot); await a.shows(/IMG/); await a.send()
    say(await until(() => turn(/at rest/)) && /att-\d+-dot\.png/.test(turn(/at rest/)), `to an agent at rest: ${m.turns().at(-1)?.slice(-300)}`)
    await a.shows(''); await a.type('stay busy'); await a.send(); await until(() => turn(/stay busy/))
    await a.type('in the queue '); await a.attach(dot); await a.shows(/IMG/); await a.queue(); await a.shows('')
    const queue = async () => (await agent()).message_queue
    if (process.env.SHOT) await a.shot(process.env.SHOT)
    say(await until(async () => (await queue())[0]?.attachments?.length === 1, 5000), `the queue holds ${JSON.stringify(await queue())}`)
    await a.press('^(Edit|Change).*message'); await a.shows(/in the queue/)
    say(await has(a, 1), 'the message to change came without its image')
    await a.attach(note); await a.shows(/FILE/); await a.send()
    say(await until(async () => (await queue())[0]?.attachments?.length === 2, 5000), `changed, the queue holds ${JSON.stringify(await queue())}`)
    // Refused: everything comes back, once
    await a.block('/api/agents/message', 409); await a.type('refused '); await a.attach(dot); await a.shows(/IMG/); await a.send()
    say(await a.shows(/^refused \[IMG #\d+\]\s*$/) && await has(a, 1), `refused, the text is "${await a.text()}" with ${await chips(a)} chips`)
    await a.block('/api/agents/message', 409, 1500); await a.send(); await a.shows(''); await a.type('typed since')
    say(await until(() => a.find(OTHER)) && await a.text() === 'typed since' && await chips(a) === 0, `refused after more was typed: "${await a.text()}" with ${await chips(a)} chips`)
    await a.press(OTHER)
    say(await a.shows(/^refused \[IMG/) && await has(a, 1), `the other draft: "${await a.text()}" with ${await chips(a)} chips`)
    await a.block(''); await a.send()
    say(await until(() => turn(/refused/)) && /dot\.png/.test(turn(/refused/)), `sent after all while it works: ${m.turns().at(-1)?.slice(-300)}`)
    writeFileSync(join(m.home, 'go'), '')
    say(await until(() => turn(/in the queue/)) && /dot\.png/.test(turn(/in the queue/)) && /heliotrope/.test(turn(/in the queue/)), `from the queue: ${m.turns().at(-1)?.slice(-400)}`)
    // An agent passes a file on, by the path it was given
    const path = /path="([^"]*dot\.png)"/.exec(turn(/at rest/))[1]
    const tool = (name, args) => m.api('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    await tool('flesh_spawn_agent', { task: 'passed with the task', name: 'ear', harness: 'claude', attachments: [path] })
    say(await until(() => turn(/passed with the task/)) && turn(/passed with the task/).includes(`path="${path}"`), 'a new agent did not get the file')
    await tool('flesh_message_agent', { target: '@ear', message: 'passed with a message', attachments: [path] })
    say(await until(() => turn(/passed with a message/)) && turn(/passed with a message/).includes(`path="${path}"`), 'a message between agents lost the file')
    const no = JSON.stringify(await tool('flesh_message_agent', { target: '@ear', message: 'not this', attachments: [join(m.home, 'note.txt')] }))
    say(/Not an attachment/.test(no) && !turn(/not this/), `a file from elsewhere: ${no.slice(0, 200)}`)
  },

  /** An agent on the user's other machine gets the files too. */
  async far({ machine, device, port }) {
    const [here, there] = await Promise.all([machine('desk', port), machine('server', port + 1)])
    await here.api('/api/mesh/join', { uri: (await there.api('/api/mesh/invite', {})).active_invite_uri ?? '' })
    const away = (await there.api('/api/mesh/status')).local.machine_id, home = (await here.api('/api/mesh/status')).local.machine_id
    await there.api('/api/mesh/link', { from_id: home, to_id: away, access: 'Full access' })
    await until(async () => (await here.api('/api/mesh/status')).links?.some(l => l.to_id === away && l.access === 'Full access'), 8000)
    await here.api('/api/mesh/check', { machine_id: away })
    const dot = join(here.home, 'dot.png'), note = join(here.home, 'note.txt')
    writeFileSync(dot, PNG); writeFileSync(note, 'the word is heliotrope')
    const made = await here.api('/api/mesh/delegate', { environment_id: away, project_id: 'alpha', remote_project_id: 'alpha', task: 'stay busy', name: 'far', harness: 'claude' })
    say(await until(() => there.turns().length === 1), `the agent did not start: ${JSON.stringify(made).slice(0, 300)}`)
    const a = await device(here)
    if (!await until(() => a.find('far'), 3000)) await a.press('^Expand subagents')
    await a.press('far'); await a.shows('')
    await a.type('from the desk '); await a.attach(dot); await a.shows(/IMG/); await a.attach(note); await a.shows(/FILE/); await a.quote('An atomic is enough'); await a.shows(/QTE/); await a.send()
    say(await a.shows(''), `sent, the text is "${await a.text()}"`)
    writeFileSync(join(there.home, 'go'), '')
    const turn = () => there.turns().find(t => /from the desk/.test(t)) ?? ''
    say(await until(turn, 20000), 'the message did not reach the other machine')
    say(/heliotrope/.test(turn()) && /An atomic is enough/.test(turn()), `without its file or quote: ${turn().slice(-500)}`)
    const path = /path="([^"]*dot\.png)"/.exec(turn())?.[1] ?? ''
    say(path.startsWith(there.home) && readFileSync(path).equals(PNG), `the image is at "${path}"`)
    say(!here.turns().some(t => /from the desk/.test(t)), 'this machine answered the message itself')
    const log = (await here.api('/api/workspace')).subagents.find(x => x.handle === 'far').logs.join('\n')
    say(/from the desk.*\+2 attached: dot\.png, note\.txt/.test(log), `the agent's chat here says: ${log.slice(-300)}`)
  },

  /** Two paired machines: a chat of one, open on both. */
  async pair({ machine, device, port }) {
    const [here, there] = await Promise.all([machine('desk', port), machine('server', port + 1)])
    const uri = (await there.api('/api/mesh/invite', {})).active_invite_uri ?? ''
    const joined = await here.api('/api/mesh/join', { uri })
    const away = (await there.api('/api/mesh/status')).local.machine_id, home = (await here.api('/api/mesh/status')).local.machine_id
    say(joined.status_code === 200, `pairing: ${JSON.stringify(joined).slice(0, 200)}`)
    const link = access => there.api('/api/mesh/link', { from_id: home, to_id: away, access })
    await link('Full access')
    await here.api('/api/mesh/select', { machine_id: away })
    const [a, b] = await Promise.all([device(here), device(there)])
    await a.type('from the desk')
    say(await b.shows('from the desk', 9000), `the other machine shows "${await b.text()}"`)
    say(!(await saved(here)).shown?.draft.text || (await here.api(`/api/drafts?thread=${MAIN}&machine=${home}`)).shown.draft.text === '', 'kept on the wrong machine')
    await a.blur(); await b.type(' and back')
    say(await a.shows('from the desk and back', 9000), `back here: "${await a.text()}"`)
    await b.blur(); await a.type(', sent'); await a.send()
    say(await b.shows('', 9000) && await until(() => /and back, sent/.test(there.turns()[0] ?? '')), 'sent from here, not cleared there')
    await link('Read-only')
    await a.type('may only read'); await a.blur(); await sleep(2500)
    say(!(await saved(there)).shown.draft.text && await a.text() === 'may only read', 'a machine that may only read wrote a draft')
    await a.open()
    say(await a.shows('may only read'), 'the text of a machine that may only read is gone after a reload')
    // The same chat name on the page's own machine is another chat
    await here.api('/api/mesh/select', { machine_id: home }); await a.open()
    say(await a.shows(''), `the chat of this machine shows "${await a.text()}"`)
    await link('Full access'); await here.api('/api/mesh/select', { machine_id: away }); await a.open()
    say(await a.shows('may only read') && await b.shows('may only read', 9000), 'not delivered once it was allowed')
  },
}

let port = 18900 + (process.pid % 40) * 100
const names = only.length ? only : Object.keys(parts)
await Promise.all(names.map(async name => {
  let rig
  try {
    rig = await openRig({ daemon, web, port: port += 4 })
    await parts[name](rig)
  } catch (e) { say(false, `${name} stopped: ${e.stack}`) } finally { await rig?.stop() }
}))
console.log(bad ? `${bad} of ${checked} checks failed` : `✔ ${checked} checks`)
process.exit(bad ? 1 : 0)
