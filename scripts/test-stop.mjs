#!/usr/bin/env node
// Stops real daemons with SIGTERM while made-up agents work. Each one must end within a few seconds and keep what was
// said, queued and typed:
//   node scripts/test-stop.mjs <daemon> [web root] [part...]
// STOP_LIMIT=20 changes the seconds, SLICE=1 uses the real memory slices of systemd, KEEP=1 keeps what hangs.
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { guard, onlyMadeUp } from './guard.mjs'

const [daemon, web = fileURLToPath(new URL('../apps/web', import.meta.url)), ...only] = process.argv.slice(2)
const LIMIT = Number(process.env.STOP_LIMIT ?? 5) * 1000
const sleep = ms => new Promise(r => setTimeout(r, ms))
const until = async (f, ms = 15000) => { for (const end = Date.now() + ms; ;) { const v = await f(); if (v || Date.now() > end) return v; await sleep(50) } }
const root = mkdtempSync(join(tmpdir(), 'flesh-stop-')), end = guard(root)
const freePort = () => new Promise(r => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)) }) })

// Stands in for Claude Code and for Codex. The file `script` says what it does in its turn.
const AGENT = `#!/usr/bin/env node
const fs = require('fs'), { spawn } = require('child_process'), home = process.env.HOME, claude = process.argv[1].endsWith('claude')
if (process.argv.includes('--version')) { console.log('2.1.0 (Claude Code)'); process.exit() }
const out = d => console.log(JSON.stringify(d)), S = { session_id: 's1' }
const act = require(home + '/act.cjs'), turns = home + '/turns'
const answer = (text, id = 'a') => out(claude ? { type: 'assistant', message: { id, role: 'assistant', content: [{ type: 'text', text }] }, ...S } : { type: 'item.completed', item: { id, type: 'agent_message', text } })
const finish = result => out(claude ? { type: 'result', subtype: 'success', is_error: false, result, ...S } : { type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } })
const run = async m => {
  fs.appendFileSync(turns, 'x')
  const n = fs.readFileSync(turns, 'utf8').length
  if (claude) { out({ ...m, isReplay: true, ...S }); out({ type: 'assistant', message: { id: 'm', role: 'assistant', content: [{ type: 'text', text: 'Working on it.' }] }, ...S }) }
  else { out({ type: 'thread.started', thread_id: 't1' }); out({ type: 'turn.started' }); out({ type: 'item.completed', item: { id: 'i0', type: 'agent_message', text: 'Working on it.' } }) }
  await act({ out, claude, spawn, fs, home, n, answer, finish })
}
if (claude) { out({ type: 'system', subtype: 'init', model: 'x', tools: [], ...S });   require('readline').createInterface({ input: process.stdin }).on('line', l => { try { const m = JSON.parse(l); if (m.type === 'user') run(m) } catch {} }) } else run()
`
const HOLD = `await new Promise(() => setInterval(() => {}, 1000))`
const started = `fs.writeFileSync(home + '/on', String(process.pid))`
const kid = (cmd, opts) => `const c = spawn('bash', ['-c', ${JSON.stringify(cmd)}], ${opts})`
// One finished turn, then one whose answer is written but not reported as done
const talk = `if (n === 1) { answer('First answer 4711'); finish('First answer 4711'); return } answer('Second answer 4712', 'b'); ${started}; ${HOLD}`
// What must be there after the next start
const saved = {
  async before({ api, home }) {
    await until(async () => JSON.stringify(await api('/api/workspace')).includes('4711'))
    await until(async () => !(await api('/api/workspace')).agent_running)
    await api('/api/agent/prompt', { prompt: 'the next question', agent: this.kind, mode: 'queue' })
    if (!await until(() => existsSync(join(home, 'on')))) throw Error('the second turn did not start')
    const id = (await api('/api/mesh/status')).local.machine_id
    await api('/api/drafts/save', { thread_id: 'main/alpha', machine: id, line: 't', n: 1, base: 0, age: 0, draft: { text: 'typed but not sent' } })
    await api('/api/agent/prompt', { prompt: 'waiting in line', agent: this.kind, mode: 'queue' })
    if (!await until(async () => (await api('/api/workspace')).queue.length === 1)) throw Error('the message is not in the queue')
    const { messages } = await api('/api/threads/messages?thread_id=main%2Falpha')
    this.ids = messages.filter(m => m.role === 'user' || m.text.includes('First answer 4711')).map(m => m.id)
    if (this.ids.length !== 3) throw Error('missing message ids before shutdown')
  },
  async after({ api, home }) {
    const count = () => readFileSync(join(home, 'turns'), 'utf8').length
    // Resumption has its own budget after the old daemon has exited.
    // Dequeue alone is not evidence that the CLI has run.
    await until(async () => count() >= 3 && (await api('/api/workspace')).queue.length === 0)
    await sleep(500)
    const w = await api('/api/workspace'), { messages } = await api('/api/threads/messages?thread_id=main%2Falpha')
    const all = JSON.stringify(messages), bad = []
    const ids = new Set(messages.map(m => m.id))
    if (ids.size !== messages.length || !this.ids.every(id => ids.has(id))) bad.push('changed or duplicate message ids')
    const second = messages.find(m => m.text.includes('the next question'))
    if (!second?.id.endsWith('/user') || !messages.some(m => m.id === second.id.replace(/\/user$/, '/assistant') && m.text.includes('Second answer 4712'))) bad.push('partial answer has no matching turn')
    for (const t of ['First answer 4711', 'Second answer 4712', 'the next question']) if (!all.includes(t)) bad.push(`"${t}" is lost`)
    const waits = w.queue.filter(q => q.prompt.includes('waiting in line')).length, begun = readFileSync(join(home, 'turns'), 'utf8').length
    if (waits !== 0 || begun !== 3 || messages.filter(m => m.text.includes('waiting in line')).length !== 1) bad.push(`the queued message is there ${waits} times, after ${begun} turns`)
    const d = (await api('/api/drafts?thread=main%2Falpha')).shown?.draft.text
    if (d !== 'typed but not sent') bad.push(`the draft is "${d}"`)
    return bad
  },
}
// name: [agent, what it does, extra]
const parts = {
  'claude saved': ['claude', talk, { ...saved, kind: 'claude' }],
  'codex saved': ['codex', talk, { ...saved, kind: 'codex' }],
  'saved before blocked checkpoint': ['codex', talk, { ...saved, kind: 'codex',
    git: '#!/bin/sh\n[ -e "$HOME/hang" ] || exit 1\ntouch "$HOME/checkpoint"\nexec sleep 90\n',
    async before(ctx) {
      await saved.before.call(this, ctx)
      writeFileSync(join(ctx.home, 'hang'), '')
    },
  }],
  'codex closes output': ['codex', `${started}; fs.closeSync(1); fs.closeSync(2); ${HOLD}`, {
    async inspect(home) {
      const pid = readFileSync(join(home, 'on'), 'utf8')
      try {
        const status = readFileSync(`/proc/${pid}/stat`, 'utf8')
        if (!status.includes(') Z ')) return ['agent survived closing stdout']
      } catch (e) { if (e.code !== 'ENOENT') throw e }
      return []
    },
  }],
  idle: [],
  // Even with Git blocked, a direct start must release the port within the old CLI's five seconds.
  'git hangs': ['codex', `${started}; ${HOLD}`, { git: '#!/bin/sh\n[ -e "$HOME/hang" ] || exit 1\ntrap "" TERM INT\ntouch "$HOME/git"\nwhile :; do sleep 1; done\n', async before({ api, home }) {
    if (!await until(() => existsSync(join(home, 'on')))) throw Error('the agent did not start')
    writeFileSync(join(home, 'hang'), '')
    api('/api/git/status?project_id=alpha').catch(() => {})
    if (!await until(() => existsSync(join(home, 'git')))) throw Error('git was not asked')
  }, async after({ home }) { return existsSync(`/proc/${readFileSync(join(home, 'on'), 'utf8')}`) ? ['the agent still runs'] : [] } }],
  claude: ['claude', `${started}; ${HOLD}`],
  codex: ['codex', `${started}; ${HOLD}`],
  'claude deaf': ['claude', `process.on('SIGTERM', () => {}); process.on('SIGINT', () => {}); ${started}; ${HOLD}`],
  'claude kid holds pipe': ['claude', `${kid('exec sleep 300', `{ detached: true, stdio: ['ignore', 'inherit', 'inherit'] }`)}; ${started}; ${HOLD}`],
  'codex kid holds pipe': ['codex', `${kid('exec sleep 300', `{ detached: true, stdio: ['ignore', 'inherit', 'inherit'] }`)}; ${started}; ${HOLD}`],
  'claude heavy': ['claude', `${kid('flesh heavy --gb 1 -- bash -c "touch $HOME/on; sleep 300"', `{ detached: true, stdio: 'ignore' }`)}; ${HOLD}`],
  'codex heavy': ['codex', `${kid('flesh heavy --gb 1 -- bash -c "touch $HOME/on; sleep 300"', `{ detached: true, stdio: 'ignore' }`)}; ${HOLD}`],
  'claude chatty': ['claude', `${started}; let i = 0; setInterval(() => out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'word ' + i++ + ' ' } }, session_id: 's1' }), 2); ${HOLD}`],
  'codex chatty': ['codex', `${started}; let i = 0; setInterval(() => { for (let k = 0; k < 40; k++) out({ type: 'item.started', item: { id: 'c' + i, type: 'command_execution', command: 'x'.repeat(2000), aggregated_output: '' } }), i++ }, 1); ${HOLD}`],
}

