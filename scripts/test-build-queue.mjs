#!/usr/bin/env node
// node scripts/test-build-queue.mjs <daemon> [web root] [--fair | --review | --failures]
// Only the stand-in CLI sees its own run credential. All commands are tiny.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { rmdirSync, unlinkSync, utimesSync, readdirSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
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
  let m
  try { m = JSON.parse(line) } catch { return }
  if (m.type !== 'user') return
  out({ ...m, isReplay: true })
  if (id === 'workspace') {
    const text = JSON.stringify(m.message.content)
    const buttons = [...text.matchAll(/component '(oak|ash|elm)'/g)].map(hit => hit[1])
    fs.appendFileSync(HOME + '/turns', JSON.stringify(buttons) + '\n')
  }
})
const put = (name, value) => fs.writeFileSync(HOME + '/' + name, String(value))
put('ready-' + id, process.pid)
const next = HOME + '/do-' + id
setInterval(() => {
  if (id === 'workspace' && fs.existsSync(HOME + '/finish')) {
    fs.unlinkSync(HOME + '/finish')
    out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Handled.' }] } })
    out({ type: 'result', subtype: 'success', is_error: false, result: 'Handled.' })
  }
  if (!fs.existsSync(next)) return
  const { tag, args, bad } = JSON.parse(fs.readFileSync(next, 'utf8'))
  fs.unlinkSync(next)
  const env = { ...process.env }
  if (bad) env.FLESH_RUN_TOKEN = '0'.repeat(64)
  const p = spawn(args[0], args.slice(1), { env, detached: tag.startsWith('separate-'), stdio: ['ignore', 'pipe', 'pipe'] })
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
  // Under flesh heavy the caller already has an agent-bin on PATH. Two
  // flock shims would pass unrelated locks back and forth forever.
  const path = process.env.PATH.split(':').filter(p => !p.endsWith('/.cache/flesh/agent-bin'))
  const env = { HOME: home, PATH: [file('bin'), ...path].join(':'), XDG_RUNTIME_DIR: home }
  proc = spawn(daemon, ['--port', String(port), '--endpoint', url, '--web-root', web, file('alpha'), file('beta')], { cwd: home, detached: true, env, stdio: 'ignore' })
  await until('private daemon', () => fetch(url + '/api/health').then(r => r.ok, () => false))
  // The outer test runner may itself hold the machine lock.
  for (const cmd of ['flesh', 'flock']) {
    const path = '.cache/flesh/agent-bin/' + cmd
    let source = read(path).replaceAll('/tmp/flesh-heavy.lock', lock)
    if (process.argv.includes('--failures')) source = source.replace('>= 180', '>= 3')
    save(path, source)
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

async function failures(a, b, c) {
  const failed = []
  function expect(name, ok) {
    console.log(ok ? 'ok' : 'FAIL', name)
    if (!ok) failed.push(name)
  }
  const done = tag => until('exit ' + tag, () => seen('exit-' + tag))
  // PID 2 here belongs to a different process on the host. A conflicting
  // lock must be held locally, without any daemon-side queue entries.
  const locked = 'flock -n "$HOME/.cache/flesh/agent-bin/offline.lock" true; test "$?" = 1'
  await run(a, 'namespace', ['unshare', '--user', '--pid', '--mount-proc', '--fork',
    'sh', '-c', '"$@" & wait $!', '_', ...heavy(1, 'sh', '-c', locked)])
  await done('namespace')
  expect('namespace uses private lock', read('exit-namespace') === '0' && seen('err-namespace') &&
    read('err-namespace').includes('queue unavailable') && !(await queue()).length)
  const cli = resolve('scripts/flesh')
  await run(a, 'cli', ['env', '-u', 'FLESH_HEAVY', cli, 'heavy', '--', 'bash', '-c', 'test -n "$FLESH_HEAVY_TURN"'])
  await done('cli')
  expect('G rediscover launcher', read('exit-cli') === '0')
  await run(a, 'missing', ['env', '-u', 'FLESH_RUN_TOKEN', '-u', 'FLESH_HEAVY', 'HOME=' + file('alpha'),
    cli, 'heavy', '--', 'true'])
  await exited('missing')
  expect('G missing launcher warning', seen('err-missing') && read('err-missing').includes('directly'))
  await run(a, 'first-wait', heavy(1, 'perl', '-e', 'my $kid=fork; if(!$kid){select undef,undef,undef,.3; exit} exit(wait!=$kid)'))
  await done('first-wait')
  expect('F first wait returns own child', read('exit-first-wait') === '0')
  await empty()
  await run(a, 'shim', heavy(1, 'flock', '-xn', '-E', '33', lock, '-c', 'touch "$HOME/ok-shim"'))
  await done('shim')
  expect('A nested options and -c', seen('ok-shim') && !existsSync(lock))
  await empty()
  await hold(b, 'blocker', 65536)
  await running('blocker')
  await run(a, 'options', ['flock', '--timeout=10', '--', lock, 'touch', file('on-options')])
  await sleep(1200)
  expect('A flagged legacy call queues alone', !seen('on-options') && (await queue()).some(j => !j.since && j.gb === 65536))
  release('blocker')
  await exited('options')
  await empty()
  await run(a, 'other', ['flock', '-n', file('other.lock'), 'true'])
  await exited('other')
  expect('A other locks pass through', seen('other.lock'))

  const parent = await run(a, 'parent', ['perl','-e',
    'if(!fork){exec qw(flesh heavy -- true)} sleep 10; wait'])
  await until('unreaped command', () => {
    const pid = readFileSync('/proc/'+parent+'/task/'+parent+'/children','utf8').trim()
    return pid && existsSync('/proc/'+pid+'/stat') && readFileSync('/proc/'+pid+'/stat','utf8').includes(') Z ')
  })
  await sleep(2500)
  expect('D zombie is finished', !(await queue()).length)
  process.kill(parent, 'SIGKILL')
  await empty()
  await hold(a, 'busy', 65536)
  await running('busy')
  const paused = await hold(b, 'paused', 65536)
  await waiting('paused')
  process.kill(paused, 'SIGSTOP')
  try {
    release('busy')
    await until('holder done', async () => (await queue()).length === 1)
    await hold(c, 'able', 65536)
    await sleep(2000)
    expect('D stopped waiter skipped', seen('on-able'))
  } finally { process.kill(paused, 'SIGCONT') }
  release('able')
  release('paused')
  await exited('able')
  await exited('paused')
  await empty()

  save('fault','28')
  const silent = await hold(a,'timeout',1)
  await sleep(6500)
  expect('E unresponsive daemon fallback', seen('on-timeout'))
  if (!seen('on-timeout')) process.kill(silent,'SIGKILL')
  release('timeout')
  save('fault','7')
  await run(a, 'off', heavy(1, 'bash', '-c', 'sleep 14 & touch "$HOME/on-off"; while [ ! -e "$HOME/go-off" ]; do sleep .1; done'))
  await running('off')
  const local = '.cache/flesh/agent-bin/offline.lock'
  expect('B private lock', seen(local))
  await hold(b, 'back', 65536)
  await waiting('back')
  save('fault','')
  await sleep(4900)
  expect('B recheck daemon while blocked', (await queue()).some(j => j.gb === 65536))
  release('off')
  await exited('off')
  await sleep(2600)
  expect('B background child releases lock', seen('on-back'))
  release('back')
  await exited('back')
  await empty()
  if (seen(local)) unlinkSync(file(local))
  mkdirSync(file(local))
  save('fault','7')
  await run(a, 'unusable', heavy(1, 'true'))
  await done('unusable')
  expect('B unusable lock warns and runs', read('exit-unusable') === '0' && read('err-unusable').includes('directly'))
  save('fault','')
  await stop()
  const bin = '.cache/flesh/agent-bin/'
  for (const kind of ['wait','turn']) {
    for (const key of [41,42,43]) {
      const path = bin + kind + '-' + port + '-' + process.pid + '-' + key + '-65536' + (kind === 'turn' ? '-' + process.pid : '')
      const current = readFileSync('/proc/self/stat','utf8').split(') ').at(-1).split(' ')[19]
      const stamp = key === 41 ? current : '1'
      const proof = 'a'.repeat(64)
      const old = kind === 'turn' ? '' : proof
      save(path, key === 43 ? old : stamp + '\n' + (kind === 'turn' ? stamp : proof))
      if (key === 41) utimesSync(file(path),1,1)
    }
  }
  await start()
  expect('C stale PID and previous boot rejected', !(await queue()).length)
  // No queued request survives for this old provider. The new daemon must
  // refuse the credential and the launcher must still run under its lock.
  const localDir = file(local)
  rmdirSync(localDir)
  await run(a, 'expired', heavy(1, 'sh', '-c', locked))
  await done('expired')
  expect('expired credential falls back', read('exit-expired') === '0' &&
    read('err-expired').includes('queue unavailable') && !(await queue()).length)
  assert.deepEqual(failed, [])
}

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
  save('bin/openssl', '#!/bin/sh\nexit 127\n')
  await hold(a, 'alone', 1)
  await running('alone')
  const other = await hold(c, 'also', 1)
  await waiting('also')
  await sleep(4100)
  expect('1 offline serialization', !seen('on-also'))
  const ticket = readdirSync(file('.cache/flesh/agent-bin')).find(s => s.startsWith('wait-' + port + '-' + other + '-'))
  expect('wait ticket without openssl', ticket && /\n[a-f0-9]{64}$/.test(read('.cache/flesh/agent-bin/' + ticket)))
  expect('one warning across lock retries', read('err-also').split('queue unavailable').length === 2)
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
if [ -s "$HOME/fault" ]; then exit "$(cat "$HOME/fault")"; fi
PATH=\${PATH#*"$HOME/bin:"} exec curl "$@"
`)
  save('bin/nix', '#!/usr/bin/env bash\n[[ -n $FLESH_HEAVY_TURN ]] || exit 99\necho " passed=1 ok"\n')
  onlyMadeUp(home)
  await start()
  const settings = (await api('/api/workspace')).settings
  await api('/api/settings', { ...settings, permission_mode: 'full-access', runtime_mode: 'full-access', interaction_mode: 'default' })
  const a = await agent('hammer'), b = await agent('reader', 'beta'), c = await agent('tester')
  if (process.argv.includes('--fair')) {
    await panelAnswers()
    await fair(a, b)
  } else if (process.argv.includes('--failures')) {
    await failures(a, b, c)
  } else if (process.argv.includes('--review')) {
    await review(a, b, c)
  } else {
    await scenarios(a, b, c)
  }
} finally {
  if (proc?.exitCode === null && !proc.signalCode) proc.kill('SIGKILL')
  await end()
}

async function panelAnswers() {
  const turns = () => seen('turns') ? read('turns').trim().split('\n').map(line => JSON.parse(line)) : []
  await api('/api/agent/prompt', { prompt: 'wait for answers', agent: 'claude', mode: 'steer' })
  await until('workspace turn', () => turns().length === 1)
  for (const component_id of ['oak', 'ash', 'elm']) {
    await api('/api/a2ui/action', { surface_id: 'workspace', component_id, action: 'choose' })
  }
  assert.deepEqual((await api('/api/workspace')).queue.map(m => m.mode), ['queue', 'queue', 'queue'])
  assert.deepEqual(turns(), [[]])
  save('finish', 'go')
  await until('next workspace turn', () => turns().length >= 2)
  assert.deepEqual(turns(), [[], ['oak', 'ash', 'elm']])
  save('finish', 'go')
  await until('workspace done', async () => !(await api('/api/workspace')).is_running)
  assert.equal((await api('/api/workspace')).queue.length, 0)
  console.log('ok  three card answers waited and started one turn in order')
}

// Separate process groups survive the provider's ordinary group stop.
async function fair(a, b) {
  const d = await agent('leaf')
  const spawnWaiting = async name => (await api('/api/agents/spawn', { name, project: 'alpha', task: 'wait', harness: 'claude' })).subagents.find(x => x.handle === name).id
  const older = await spawnWaiting('birch'), promoted = await spawnWaiting('fern')
  const failures = []
  try {
    await api('/api/agents/front', { target: promoted })
    assert.ok(!seen('ready-' + promoted))
    await api('/api/agents/cancel', { target: d })
    await until('promoted agent', () => seen('ready-' + promoted))
    assert.ok(!seen('ready-' + older))
    console.log('ok  a promoted agent gets the next free slot without interrupting anyone')
  } catch (e) { failures.push(e.message) }
  const live = await hold(a, 'separate-live', 65536)
  await running('separate-live')
  const pending = await hold(a, 'separate-pending', 65536)
  await waiting('separate-pending')
  await hold(b, 'other-owner', 65536)
  await waiting('other-owner')
  const notes = ['check oak', 'check maple']
  for (const message of notes) await api('/api/agents/message', { target: a, mode: 'queue', message })
  await api('/api/agents/cancel', { target: a })
  const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
  try {
    await until('both builds stopped', async () => !alive(live) && !alive(pending) &&
      !(await queue()).some(j => j.thread === a), 9000)
    await running('other-owner')
    assert.ok(!seen('on-separate-pending'))
    console.log('ok  stop ends only the cancelled agent’s running and waiting builds')
  } catch (e) { failures.push(e.message) }
  finally { for (const tag of ['separate-live', 'separate-pending', 'other-owner']) release(tag) }
  const stopped = (await api('/api/workspace')).subagents.find(x => x.id === a)
  assert.deepEqual(stopped.message_queue.map(m => m.body.split(']: ').pop()), notes)
  assert.equal(stopped.status, 'paused')
  console.log('ok  stop keeps both messages paused in order')
  assert.deepEqual(failures, [])
}

async function scenarios(a, b, c) {
  await run(a, 'bad', heavy(1, 'true'), true)
  await exited('bad')
  assert.match(read('err-bad'), /queue unavailable/)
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
  await running('offline')
  await hold(c, 'recover', 65536)
  await waiting('recover')
  await start()
  await until('recover live child', async () => (await queue()).some(j => j.since && j.gb === 65536))
  await until('offline waiter recovered', async () => (await queue()).some(j => !j.since))
  release('after')
  release('offline')
  await exited('offline')
  await running('recover')
  release('recover')
  await exited('recover')
  await empty()
  console.log('ok  daemon away, restart with live command, no stale slots')
}
