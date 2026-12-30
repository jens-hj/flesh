// node scripts/test-shell-links.mjs <daemon> [web root]
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { openRig, until, sleep } from './drafts-rig.mjs'

const {machine,stop} = await openRig({daemon:resolve(process.argv[2]),web:resolve(process.argv[3] || 'apps/web'),browser:false})
const port = 27000 + process.pid % 12000
const failures = []
try {
  const a = await machine('here',port,'garden'), b = await machine('there',port+1,'grove')
  const ok = async (m,path,body) => {
    const r = await m.api(path,body)
    assert.equal(r.status_code,200,path)
    return r
  }
  await ok(a,'/api/mesh/join',{uri:(await ok(b,'/api/mesh/invite',{})).active_invite_uri})
  const here = (await a.api('/api/mesh/status')).local.machine_id
  const away = (await b.api('/api/mesh/status')).local.machine_id
  const edge = {from_id:here,to_id:away}
  for (const m of [a,b]) {
    await ok(m,'/api/settings',{permission_mode:'full-access',interaction_mode:'default',runtime_mode:'full-access'})
    assert.equal((await m.api('/api/workspace')).settings.permission_mode,'full-access')
  }
  const link = (m,access) => ok(m,'/api/mesh/link',{...edge,access})
  const setFull = async () => {
    for (const m of [a,b]) await link(m,'Full access')
    await ok(a,'/api/mesh/check',{machine_id:away})
  }
  const say = (m,target,message) => m.api('/api/agents/message',{target,message,mode:'queue'})
  const start = async (name,task) => (await ok(a,'/api/mesh/delegate',{environment_id:away,project_id:'garden',
    remote_project_id:'grove',task,name,harness:'shell',permission_mode:'full-access'})).agent_id
  const node = async name => (await b.api('/api/agents')).find(n=>n.handle===name)
  // The worker can write a marker before its first access report reaches the sender.
  const reportedFull = id => until(async () =>
    (await a.api('/api/agents')).find(n=>n.id===id)?.permission_mode==='full-access')
  const mark = join(b.home,'markers')
  const markers = () => existsSync(mark) ? readFileSync(mark,'utf8') : ''
  const lines = label => "echo "+label+"1 >> '"+mark+"'\necho "+label+"2 >> '"+mark+"'"
  await setFull()
  const id = await start('elm',lines('start'))
  assert.ok(await until(()=>markers().includes('start2')),'initial command')
  assert.equal((await say(b,(await node('elm')).id,lines('owner'))).status_code,200)
  assert.ok(await until(()=>markers().includes('owner2')),'owner follow-up')
  assert.ok(await reportedFull(id),'worker reported full access')
  assert.equal((await say(a,id,lines('peer'))).status_code,200)
  assert.ok(await until(()=>markers().includes('peer2')),'peer follow-up')
  const wanted = 'start1\nstart2\nowner1\nowner2\npeer1\npeer2\n'
  assert.equal(markers(),wanted)
  console.log('ok: owner and full-access peer each ran both lines once')

  await ok(a,'/api/agents/spawn',{name:'birch',task:'echo ready',harness:'shell',permission_mode:'full-access'})
  const sender = (await a.api('/api/agents')).find(n=>n.handle==='birch')
  await b.stop()
  for (const label of ['first','second']) {
    await ok(a,'/api/agents/message',{target:id,from_id:sender.id,message:lines(label),mode:'queue'})
  }
  await link(a,'Read-only')
  await link(a,'Read-only')
  const notices = (await a.api('/api/agents')).find(n=>n.id===id).logs.filter(l=>l.includes('[message not applied]'))
  console.log('delivery notices:',notices.length)
  if (notices.length!==2) failures.push('expected two delivery notices, got '+notices.length)
  assert.ok(!(await a.api('/api/drafts?thread='+id)).shown?.draft.text)
  await b.start()

  for (const change of ['lower','unlink','revoke']) {
    await setFull()
    const release = join(b.home,change)
    const target = await start(change,"while [ ! -e '"+release+"' ]; do sleep 0.1; done")
    assert.ok(await until(async()=> (await node(change))?.status==='running'),change+' running')
    assert.ok(await reportedFull(target),change+' worker reported full access')
    assert.equal((await say(a,target,lines(change+'-queued'))).status_code,200)
    assert.ok(await until(async()=> (await node(change))?.message_queue.length),change+' queued')
    const parent = (await node(change)).id, child = 'bud'+change
    await ok(b,'/api/agents/spawn',{name:child,parent_id:parent,harness:'shell',permission_mode:'full-access',
      task:"while [ ! -e '"+release+"' ]; do sleep 0.1; done"})
    assert.ok(await until(async()=> (await node(child))?.status==='running'))
    const kid = await node(child)
    assert.equal(kid.parent_id,parent)
    assert.equal((await say(b,kid.id,lines(change+'-child'))).status_code,200)
    assert.ok((await node(child)).message_queue.length)
    const stopped = async name => {
      const n = await node(name)
      return n?.status==='failed' && !n.message_queue.length
    }
    if (change==='lower') await link(b,'Read-only')
    else await ok(b,'/api/mesh/'+change,change==='unlink' ? edge : {machine_id:here})
    assert.ok(await until(async()=>await stopped(change) && await stopped(child)),change+' stopped both')
    const refusal = await say(b,parent,lines(change+'-local'))
    assert.ok(refusal.status_code>=400 && /originating machine lost Full access/i.test(refusal.message || refusal.error),change+' owner explanation')
    writeFileSync(release,'go')
    // A may still think it has full access. Exercise normal delivery in that direction.
    const late = lines(change+'-late')
    const result = await say(a,target,late)
    if (result.status_code===200) {
      // If the sender accepted the request, wait for the worker's actual refusal.
      const returned = await until(async()=> markers().includes(change) ||
        (await a.api('/api/drafts?thread='+target)).shown?.draft.text===late)
      if (!returned) failures.push(change+' missing refusal')
    } else if (![403,409].includes(result.status_code)) failures.push(change+' unexpected refusal')

    if (change==='lower') {
      await link(a,'Read-only')
      const denied = await say(a,target,lines('sender'))
      if (denied.status_code!==403 || !/full access/i.test(JSON.stringify(denied))) failures.push('sender refusal')
      await link(a,'Full access')
    }
    await b.stop()
    await b.start()
    await say(a,target,lines(change+'-restart'))
    await sleep(2500)
    if (markers().includes(change) || !await stopped(change) || !await stopped(child)) failures.push(change)
    else console.log('ok: '+change+' refused queued and later commands across restart')
  }
  assert.deepEqual(failures,[])
  assert.equal(markers(),wanted)
  console.log('ok: no refused line ran')
} finally { await stop() }
