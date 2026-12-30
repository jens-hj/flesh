// node scripts/test-mesh-drain.mjs <daemon> [older sender]
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { writeFileSync } from 'node:fs'
import { openRig, until, sleep } from './drafts-rig.mjs'

const daemon = resolve(process.argv[2])
async function freePort() {
  const server = createServer().listen(0,'127.0.0.1')
  await once(server,'listening')
  const {port} = server.address()
  await new Promise(r=>server.close(r))
  return port
}
const {machine,stop} = await openRig({daemon,web:resolve('apps/web'),browser:false})
try {
  const a = await machine('here',await freePort(),'garden','',{binary:resolve(process.argv[3] || daemon)})
  const receiver = await freePort()
  const b = await machine('there',receiver,'grove')
  const ok = async (m,path,body) => {
    const reply = await m.api(path,body)
    assert.equal(reply.status_code,200,path)
    return reply
  }
  await ok(a,'/api/mesh/join',{uri:(await ok(b,'/api/mesh/invite',{})).active_invite_uri})
  const from_id = (await a.api('/api/mesh/status')).local.machine_id
  const to_id = (await b.api('/api/mesh/status')).local.machine_id
  for (const m of [a,b]) {
    await ok(m,'/api/mesh/link',{from_id,to_id,access:'Full access'})
    await ok(m,'/api/settings',{permission_mode:'full-access',interaction_mode:'default',runtime_mode:'full-access'})
  }
  await ok(a,'/api/mesh/check',{machine_id:to_id})
  const start = i => ok(a,'/api/mesh/delegate',{environment_id:to_id,project_id:'garden',remote_project_id:'grove',
    name:'iris'+i,task:'iris-batch-'+i+(i===1?' stay busy':''),permission_mode:'full-access',harness:'claude'})
  // Keep the draining response deterministic even when SIGTERM closes the listener immediately.
  const restart = async (send,expected) => {
    const gone = once(b.proc,'exit')
    b.proc.kill('SIGTERM')
    await gone
    const seen = new Set()
    const draining = createServer(async (req,res) => {
      let body = ''
      for await (const part of req) body += part
      if (req.url==='/api/mesh/task/submit') seen.add(JSON.parse(body).task)
      if (req.url==='/api/mesh/task/control') seen.add(JSON.parse(body).action)
      res.writeHead(503,{'Content-Type':'application/json',Connection:'close'})
      res.end('{"error":"Daemon is stopping or updating"}')
    })
    draining.listen(receiver,'127.0.0.1')
    await once(draining,'listening')
    try {
      await send()
      assert.ok(await until(()=>expected.every(k=>seen.has(k))),'all requests received a 503')
    } finally { await new Promise(r=>draining.close(r)) }
    await b.start()
  }
  await start(1)
  assert.ok(await until(()=>b.turns().length===1),'first task started')
  const worker = (await b.api('/api/agents')).find(n=>n.handle==='iris1')
  // An owner-created request can outlive a session. Run-scoped approvals expire with their run.
  const asked = await ok(b,'/mcp',{jsonrpc:'2.0',id:1,method:'tools/call',params:{
    name:'flesh_request_approval',arguments:{project_id:'grove',agent_id:worker.id,command:'echo iris',title:'Water iris'}}})
  assert.ok(!asked.result?.isError,'approval created')
  writeFileSync(b.home+'/go','yes')
  const approval = await until(async()=> (await a.api('/api/workspace')).user_prompts.find(p=>p.source==='remote'))
  assert.ok(approval,'approval from the first agent')
  assert.ok(await until(async()=>!(await b.api('/api/agents')).find(n=>n.id===worker.id).worker_busy),'first turn done')
  const rest = [2,3,4,5,6,7]
  await restart(async()=>{ for (const i of rest) await start(i) },rest.map(i=>'iris-batch-'+i))
  assert.ok(await until(()=>b.turns().length>=7,30000),'all seven agents started')
  const turns = () => b.turns().map(t=>[...t.matchAll(/iris-batch-\d|iris-more|Approval DENIED/g)].at(-1)?.[0]).filter(Boolean).sort()
  const expected = [1,...rest].map(i=>'iris-batch-'+i)
  assert.deepEqual(turns(),expected)
  await restart(async()=>{
    await ok(a,'/api/agents/message',{target:'@iris2',message:'iris-more',mode:'queue'})
    await ok(a,'/api/prompts/approve',{prompt_id:approval.id,decision:'deny'})
  },['message','answer'])
  assert.ok(await until(()=>turns().length>=9,30000),'message and approval delivered')
  await sleep(2500)
  assert.deepEqual(turns(),[...expected,'iris-more','Approval DENIED'].sort())
  console.log('ok: seven tasks, one message and one approval answer each ran once across SIGTERM and 503 retries')
} finally { await stop() }
