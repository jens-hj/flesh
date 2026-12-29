#!/usr/bin/env node
// node scripts/test-build-queue.mjs <daemon> [web root] [--scopes | --review]
// Only the stand-in CLI sees its own run credential. All commands are tiny.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readdirSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { guard, onlyMadeUp } from './guard.mjs'

const home = mkdtempSync(join(tmpdir(), 'flesh-builds-')), end = guard(home)
const daemon = resolve(process.argv[2]), web = resolve(process.argv[3] || 'apps/web')
const port = 24000 + process.pid % 12000, url = 'http://127.0.0.1:' + port
const file = name => join(home, name)
const lock = file('legacy.lock')
const seen = name => existsSync(file(name))
const read = name => readFileSync(file(name), 'utf8')
function save(name, value) {
  writeFileSync(file(name + '.tmp'), value, { mode: 0o700 })
  renameSync(file(name + '.tmp'), file(name))
}
async function until(label, f, ms = 15000) {
  for (const deadline = Date.now() + ms; Date.now() < deadline; await sleep(60)) {
    const value = await f()
    if (value) return value
  }
  throw Error('Timed out waiting for ' + label)
}
const fake = String.raw`#!/usr/bin/env node
const fs = require('node:fs'), { spawn } = require('node:child_process')
const { HOME, FLESH_AGENT_ID: id } = process.env
if (process.argv.includes('--version')) { console.log('2.1.0 (Claude Code)'); process.exit() }
const out = m => console.log(JSON.stringify({ ...m, session_id: 's-' + id }))
out({ type: 'system', subtype: 'init', model: 'x', tools: [] })
require('readline').createInterface({ input: process.stdin }).on('line', line => {
  try { const m = JSON.parse(line); if (m.type === 'user') out({ ...m, isReplay: true }) } catch {}
})
const put = (name, value) => fs.writeFileSync(HOME + '/' + name, String(value))
put('ready-' + id, process.pid)
const next = HOME + '/do-' + id
setInterval(() => {
  if (!fs.existsSync(next)) return
  const { tag, args, bad } = JSON.parse(fs.readFileSync(next, 'utf8'))
  fs.unlinkSync(next)
  const env = { ...process.env }
  if (bad) env.FLESH_RUN_TOKEN = '0'.repeat(64)
  const p = spawn(args[0], args.slice(1), { env, stdio: ['ignore', 'pipe', 'pipe'] })
  put('pid-' + tag, p.pid)
  p.stdout.on('data', data => fs.appendFileSync(HOME + '/out-' + tag, data))
  p.stderr.on('data', data => fs.appendFileSync(HOME + '/err-' + tag, data))
  p.on('error', e => put('exit-' + tag, e.code))
  p.on('exit', (code, sig) => put('exit-' + tag, sig || code))
}, 40)
`

