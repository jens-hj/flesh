// A worker agent creates work outside its tree using the actual scoped MCP session.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { openRig, until, sleep } from './drafts-rig.mjs'

const agent = String.raw`#!/usr/bin/env node
if (process.argv.includes('--version')) { console.log('2.1.0 (Claude Code)'); process.exit() }
const out = m => console.log(JSON.stringify({...m, session_id:'fixture'}))
const call = async (name,args) => {
  const r = await fetch(process.env.FLESH_DAEMON_URL+'/mcp',{method:'POST',
    headers:{Authorization:'Bearer '+process.env.FLESH_RUN_TOKEN,'Content-Type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})})
  const result = await r.json()
  if (!r.ok || result.error || result.result?.isError) process.exit(1)
}
out({type:'system',subtype:'init',model:'x',tools:[]})
require('readline').createInterface({input:process.stdin}).on('line',async line=>{
  const m = JSON.parse(line)
  if (m.type!=='user') return
  out({...m,isReplay:true})
  const text = JSON.stringify(m.message)
  if (text.includes('start-orchard')) {
    await call('flesh_schedule_task',{title:'remote fruit',prompt:'fire-orchard',interval_seconds:10})
    await call('flesh_message_agent',{target:'@local',message:'wait-orchard',mode:'queue'})
    await call('flesh_message_agent',{target:'@workspace',message:'run-orchard',mode:'queue'})
    await call('flesh_message_agent',{target:'@workspace',message:'queue-orchard',mode:'queue'})
  }
  if (text.includes('fire-orchard')) require('node:fs').writeFileSync(process.env.HOME+'/fired','yes')
})
`
const port = 27000 + process.pid % 9000
for (const [cut,mode] of [['lower','full-access'],['unlink','accept-edits'],['revoke','full-access']]) {
  const {machine,stop} = await openRig({daemon:resolve(process.argv[2]),web:resolve('apps/web'),agent,browser:false})
  try {
    const a = await machine('here',port,'garden'), b = await machine('there',port+1,'grove')
    assert.equal((await a.api('/api/mesh/join',{uri:(await b.api('/api/mesh/invite',{})).active_invite_uri})).status_code,200)
    const from_id = (await a.api('/api/mesh/status')).local.machine_id
    const to_id = (await b.api('/api/mesh/status')).local.machine_id
    for (const host of [a,b]) {
      await host.api('/api/mesh/link',{from_id,to_id,access:'Full access'})
      const settings = (await host.api('/api/workspace')).settings
      await host.api('/api/settings',{...settings,permission_mode:mode,interaction_mode:'default',runtime_mode:mode})
    }
    await a.api('/api/mesh/check',{machine_id:to_id})
    await b.api('/api/schedules/create',{title:'local fruit',prompt:'local fruit',delay_seconds:3600})
    await b.api('/api/agents/spawn',{name:'local',harness:'claude',task:'local work'})
    const state = () => b.api('/api/workspace')
    const local = s => s.subagents.find(n => n.handle==='local')
    assert.ok(await until(async()=> local(await state())?.status==='running'),'local worker')
    const r = await a.api('/api/mesh/delegate',{environment_id:to_id,project_id:'garden',remote_project_id:'grove',
      name:'remote',task:'start-orchard',harness:'claude',permission_mode:mode})
    assert.equal(r.status_code,200)
    assert.ok(await until(async()=>{
      const s = await state()
      return s.is_running && s.active_prompt.includes('run-orchard') && s.queue.some(q=>q.prompt.includes('queue-orchard')) &&
        local(s).message_queue.length && s.schedules.some(t=>t.title==='remote fruit' && t.status==='active')
    }),'remote agent started workspace turn, queues and schedule')
    if (cut==='lower') await b.api('/api/mesh/link',{from_id,to_id,access:'Read-only'})
    else if (cut==='unlink') await b.api('/api/mesh/unlink',{from_id,to_id})
    else await b.api('/api/mesh/revoke',{machine_id:from_id})
    await sleep(1800)
    const s = await state()
    const active = (snap,title) => snap.schedules.some(t=>t.title===title && t.status==='active')
    const left = [active(s,'remote fruit'),s.is_running,s.queue.some(q=>q.prompt.includes('queue-orchard')),!!local(s).message_queue.length]
    assert.ok(active(s,'local fruit') && local(s).status==='running','owner work survives')
    assert.ok(s.a2ui_jsonl.includes('originating machine lost Full access. Cancelled work'),'owner sees cancellation reason')
    await b.stop()
    await b.start()
    await sleep(11000)
    const after = await state()
    assert.ok(active(after,'local fruit'),'owner schedule restored')
    assert.ok(!existsSync(join(b.home,'fired')),'cancelled schedule did not execute')
    left.push(active(after,'remote fruit'),after.queue.some(q=>q.prompt.includes('queue-orchard')))
    assert.deepEqual(left,[false,false,false,false,false,false],cut+' left remote work behind')
    console.log('ok: '+cut+' removed remote work, owner work survived and cancellation persisted')
  } finally { await stop() }
}