// Hold a real HTTP worker in Git, independently of any checkpoint.
const blockedStatus = '#!/bin/sh\n[ -e "$HOME/block-status" ] && [ ! -e "$HOME/status" ] || exit 1\ntouch "$HOME/status"\nexec sleep 90\n'
async function hangStatus(api, home) {
  writeFileSync(join(home, 'block-status'), '')
  api('/api/git/status?project_id=alpha').catch(() => {})
  if (!await until(() => existsSync(join(home, 'status')))) throw Error('status did not reach Git')
}
const turns = home => existsSync(join(home, 'turns')) ? readFileSync(join(home, 'turns'), 'utf8').length : 0
async function helper(api, name) {
  const w = await api('/api/agents/spawn', { name, project: 'alpha', task: 'wait here', harness: 'codex' })
  const id = w.subagents?.find(a => a.handle === name)?.id
  if (!id) throw Error('helper did not start')
  return id
}
for (const managed of [false, true]) for (const count of [2, 8]) {
  parts[`status ${count} ${managed ? 'systemd' : 'direct'}`] = ['codex', `
    out({ type: 'item.updated', item: { id: 'draft', type: 'agent_message', text: 'Partial reply from ' + process.pid } })
    ${HOLD}`, {
    managed, git: blockedStatus, wait: 150,
    async before({ api, home }) {
      for (let i = 1; i < Math.min(4, count); i++) {
        const made = await api('/api/threads/create', { project_id: 'alpha', title: 'Chat ' + i })
        const thread_id = made.thread?.id ?? made.id
        if (!thread_id) throw Error('missing thread')
        await api('/api/agent/prompt', { thread_id, prompt: 'wait here', agent: 'codex', mode: 'queue' })
      }
      for (let i = 4; i < count; i++) await helper(api, 'tree' + i)
      if (!await until(() => turns(home) === count)) throw Error(`only ${turns(home)} turns started`)
      await hangStatus(api, home)
    },
    inspect(home) {
      // Read before recovery can change a running row to interrupted.
      const rows = spawnSync('python3', ['-c', `import sqlite3,sys,json
db = sqlite3.connect("file:" + sys.argv[1] + "?mode=ro", uri=True)
print(json.dumps(db.execute("SELECT status,final_text FROM runs").fetchall()))`, join(home, '.config/flesh/db/flesh.db')], { encoding: 'utf8' })
      if (rows.status) throw Error('could not read fixture runs')
      const replies = new Set(JSON.parse(rows.stdout).filter(([status]) => status === 'canceled').map(([, text]) => text.match(/Partial reply from \d+/)?.[0]).filter(Boolean))
      return replies.size === count ? [] : [`saved ${replies.size}/${count} partial replies`]
    },
  }]
}