let proc, auth
async function api(path, body) {
  const r = await fetch(url + path, { method: body ? 'POST' : 'GET', headers: { Authorization: auth, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })
  assert.ok(r.ok, path + ' returned ' + r.status)
  return r.json()
}
const queue = async () => (await api('/api/workspace')).builds
const empty = () => until('empty queue', async () => !(await queue()).length)
async function start() {
  const env = { HOME: home, PATH: file('bin') + ':' + process.env.PATH, XDG_RUNTIME_DIR: home }
  proc = spawn(daemon, ['--port', String(port), '--endpoint', url, '--web-root', web, file('alpha'), file('beta')], { cwd: home, detached: true, env, stdio: 'ignore' })
  await until('private daemon', () => fetch(url + '/api/health').then(r => r.ok, () => false))
  // The outer test runner may itself hold the machine lock.
  for (const cmd of ['flesh', 'flock']) {
    const path = '.cache/flesh/agent-bin/' + cmd
    save(path,read(path).replaceAll('/tmp/flesh-heavy.lock',lock))
  }
  auth = read('.config/flesh/mesh/owner.header').trim().split(': ')[1]
}
async function stop() {
  const done = once(proc, 'exit')
  proc.kill('SIGKILL')
  await done
}
async function agent(name, project = 'alpha') {
  const w = await api('/api/agents/spawn', { name, project, task: 'local fixture', harness: 'claude' })
  const id = w.subagents.find(a => a.handle === name).id
  await until(name, () => seen('ready-' + id))
  return id
}
async function run(id, tag, args, bad = false) {
  save('do-' + id, JSON.stringify({ tag, args, bad }))
  return until(tag, () => seen('pid-' + tag) && Number(read('pid-' + tag)))
}
async function exited(tag, code = 0) {
  const actual = await until('exit ' + tag, () => seen('exit-' + tag) && read('exit-' + tag))
  assert.equal(actual, String(code), tag)
}
const heavy = (gb, ...args) => ['flesh', 'heavy', '--gb', String(gb), '--', ...args]
const hold = (id, tag, gb) => run(id, tag, heavy(gb, 'bash', '-c', 'touch "$HOME/on-$1"; while [ ! -e "$HOME/go-$1" ]; do sleep 0.1; done', 'hold', tag))
const running = tag => until('start ' + tag, () => seen('on-' + tag))
const release = tag => save('go-' + tag, 'go')
const waiting = tag => until('wait ' + tag, () => seen('err-' + tag) && read('err-' + tag).includes('Waiting'))

async function review(a, b, c) {
  // Review regressions. Use the private stand-in for the old machine lock.
  const failed = []
  function expect(n, ok) {
    console.log(ok ? 'ok' : 'FAIL', n)
    if (!ok) failed.push(n)
  }
  await hold(a, 'owner', 65536)
  await running('owner')
  await hold(b, 'silent', 65536)
  await waiting('silent')
  proc.kill('SIGSTOP')
  try { await sleep(5500); expect('1 silent daemon', !seen('on-silent')) }
  finally { proc.kill('SIGCONT') }
  release('silent')
  release('owner')
  await exited('silent')
  await empty()

  const reaper = await run(a, 'reaper', heavy(1, 'perl', '-e', 'if(!fork){exit 0} 1 while wait()!=-1'))
  await sleep(1500)
  expect('2 wait for children', seen('exit-reaper'))
  if (!seen('exit-reaper')) process.kill(reaper, 'SIGKILL')
  await empty()

  const frozen = await hold(a, 'frozen', 65536)
  await running('frozen')
  const pulse = await until('pulse', () => readdirSync(file('.cache/flesh/agent-bin')).find(s => s.startsWith('turn-' + port + '-' + frozen + '-')))
  const monitor = Number(pulse.split('-').at(-1))
  assert(monitor > 1)
  for (const id of [frozen,monitor]) process.kill(id,'SIGSTOP')
  try {
    await hold(b, 'parked', 65536)
    await waiting('parked')
    await sleep(9000)
    expect('3 frozen monitor', !seen('on-parked') && (await queue()).length === 2)
  } finally { for (const id of [monitor,frozen]) process.kill(id,'SIGCONT') }
  release('frozen')
  release('parked')
  await exited('parked')
  await empty()

  const legacy = tag => ['flock', lock, 'bash', '-c', 'touch "$HOME/on-$1"; while [ ! -e "$HOME/go-$1" ]; do sleep 0.1; done', 'legacy', tag]
  await run(a, 'old', legacy('old'))
  await running('old')
  await run(b, 'old2', legacy('old2'))
  await sleep(1500)
  expect('4 old form runs alone', !seen('on-old2'))
  release('old')
  release('old2')
  await exited('old2')
  await empty()

  const old = spawn('flock', [lock, 'sh', '-c', 'touch "$1"; while [ ! -e "$2" ]; do sleep .1; done', 'old',file('on-real'),file('go-real')])
  await running('real')
  await hold(c, 'overlap', 1)
  await sleep(1500)
  expect('5 old exclusive blocks queue', !seen('on-overlap'))
  const ended = once(old, 'exit')
  release('real')
  await ended
  await running('overlap')
  const contender = spawn('flock', ['-n',lock,'true'])
  expect('5 queue blocks old exclusive', (await once(contender,'exit'))[0] !== 0)
  release('overlap')
  await empty()
  await run(a,'fd',['bash','-c','exec 9>"$HOME/nine"; exec flesh heavy -- bash -c "echo yes >&9"'])
  await until('fd test',()=>seen('exit-fd'))
  expect('descriptor 9', read('nine').trim()==='yes')
  await empty()
  await run(a,'detached',heavy(1,'bash','-c','setsid sleep 12 &'))
  await exited('detached')
  await sleep(3500)
  expect('detached service', !(await queue()).length)
  await empty()
  await run(a, 'grow', heavy(1, 'bash', '-c', 'exec "$@"', '_',
    ...heavy(65536, 'bash', '-c', 'touch "$HOME/on-grow"; while [ ! -e "$HOME/go-grow" ]; do sleep .1; done')))
  await running('grow')
  expect('nested estimate', (await queue()).some(j => j.gb === 65536))
  release('grow')
  await empty()
  // The fake CLI outlives the daemon, exactly as a running provider can.
  await hold(a,'prior',65536)
  await running('prior')
  await hold(b,'resumed',65536)
  await waiting('resumed')
  await hold(c, 'next-up', 65536)
  await waiting('next-up')
  await stop()
  await sleep(2300)
  const stayed = !seen('on-resumed') && !seen('on-next-up')
  await start()
  await sleep(2200)
  const reclaimed = (await queue()).filter(j => !j.since).length === 2
  release('prior')
  await until('resumed or refused',()=>seen('on-resumed') || seen('exit-resumed'))
  expect('1 restart with waiters', stayed && reclaimed && seen('on-resumed') && !seen('on-next-up'))
  release('resumed')
  await until('second waiter', () => seen('on-next-up') || seen('exit-next-up'))
  expect('1 second waiter', seen('on-next-up'))
  release('next-up')
  await empty()
  await stop()
  await hold(a, 'alone', 1)
  await running('alone')
  await hold(c, 'also', 1)
  await sleep(1300)
  expect('1 offline serialization', !seen('on-also'))
  release('alone')
  await running('also')
  release('also')
  await exited('also')
  assert.deepEqual(failed, [])
}

try {
  for (const dir of ['bin', 'alpha', 'beta']) mkdirSync(file(dir))
  save('bin/claude', fake)
  save('bin/tailscale', '#!/bin/sh\nexit 1\n')
  save('bin/curl', `#!/bin/sh
case "$*" in *https://*) exit 1 ;; esac
PATH=\${PATH#*"$HOME/bin:"} exec curl "$@"
`)
  save('bin/nix', '#!/usr/bin/env bash\n[[ -n $FLESH_HEAVY_TURN ]] || exit 99\necho " passed=1 ok"\n')
  onlyMadeUp(home)
  await start()
  const settings = (await api('/api/workspace')).settings
  await api('/api/settings', { ...settings, permission_mode: 'full-access', runtime_mode: 'full-access', interaction_mode: 'default' })
  const a = await agent('hammer'), b = await agent('reader', 'beta'), c = await agent('tester')
  if (process.argv.includes('--review')) {
    await review(a, b, c)
  } else {
    await scenarios(a, b, c)
  }
} finally {
  if (proc?.exitCode === null && !proc.signalCode) proc.kill('SIGKILL')
  await end()
}

async function scenarios(a, b, c) {
  await run(a, 'bad', heavy(1, 'true'), true)
  await exited('bad', 77)
  await empty()
  await run(a, 'exit', heavy(1, 'bash', '-c', 'printf "%s" "$1"; exit 42', '_', '-n --dry-run'))
  await exited('exit', 42)
  assert.equal(read('out-exit'), '-n --dry-run')
  await empty()
  console.log('ok  wrong token, arguments, stdout and exit status')

  await hold(a, 'first', 65536)
  await running('first')
  await hold(b, 'second', 65536)
  await waiting('second')
  await until('machine lock', async () => (await api('/api/telemetry/local')).locks?.some(l => l.resource === 'Building'))
  assert.match(read('err-second'), /Waiting for @hammer to finish building/)
  await hold(a, 'third', 65536)
  await waiting('third')
  const rows = await queue()
  assert.deepEqual(rows.map(j => j.ahead), [0, 1, 2])
  assert.equal(rows[1].project, 'beta')
  assert.equal(rows[0].project, 'alpha')
  assert.ok(!seen('on-second') && !seen('on-third'))
  release('first')
  await running('second')
  assert.ok(!seen('on-third'))
  release('second')
  await running('third')
  release('third')
  await empty()
  console.log('ok  FIFO across projects, oversized jobs, parallel requests by one agent')

  await hold(a, 'left', 1)
  await hold(b, 'right', 1)
  await running('left')
  await running('right')
  assert.equal((await queue()).filter(j => j.since).length, 2)
  release('left')
  release('right')
  await empty()
  console.log('ok  two simultaneous small builds')

  save('script', '#!/usr/bin/env bash\nunset FLESH_HEAVY_TURN\nflesh heavy --gb 65536 -- true\nexit $?\n')
  const tests = resolve('scripts/test.sh')
  for (const [tag, args] of [
    ['nested', heavy(65536, ...heavy(65536, 'true'))],
    ['filtered', heavy(65536, file('script'))],
    ['test', [tests, 'pkg/ui']],
    ['test-wrapped', heavy(65536, tests, 'pkg/ui')],
    ['legacy', ['bash', '-c', '[[ $(command -v flock) == "${FLESH_HEAVY%/*}/flock" ]] || exit 98; exec flock "$HOME/legacy.lock" "$@"', '_', ...heavy(65536, 'flock', lock, tests, 'pkg/ui')]],
  ]) {
    await run(c, tag, args)
    await exited(tag)
    await empty()
    console.log('ok ', tag)
  }

  if (process.argv.includes('--scopes')) {
    const nix = process.env.PATH.split(':').map(dir => join(dir, 'nix')).find(path => existsSync(path))
    assert.ok(nix, '--scopes requires nix')
    const inner = 'unset FLESH_HEAVY_TURN; "$FLESH_HEAVY" heavy --gb 65536 -- true'
    await run(c, 'scope', heavy(65536, 'env', 'XDG_RUNTIME_DIR=' + process.env.XDG_RUNTIME_DIR,
      'systemd-run', '--user', '--scope', '--quiet', '--collect', 'bash', '-c', inner))
    await exited('scope')
    await empty()
    await run(c, 'nix', heavy(65536, 'bash', '-c', 'cd "$1" && exec "$2" run --offline --override-input nixpkgs nixpkgs .#fhs -- -c "$3"',
      '_', resolve('.'), nix, inner))
    await exited('nix')
    await empty()
    console.log('ok  systemd-run and nix run with the turn variable removed')
  }

  const pid = await run(a, 'kill', heavy(65536, 'bash', '-c', 'sleep 2 & touch "$HOME/on-kill"; wait'))
  await running('kill')
  process.kill(pid, 'SIGKILL')
  await exited('kill', 'SIGKILL')
  await hold(c, 'next', 65536)
  await waiting('next')
  await running('next')
  const next = Number(read('pid-next'))
  process.kill(next, 'SIGTERM')
  await exited('next', 'SIGTERM')
  await empty()
  console.log('ok  SIGKILL holds memory until last child exits, SIGTERM passes through')

  if (process.platform === 'linux' && process.argv.includes('--scopes')) {
    const child = "require('child_process').spawn('sleep', ['3'], {stdio:'ignore'}); require('fs').writeFileSync(process.env.HOME+'/on-closed','')"
    const parent = await run(a, 'closed', heavy(65536, 'node', '-e', child))
    await running('closed')
    process.kill(parent, 'SIGKILL')
    await exited('closed', 'SIGKILL')
    await hold(c, 'survivor', 65536)
    await waiting('survivor')
    await sleep(1200)
    assert.ok(!seen('on-survivor'))
    await running('survivor')
    release('survivor')
    await empty()
    console.log('ok  a child that closes extra file descriptors still holds its turn')
  }

  const interrupted = await run(a, 'interrupt', heavy(1, 'sleep', '60'))
  await until('interruptible build', async () => (await queue()).some(j => j.since))
  await sleep(100)
  process.kill(interrupted, 'SIGINT')
  await exited('interrupt', 'SIGINT')
  await empty()
  console.log('ok  Ctrl+C')

  await hold(a, 'block', 65536)
  await running('block')
  const lost = await hold(b, 'lost', 65536)
  await waiting('lost')
  process.kill(lost, 'SIGKILL')
  await exited('lost', 'SIGKILL')
  release('block')
  await empty()
  assert.ok(!seen('on-lost'))
  console.log('ok  SIGKILL while waiting')

  await hold(a, 'anchor', 1)
  await running('anchor')
  await hold(b, 'big', 65536)
  await waiting('big')
  for (const tag of ['pass1', 'pass2']) {
    await hold(c, tag, 1)
    await running(tag)
    release(tag)
    await exited(tag)
  }
  await hold(c, 'later', 1)
  await waiting('later')
  release('anchor')
  await running('big')
  assert.ok(!seen('on-later'))
  release('big')
  await running('later')
  release('later')
  await empty()
  console.log('ok  a big build cannot starve')

  await hold(a, 'cancel', 65536)
  await running('cancel')
  await hold(b, 'after', 65536)
  await waiting('after')
  save('control.cjs', `
    const call = async (action, args) => {
      const r = await fetch(process.env.FLESH_DAEMON_URL + '/mcp', {
        method: 'POST', headers: { Authorization: 'Bearer ' + process.env.FLESH_RUN_TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'flesh_control', arguments: { action, args } } }),
      })
      const data = await r.json()
      if (!data.result || data.result.isError) process.exit(1)
      return data.result.content[0].text
    }
    call('builds.list', {}).then(text => {
      if (!text.includes('@hammer')) process.exit(2)
      return call('agents.stop', { target: 'hammer' })
    })
  `)
  await run(c, 'control', ['node', file('control.cjs')])
  await exited('control')
  await running('after')
  console.log('ok  stopping the agent unblocks the next job')
  await stop()
  await hold(c, 'offline', 1)
  await until('local fallback',()=>seen('err-offline') && read('err-offline').includes('unavailable'))
  assert.ok(!seen('on-offline'))
  await start()
  await until('recover live child', async () => (await queue()).some(j => j.since))
  release('after')
  await running('offline')
  release('offline')
  await exited('offline')
  await empty()
  console.log('ok  daemon away, restart with live command, no stale slots')
}
