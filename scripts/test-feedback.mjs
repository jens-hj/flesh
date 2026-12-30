// node scripts/test-feedback.mjs <daemon> [web root]. No inherited login, PATH or checkout.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { guard, onlyMadeUp } from './guard.mjs'
import { issueUrl, MARK } from '../apps/web/ui-web/feedback.js'

const home = mkdtempSync(join(tmpdir(), 'flesh-feedback-')), stop = guard(home)
const port = 27000 + process.pid % 6000, url = 'http://127.0.0.1:' + port
const owner = crypto.randomUUID().replaceAll('-', '').repeat(2)
const text = 'Tabs & "more" #2 + 50%\n@me 🩸\nnext line'
const title = text.split('\n')[0], body = text + '\n\n' + MARK
const post = (path, data) => fetch(url + '/api/' + path, {
  method: 'POST', headers: { Authorization: 'Bearer ' + owner, 'Content-Type': 'application/json' },
  body: JSON.stringify(data), signal: AbortSignal.timeout(10000),
})
const mode = name => writeFileSync(home + '/mode', name)
async function preview(login) {
  const res = await post('feedback/draft', { text, client: 'private-machine' })
  assert.equal(res.status, 200)
  const draft = await res.json()
  assert.equal(draft.issues_url, 'https://github.com/jens-hj/flesh/issues')
  assert.equal(draft.body, text)
  assert.equal(draft.title, title)
  assert.equal(draft.login, login)
  assert.equal(draft.can_post, !!login)
  const link = new URL(issueUrl(title, draft.body))
  assert.equal(link.pathname, '/jens-hj/flesh/issues/new')
  assert.equal(link.searchParams.get('body'), body)
}

try {
  mkdirSync(home + '/.config/flesh/mesh', { recursive: true })
  mkdirSync(home + '/bin')
  assert.ok(!existsSync('/usr/bin/gh') && !existsSync('/bin/gh'), 'Run in the flake FHS shell without gh')
  symlinkSync(process.argv[4] || '/usr/bin/openssl', home + '/bin/openssl')
  writeFileSync(home + '/.config/flesh/mesh/owner.header', 'Authorization: Bearer ' + owner + '\n', { mode: 0o600 })
  onlyMadeUp(home)
  const daemon = spawn(resolve(process.argv[2]), ['--port', String(port), '--endpoint', url,
    '--web-root', resolve(process.argv[3] || 'apps/web')], { cwd: home, stdio: 'ignore',
    env: { HOME: home, PATH: home + '/bin:/usr/bin:/bin', XDG_RUNTIME_DIR: home, GH_REPO: 'other/project' } })
  for (let n = 0; n < 200 && daemon.exitCode === null; ++n) {
    if (await fetch(url + '/api/health').then(r => r.ok, () => false)) break
    await sleep(100)
  }
  assert.equal(daemon.exitCode, null, 'daemon startup')
  await preview('')
  console.log('ok: no project, no checkout, no gh')
  writeFileSync(home + '/bin/gh', `#!${process.execPath}
const fs = require('node:fs'), args = process.argv.slice(2), home = process.env.HOME
const mode = fs.readFileSync(home + '/mode', 'utf8')
if (mode === 'signed-out' || process.env.GH_REPO || process.env.GH_HOST !== 'github.com') process.exit(1)
if (args.join(' ') === 'api user --jq .login') console.log('visitor')
else if (args[0] === 'issue' && args[1] === 'create') {
  fs.writeFileSync(home + '/sent', JSON.stringify(args))
  if (mode === 'offline') process.exit(1)
  console.log('https://github.com/jens-hj/flesh/issues/42')
} else process.exit(1)
`, { mode: 0o700 })
  mode('signed-out')
  await preview('')
  mode('visitor')
  await preview('visitor')
  const send = login => post('feedback/post', { title, body, login })
  assert.equal((await send('different')).status, 409)
  assert.equal((await send('visitor')).status, 200)
  assert.deepEqual(JSON.parse(readFileSync(home + '/sent')), ['issue', 'create', '--title', title, '--body', body, '--repo', 'github.com/jens-hj/flesh'])
  console.log('ok: signed out, account change, ordinary login, exact text, fixed repository, no labels')
  mkdirSync(home + '/unrelated')
  assert.ok((await post('projects/open', { path: home + '/unrelated' })).ok)
  await preview('visitor')
  mode('offline')
  assert.equal((await send('visitor')).status, 502)
  const long = '🩸'.repeat(4000)
  assert.equal((await (await post('feedback/draft', { text: long })).json()).body, long)
  assert.equal(new URL(issueUrl(title, long)).searchParams.has('body'), false)
  console.log('ok: unrelated project, network failure, long Unicode draft intact')
} finally { await stop() }