parts['queued during status'] = ['codex', `
  if (n === 1) {
    // Let the runner reach waitpid. This child will exit on its own schedule.
    answer('Finished'); finish('Finished')
    fs.closeSync(1); fs.closeSync(2)
    fs.writeFileSync(home + '/waiting', '')
    while (!fs.existsSync(home + '/terminate')) await new Promise(r => setTimeout(r, 10))
    await new Promise(r => setTimeout(r, 1200))
    fs.writeFileSync(home + '/finished', '')
  } else { ${HOLD} }`, {
  git: blockedStatus, helperOnly: true, wait: 150,
  async before({ api, home }) {
    this.id = await helper(api, 'spruce')
    if (!await until(() => existsSync(join(home, 'waiting')))) throw Error('first turn missing')
    await api('/api/agents/message', { target: this.id, mode: 'queue', message: 'follow up once' })
    await hangStatus(api, home)
  },
  inspect(home) {
    if (!existsSync(join(home, 'finished'))) return ['first turn did not exit on schedule']
    return turns(home) === 1 ? [] : ['follow-up started during stop']
  },
  async after({ api, home }) {
    await until(() => turns(home) >= 2)
    await sleep(500)
    const { messages } = await api('/api/threads/messages?thread_id=' + this.id)
    return turns(home) === 2 && messages.filter(m => m.role === 'user' && m.text.includes('follow up once')).length === 1 ? [] : ['follow-up did not resume exactly once']
  },
}]

