// node scripts/test-machine-updates.mjs <daemon> — Linux only. Four disposable homes.
// No installed CLI, no system service and no network outside loopback. A proxy changes
// what one paired daemon reports while its fake installer "restarts" it.
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { guard, onlyMadeUp } from './guard.mjs'
import { until } from './drafts-rig.mjs'

const binary = resolve(process.argv[2])
assert.equal(process.platform, 'linux')
const root = mkdtempSync(join(tmpdir(), 'flesh-updates-')), end = guard(root)
const base = 24000 + process.pid % 12000
const loop = port => 'http://127.0.0.1:' + port
const current = execFileSync(binary, ['--version'], {env: {HOME: root, PATH: process.env.PATH}}).toString().trim().split(' ').at(-1)
const failures = []
const checkReview = (name, value) => {
  console.log(value ? 'ok' : 'FAIL', name)
  if (!value) failures.push(name)
}
const bump = n => current.replace(/\d+$/, patch => Number(patch) + n)
const release = bump(1)
const fake = { busy: false, down: false, refuse: false, version: current, legacy: false, attempts: 0 }
const proxy = createServer(async (req, res) => {
  try {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    if (fake.down) return res.writeHead(503).end()
    if (req.url === '/api/mesh/self-update') {
      const job = JSON.parse(body)
      if (job.confirm !== job.environment_id + ':' + release || job.version !== release || job.when_busy !== 'refuse')
        return res.writeHead(400).end()
      fake.attempts++
      return res.writeHead(fake.refuse ? 403 : 202, { 'Content-Type': 'application/json' }).end('{}')
    }
    const headers = {}
    for (const [k,v] of Object.entries(req.headers)) if (k.startsWith('x-flesh-') || k === 'content-type') headers[k] = v
    const reply = await fetch(loop(base+1) + req.url, { headers, method: req.method, body: body.length ? body : undefined, redirect: 'error' })
    let text = await reply.text()
    if (req.url === '/api/mesh/ping' && reply.ok) {
      const ping = JSON.parse(text)
      ping.version = fake.version
      if (fake.rollback) ping.rollback_target = release
      ping.agents_busy = fake.busy
      if (fake.legacy) { delete ping.install; delete ping.agents_busy; delete ping.update_restricted; delete ping.rollback_target }
      if (fake.unsupported) ping.caps = []
      text = JSON.stringify(ping)
    }
    res.writeHead(reply.status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) }).end(text)
  } catch { res.writeHead(502).end() }
})

async function machine(name, port, endpoint, source = false) {
  const home = join(root, name), web = home + (source ? '/apps/web' : '/.flesh/web')
  mkdirSync(home)
  onlyMadeUp(home)
  for (const dir of [web, home + '/bin', home + '/alpha', home + '/.flesh']) mkdirSync(dir, { recursive: true })
  writeFileSync(home + '/.flesh/.version', current)
  writeFileSync(home + '/release', JSON.stringify({ tag_name: 'v' + release }))
  writeFileSync(home + '/bin/curl', `#!/bin/sh
echo "$*" >> "$HOME/requests"
read -r tag < "$HOME/release"
echo "$tag"`, { mode: 0o755 })
  for (const cmd of ['tailscale','systemctl']) writeFileSync(home + '/bin/' + cmd, '#!/bin/sh\necho inactive\nexit 3\n', {mode:0o755})
  writeFileSync(home + '/bin/systemd-run', `#!/bin/sh
case "$*" in *"update --managed --version "*) echo started >> "$HOME/started"; [ ! -f "$HOME/dies" ] || exit 0;; esac
exit 1`, { mode: 0o755 })
  const proc = spawn(binary, ['--port', String(port), '--endpoint', loop(endpoint), '--web-root', web, home + '/alpha'],
    { cwd: home, env: { HOME: home, PATH: home + '/bin:' + process.env.PATH, XDG_RUNTIME_DIR: home }, stdio: 'ignore' })
  const file = home + '/.config/flesh/mesh/owner.header'
  assert(await until(() => existsSync(file) || proc.exitCode != null) && existsSync(file), 'startup ' + name)
  const [key, val] = readFileSync(file, 'utf8').trim().split(': ')
  async function api(path, args, expected = 200) {
    const res = await fetch(loop(port) + '/api/mesh/' + path, { method: args ? 'POST' : 'GET', redirect: 'error',
      headers: { [key]: val, 'Content-Type': 'application/json' }, body: args && JSON.stringify(args) })
    assert.equal(res.status, expected, name + ' ' + path + ' returned ' + res.status)
    return res.json()
  }
  assert(await until(async () => { try { return (await api('status')).public_release === release } catch { return false } }), 'release check ' + name)
  const request = readFileSync(home + '/requests', 'utf8').trim()
  assert.match(request, /^-q -fsS --max-time 8 --user-agent FLESH-release-check https:\/\/api.github.com\/repos\/jens-hj\/flesh\/releases\/latest$/)
  return { api, home, id: (await api('status')).local.machine_id }
}

