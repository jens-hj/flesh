// node scripts/test-mesh-rights.mjs <daemon> [web root]
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { resolve } from 'node:path'
import { openRig, until, sleep } from './drafts-rig.mjs'

const daemon = resolve(process.argv[2]), web = resolve(process.argv[3] || 'apps/web')
const port = 24000 + process.pid % 8500
const { machine, stop } = await openRig({ daemon, web, browser: false })
let block = false
const controls = []
// A transient 403 unrelated to link permissions must leave a message deliverable.
const proxy = createServer(async (req, res) => {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const data = Buffer.concat(chunks)
  if (req.url === '/api/mesh/task/control') {
    const { action } = JSON.parse(data)
    if (action !== 'progress') controls.push(action)
    if (action === 'message' && block) {
      res.writeHead(403, { 'Content-Type': 'application/json' })
      return res.end('{"error":"temporarily unavailable"}')
    }
  }
  const up = request({ host: '127.0.0.1', port: port+1, path: req.url, method: req.method,
    headers: { ...req.headers, host: '127.0.0.1:' + (port+1), connection: 'close' } }, r => {
    res.writeHead(r.statusCode, { 'Content-Type': 'application/json' })
    r.pipe(res)
  })
  up.on('error', () => res.destroy())
  up.end(data)
})
try {
  proxy.listen(port+2, '127.0.0.1')
  await once(proxy,'listening')
  const a = await machine('here', port, 'garden')
  const b = await machine('there', port+1, 'grove', 'http://127.0.0.1:' + (port+2))
  const joined = await a.api('/api/mesh/join',{uri:(await b.api('/api/mesh/invite',{})).active_invite_uri})
  assert.equal(joined.status_code,200,'pairing')
  const away = (await b.api('/api/mesh/status')).local.machine_id
  const here = (await a.api('/api/mesh/status')).local.machine_id
  const edge = {from_id:here,to_id:away}
  const link = async (machine,access) => assert.equal((await machine.api('/api/mesh/link',{...edge,access})).status_code,200)
  const full = async () => {
    for (const host of [a,b]) await link(host,'Full access')
    await a.api('/api/mesh/check',{machine_id:away})
  }
  const node = async name => (await b.api('/api/agents')).find(n => n.handle===name)
  const runs = async name => (await node(name))?.status==='running'
  const ended = async name => {
    const n = await node(name)
    return n?.status==='failed' && !n.worker_busy && !n.message_queue.length && !n.pending_prompt
  }
  const start = async name => {
    const result = await a.api('/api/mesh/delegate',{environment_id:away,project_id:'garden',remote_project_id:'grove',
      task:'stay busy '+name,harness:'claude',name})
    assert.equal(result.status_code,200,'delegate '+name)
    assert.ok(await until(() => runs(name)), 'running '+name)
    assert.ok(await until(async () => (await a.api('/api/agents')).find(n => n.id===result.agent_id)?.permission_mode===(await node(name)).permission_mode), 'reported mode')
    return result.agent_id
  }
  const local = async (name,parent_id='') => {
    assert.equal((await b.api('/api/agents/spawn',{name,parent_id,harness:'claude',task:'stay busy '+name})).status_code,200)
    assert.ok(await until(() => runs(name)), 'local '+name)
    return (await node(name)).id
  }
  const say = async (target,message) => (await a.api('/api/agents/message',{target,message,mode:'queue'})).status_code
  const returned = async (target,message) => (await a.api('/api/drafts?thread='+target)).shown?.draft.text===message
  const cancel = async target => assert.equal((await a.api('/api/agents/cancel',{target})).status_code,200)
  await full()
  // A control's legacy wire default is Plan. The worker must use its saved agent
  // ceiling and current project settings instead, even after both daemons restart.
  const mode = async (m,value) => {
    assert.equal((await m.api('/api/settings',{permission_mode:value,
      interaction_mode:value==='plan' ? 'plan' : 'default',runtime_mode:value==='plan' ? 'supervised' : value})).status_code,200)
    assert.equal((await m.api('/api/workspace')).settings.permission_mode,value)
  }
  await mode(a,'auto')
  await mode(b,'auto')
  const initial = await a.api('/api/mesh/delegate',{environment_id:away,project_id:'garden',remote_project_id:'grove',
    name:'peach',task:'first turn',permission_mode:'accept-edits',harness:'claude'})
  assert.equal(initial.status_code,200)
  const reported = async value => {
    const n = (await a.api('/api/agents')).find(n => n.id===initial.agent_id)
    return n?.status==='archived' && n.permission_mode===value
  }
  assert.ok(await until(() => reported('accept-edits')),'initial ceiling')
  await a.stop()
  await b.stop()
  await b.start()
  await a.start()
  await full()
  await mode(a,'plan')
  await mode(b,'full-access')
  const follow = async (message,value) => {
    assert.equal(await say(initial.agent_id,message),200)
    assert.ok(await until(async () => b.turns().some(t => t.includes(message)) &&
      (await node('peach')).status==='archived' && (await node('peach')).permission_mode===value && await reported(value)),message)
  }
  await follow('second pear turn','accept-edits')
  await mode(b,'plan')
  await follow('third pear turn','plan')
  await mode(b,'full-access')
  await follow('fourth pear turn','plan')
  console.log('ok: follow-ups retain the saved ceiling across both restarts and respect a worker Plan limit')
  await mode(b,'plan')
  await local('independent')
  const target = await start('orchard')
  const child = await local('apple',(await node('orchard')).id)
  await local('seed',child)
  block = true
  assert.equal(await say(target,'later'),200)
  assert.ok(await until(() => controls.includes('message')), 'first attempt')
  block = false
  assert.ok(await until(async () => (await node('orchard')).message_queue.length===1), 'retry after temporary refusal')
  await link(b,'Read-only')
  for (const name of ['orchard','apple','seed']) assert.ok(await until(() => ended(name)), 'stopped '+name)
  assert.ok(await runs('independent'),'local work survived')
  assert.equal(await say(target,'keep this'),200)
  assert.ok(await until(() => returned(target,'keep this')), 'link refusal returns the text')
  const attempts = controls.length
  await full()
  await sleep(3500)
  assert.equal(controls.length,attempts,'no replay after grant')
  assert.ok(await ended('orchard'))
  console.log('ok: temporary 403 retried, worker downgrade stopped tree and queue, draft returned without replay')

  const second = await start('plum')
  block = true
  assert.equal(await say(second,'unsent'),200)
  assert.ok(await until(() => controls.length>attempts),'waiting in backoff')
  await cancel(second)
  assert.ok(await until(() => returned(second,'unsent')), 'cancel returns pending text')
  assert.ok(await until(() => ended('plum')), 'stop overtakes retry')
  block = false
  const third = await start('pear')
  await link(a,'Read-only')
  assert.equal(await say(third,'stay here'),403)
  const count = controls.filter(x => x==='cancel').length
  await cancel(third)
  assert.ok(await until(() => controls.filter(x => x==='cancel').length>count),'stop sent on lowered link')
  assert.ok(await until(() => ended('pear')), 'peer downgrade')
  console.log('ok: stop overtakes retries, local link blocks follow-ups and still delivers cancel')

  await full()
  await start('lime')
  assert.equal((await b.api('/api/mesh/unlink',edge)).status_code,200)
  assert.ok(await until(() => ended('lime')),'unlink')
  await full()
  await start('oak')
  assert.equal((await b.api('/api/mesh/revoke',{machine_id:here})).status_code,200)
  assert.ok(await until(() => ended('oak')),'revoke')
  assert.ok(await runs('independent'))
  await b.stop()
  await b.start()
  assert.ok(await ended('orchard') && await ended('lime') && await ended('oak'),'stops persisted')
  assert.ok(!b.turns().some(t => t.includes('[Message from @user]: later')), 'waiting turn never started')
  console.log('ok: unlink and revocation stopped only inbound work, no queued restart')
} finally {
  proxy.close()
  proxy.closeAllConnections()
  await stop()
}