async function part(name, [kind, does, more = {}]) {
  const home = join(root, name.replaceAll(' ', '-')), port = await freePort(), url = `http://127.0.0.1:${port}`
  for (const d of ['alpha', 'bin']) mkdirSync(join(home, d), { recursive: true })
  if (port === 8787 || port <= 1024) throw Error('unsafe fixture port')
  onlyMadeUp(home)
  writeFileSync(join(home, 'alpha/README.md'), 'x')
  const put = (n, s) => { writeFileSync(join(home, 'bin', n), s); chmodSync(join(home, 'bin', n), 0o755) }
  for (const n of ['tailscale', 'gh', 'opencode', 'agy']) put(n, '#!/bin/sh\nexit 1\n')
  for (const n of ['claude', 'codex']) put(n, AGENT)
  if (more.git) put('git', more.git)
  if (!process.env.SLICE) {
    put('systemd-run', more.git ? '#!/bin/sh\nwhile [ "$#" -gt 0 ] && [ "$1" != -- ]; do shift; done\nshift; exec "$@"\n' : '#!/bin/sh\nexit 1\n')
    put('systemctl', '#!/bin/sh\nif [ -f "$HOME/hang" ]; then sleep 3; fi\n')
  }
  writeFileSync(join(home, 'act.cjs'), `module.exports = async ({ out, claude, spawn, fs, home, n, answer, finish }) => { ${does ?? HOLD} }`)
  const log = openSync(join(home, 'log'), 'a')
  const env = { HOME: home, PATH: `${join(home, 'bin')}:${process.env.PATH}`, FLESH_TEST_DIR: root, XDG_RUNTIME_DIR: process.env.SLICE ? process.env.XDG_RUNTIME_DIR : home }
  const start = async () => {
    const command = more.managed ? ['sh', '-c', 'export SYSTEMD_EXEC_PID=$$; exec "$@"', 'managed', resolve(daemon)] : [resolve(daemon)]
    const proc = spawn(command[0], [...command.slice(1), '--port', String(port), '--web-root', resolve(web), '--endpoint', url, join(home, 'alpha')], { cwd: home, detached: true, stdio: ['ignore', log, log], env })
    if (!await until(() => fetch(`${url}/api/health`).then(r => r.ok, () => false), 20000)) throw Error(`${name}: did not start\n${readFileSync(join(home, 'log'), 'utf8')}`)
    return proc
  }
  let proc = await start()
  const auth = readFileSync(join(home, '.config/flesh/mesh/owner.header'), 'utf8').trim().split(': ')[1]
  const api = (path, body) => fetch(url + path, { method: body ? 'POST' : 'GET', headers: { Authorization: auth, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }).then(async r => { const t = await r.text(); try { return JSON.parse(t) } catch { return t } })
  // The window: an open event stream that is read
  let bytes = 0
  const stream = http.get(`${url}/api/events`, { headers: { Authorization: auth } }, r => { r.on('data', d => { bytes += d.length }); r.on('error', () => {}) })
  stream.on('error', () => {})
  if (kind) {
    const sent = more.helperOnly ? null : await api('/api/agent/prompt', { prompt: 'work on this', agent: kind, mode: 'queue' })
    if (more.before) await more.before({ api, home })
    else if (!await until(() => existsSync(join(home, 'on')), 25000)) throw Error(`${name}: the agent did not start: ${JSON.stringify(sent).slice(0, 300)}\n${readFileSync(join(home, 'log'), 'utf8')}`)
    await sleep(more.wait ?? 1200)
  }
  const gone = new Promise(r => proc.once('exit', (code, signal) => r(signal ?? code)))
  const from = Date.now()
  proc.kill('SIGTERM')
  if (more.helperOnly) writeFileSync(join(home, 'terminate'), '')
  // A managed stop has more time to exit, but must save without waiting
  // out an HTTP drain. Check the database while the request is still stuck.
  const early = more.managed && more.inspect ? Promise.race([gone, sleep(2500)]).then(() => more.inspect(home)) : []
  const how = await Promise.race([gone, sleep(more.managed ? 14000 : LIMIT).then(() => 'hangs')])
  const ms = Date.now() - from
  if (how === 'hangs' && process.env.KEEP) { console.log(`${name}: pid ${proc.pid} hangs, home ${home}`); await sleep(1e9) }
  if (how === 'hangs') { proc.kill('SIGKILL'); await gone }
  stream.destroy()
  const lost = more.managed ? await early : more.inspect ? await more.inspect(home) : []
  if (name === 'saved before blocked checkpoint' && !existsSync(join(home, 'checkpoint'))) lost.push('Git never blocked')
  if (more.after) {
    writeFileSync(join(home, 'act.cjs'), `module.exports = async () => { ${HOLD} }`)
    // Both fake Git and the fake slice manager consult this flag. Only
    // the shutdown being measured should encounter the injected delays.
    if (existsSync(join(home, 'hang'))) unlinkSync(join(home, 'hang'))
    if (existsSync(join(home, 'block-status'))) unlinkSync(join(home, 'block-status'))
    proc = await start()
    lost.push(...await more.after({ api, home }))
    const exited = new Promise(r => proc.once('exit', r))
    proc.kill('SIGKILL')
    await exited
  }
  if (process.env.SLICE) spawnSync('systemctl', ['--user', 'stop', `flesh-agents-${port}.slice`])
  return { name, ms, how, bytes, lost, log: readFileSync(join(home, 'log'), 'utf8').split('\n').filter(l => l && !/ listening on /.test(l)).join(' | ').slice(0, 300) }
}
const names = Object.keys(parts).filter(n => !only.length || only.includes(n))
const done = await Promise.all(names.map(n => part(n, parts[n]).catch(e => ({ name: n, error: e.message }))))
const good = d => !d.error && d.how === 0 && !d.lost.length
for (const d of done) console.log(d.error ? `✖ ${d.name}: ${d.error}` : `${good(d) ? '✓' : '✖'} ${d.name}: ${d.how === 'hangs' ? 'still runs after' : `ended (${d.how}) after`} ${d.ms} ms${d.lost.map(l => `, ${l}`).join('')} ${d.log && `[${d.log}]`}`)
await end()
process.exit(done.every(good) ? 0 : 1)
