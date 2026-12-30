// node scripts/test-mesh-legacy-rights.mjs <daemon> <0.3.0–2 daemon> [web root]
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { openRig, until } from './drafts-rig.mjs'

const daemon = resolve(process.argv[2]), binary = resolve(process.argv[3]), web = resolve(process.argv[4] || 'apps/web')
const port = 27000 + process.pid % 12000
const { machine, stop } = await openRig({ daemon, web, browser: false })
try {
  const a = await machine('old',port,'garden','',{binary})
  const b = await machine('new',port+1,'grove')
  const joined = await a.api('/api/mesh/join',{uri:(await b.api('/api/mesh/invite',{})).active_invite_uri})
  assert.equal(joined.status_code,200,'pairing')
  const old = (await a.api('/api/mesh/status')).local.machine_id
  const fresh = (await b.api('/api/mesh/status')).local.machine_id
  const link = async (m,from_id,to_id,access) => assert.equal((await m.api('/api/mesh/link',{from_id,to_id,access})).status_code,200)
  const agent = async (m,name) => (await m.api('/api/agents')).find(n => n.handle===name)
  const start = async (m,peer,project_id,remote_project_id,name) => {
    await m.api('/api/mesh/check',{machine_id:peer})
    const r = await m.api('/api/mesh/delegate',{environment_id:peer,project_id,remote_project_id,
      task:'stay busy '+name,permission_mode:'full-access',harness:'claude',name})
    assert.equal(r.status_code,200,'delegate')
    assert.ok(await until(async () => (await agent(m,name))?.status==='running'),'remote event')
    return r.agent_id
  }
  const message = async (m,target) => (await m.api('/api/agents/message',{target,message:'more',mode:'queue'})).status_code
  for (const host of [a,b]) {
    await link(host,old,fresh,'Full access')
    await link(host,fresh,old,'Full access')
  }
  const pear = await start(b,old,'grove','garden','pear')
  assert.equal((await agent(b,'pear')).permission_mode,'','no confirmation from older worker')
  assert.equal(await message(b,pear),200)
  assert.ok(await until(async () => (await agent(a,'pear')).message_queue.length===1),'older worker received message')
  await link(b,fresh,old,'Read-only')
  assert.equal(await message(b,pear),403)
  assert.equal((await b.api('/api/agents/cancel',{target:pear})).status_code,200)
  assert.ok(await until(async () => {
    const n = await agent(a,'pear')
    return n.status!=='running' && !n.worker_busy && !n.message_queue.length
  }),'old worker received stop')
  console.log('ok: new sender, old worker, unconfirmed rights, message and stop on lowered link')

  const apple = await start(a,fresh,'garden','grove','apple')
  assert.equal(await message(a,apple),200)
  assert.ok(await until(async () => (await agent(b,'apple')).message_queue.length===1),'new worker received message')
  await link(b,old,fresh,'Read-only')
  assert.ok(await until(async () => (await agent(a,'apple')).status==='failed'),'old sender received stop event')
  assert.equal(await message(a,apple),200)
  assert.ok(await until(async () => (await a.api('/api/drafts?thread='+apple)).shown?.draft.text==='more'),'old sender recovers draft')
  console.log('ok: old sender, new worker, message, downgrade and legacy draft recovery')
} finally {
  await stop()
}