try {
  await new Promise(resolve => proxy.listen(base+3, '127.0.0.1', resolve))
  const a = await machine('desk', base, base)
  const b = await machine('builder', base+1, base+3)
  const c = await machine('source', base+2, base+2, true)
  const peer = async m => (await a.api('status')).peers.find(p => p.machine_id === m.id)
  const check = m => a.api('check', { machine_id: m.id })
  const update = (op, m, expected) => a.api('updates/' + op, { environment_id: m?.id ?? '' }, expected)
  const phase = async (m, wanted) => {
    const ready = await until(async () => (await peer(m)).update.phase === wanted)
    assert(ready, 'expected ' + wanted + ', got ' + JSON.stringify((await peer(m)).update))
  }
  for (const m of [b,c]) {
    const { active_invite_uri: uri } = await m.api('invite', {})
    await a.api('join', { uri })
    await m.api('link', { from_id: a.id, to_id: m.id, access: 'Full access' })
    assert(await until(async () => (await a.api('status')).links.some(l => l.to_id === m.id && l.access === 'Full access')))
    await check(m)
  }
  assert.equal((await peer(c)).install, 'source')
  await update('one', c, 409)
  assert((await peer(b)).update.available)
  const access = async level => {
    await b.api('link', { from_id: a.id, to_id: b.id, access: level })
    // The target owns its incoming permissions. Its link can differ from our outgoing copy.
    await check(b)
  }
  await access('Read-only')
  await update('one', b, 409)
  assert.equal((await peer(b)).update.note, 'Full access required')
  await access('Full access')
  writeFileSync(a.home + '/release', '')
  await update('check')
  assert(await until(() => readFileSync(a.home + '/requests','utf8').trim().split('\n').length === 2))
  assert.equal((await a.api('status')).public_release, release)
  fake.version = bump(2); await check(b)
  checkReview('6 peer cannot set target', (await peer(a)).update.target === release)
  assert.equal((await peer(b)).update.phase, '')
  fake.version = current; fake.unsupported = true; await check(b)
  assert.equal((await peer(b)).update.available, false)
  fake.unsupported = false; fake.down = true; await check(b)
  assert.equal((await peer(b)).update.note, 'Offline')
  await update('one', b, 409)
  console.log('ok cached release, newer mesh, current, own build, old protocol, offline')
  fake.down = false; fake.busy = true; await check(b)
  await update('one', b); await phase(b, 'waiting')
  await update('cancel', b); await phase(b, 'ready')
  assert.equal(fake.attempts, 0)
  fake.busy = false; fake.refuse = true; fake.legacy = true
  await update('one', b); await phase(b, 'failed')
  assert.match((await peer(b)).update.note, /refused access/)
  fake.refuse = false
  await update('one', b); assert(await until(() => fake.attempts === 2))
  fake.down = true; await phase(b, 'restarting')
  fake.down = false; await phase(b, 'failed')
  assert.equal((await peer(b)).update.note, 'Restarted with v' + current)
  fake.legacy = false
  await update('one', b); assert(await until(() => fake.attempts === 3))
  fake.rollback = true
  await phase(b, 'failed')
  assert.equal((await peer(b)).update.note, 'Restarted with v' + current)
  fake.rollback = false
  console.log('ok waiting, cancellation, legacy, refusal, retry, rollback')
  const d = await machine('idle',base+4,base+4)
  await a.api('join', {uri:(await d.api('invite',{})).active_invite_uri})
  await d.api('link', {from_id:a.id,to_id:d.id,access:'Full access'})
  await check(d)
  fake.busy = true
  await update('all'); await phase(b, 'waiting'); await phase(a, 'queued')
  checkReview('7 idle peer passes busy peer', await until(() => existsSync(d.home+'/started'),7000))
  fake.busy = false
  assert(await until(() => fake.attempts === 4))
  await phase(b, 'updating')
  assert(!existsSync(a.home + '/started'))
  fake.down = true; await phase(b, 'restarting')
  fake.version = release; fake.down = false; await phase(b, 'done')
  await phase(a, 'failed')
  assert(existsSync(a.home + '/started'))
  assert(!existsSync(c.home + '/started'))
  writeFileSync(d.home+'/dies','')
  const ask = () => d.api('self-update',{version:release,confirm:d.id+':'+release},202)
  await ask()
  checkReview('8 dead updater releases machine', await until(() => !existsSync(d.home+'/.cache/flesh/update-target'),6500))
  if (!failures.some(f => f.startsWith('8'))) await ask()
  assert.deepEqual(failures,[])
  console.log('ok automatic resume, reported new version, local last, launcher failure')
} finally {
  proxy.close(); proxy.closeAllConnections()
  await end()
}
