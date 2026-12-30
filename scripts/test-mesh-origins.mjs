// A worker agent creates work outside its tree using the actual scoped MCP session.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { openRig, until, sleep } from './drafts-rig.mjs'

const fixture = interval => String.raw`#!/usr/bin/env node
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
  // Read only the newest instruction, even when the harness gets chat history.
  const op = [...text.matchAll(/orchid-(far|main|side|done|late|fire)-(wait|run)/g)].at(-1)
  if (op) {
    const [,step,mode] = op
    const finish = reply => {
      out({type:'assistant',message:{id:'m',role:'assistant',content:[{type:'text',text:reply}]}})
      out({type:'result',subtype:'success',is_error:false,result:reply,num_turns:1})
    }
    if (step==='far') await call('flesh_message_agent',{target:'@workspace',message:'orchid-main-'+mode,mode:'queue'})
    if (step==='main') {
      await call('flesh_spawn_agent',{name:'side',task:'orchid-side-'+mode})
      if (mode==='run') finish('started')
    }
    if (step==='side') finish('orchid-done-'+mode)
    if (step==='done' || step==='late') {
      await call('flesh_schedule_task',{title:step,prompt:'orchid-fire-'+mode,interval_seconds:10})
      if (step==='done') await call('flesh_spawn_agent',{name:'late',task:'orchid-late-'+mode})
    }
    if (step==='fire') require('node:fs').writeFileSync(process.env.HOME+'/fired','yes')
    return
  }
  if (text.includes('resume-orchard')) return
  if (text.includes('start-orchard')) {
    await call('flesh_schedule_task',{title:'remote fruit',prompt:'fire-orchard',interval_seconds:${interval}})
    await call('flesh_message_agent',{target:'@local',message:'wait-orchard',mode:'queue'})
    await call('flesh_message_agent',{target:'@workspace',message:'run-orchard',mode:'queue'})
    await call('flesh_message_agent',{target:'@workspace',message:'queue-orchard',mode:'queue'})
  }
  if (text.includes('run-orchard') && !text.includes('queue-orchard')) {
    await call('flesh_spawn_agent',{name:'branch',task:'grow-branch'})
  }
  if (text.includes('grow-branch')) {
    await call('flesh_schedule_task',{title:'branch fruit',prompt:'fire-orchard',interval_seconds:${interval}})
    await call('flesh_spawn_agent',{name:'bud',task:'grow-bud'})
  }
  if (text.includes('grow-bud')) {
    await call('flesh_schedule_task',{title:'bud fruit',prompt:'fire-orchard',interval_seconds:${interval}})
    require('node:fs').writeFileSync(process.env.HOME+'/bud-ready','yes')
  }
  if (text.includes('fire-orchard')) require('node:fs').writeFileSync(process.env.HOME+'/fired','yes')
})
`
const port = 27000 + process.pid % 9000
const cases = []
for (const cut of ['unlink','revoke']) for (const result of ['run','wait']) cases.push({cut,result,mode:'full-access'})
for (const restart of [false,true]) for (const [cut,mode] of [['lower','full-access'],['unlink','accept-edits'],['revoke','full-access']]) cases.push({cut,mode,restart})
for (const {cut,mode,restart,result} of cases) {
  // Restarting the daemon and starting both workers can take longer than ten seconds.
  const agent = fixture(restart ? 30 : 10)
  const {machine,stop} = await openRig({daemon:resolve(process.argv[2]),web:resolve('apps/web'),agent,browser:false})
  try {
    const a = await machine('here',port,'garden'), b = await machine('there',port+1,'grove')
    assert.equal((await a.api('/api/mesh/join',{uri:(await b.api('/api/mesh/invite',{})).active_invite_uri})).status_code,200)
    const from_id = (await a.api('/api/mesh/status')).local.machine_id
    const to_id = (await b.api('/api/mesh/status')).local.machine_id
    for (const host of [a,b]) {
      await host.api('/api/mesh/link',{from_id,to_id,access:'Full access'})
      assert.equal((await host.api('/api/settings',{permission_mode:mode,interaction_mode:'default',runtime_mode:mode})).status_code,200)
      assert.equal((await host.api('/api/workspace')).settings.permission_mode,mode)
    }
    await a.api('/api/mesh/check',{machine_id:to_id})
    await b.api('/api/schedules/create',{title:'local fruit',prompt:'local fruit',delay_seconds:3600})
    await b.api('/api/agents/spawn',{name:'local',harness:'claude',task:'local work'})
    const state = () => b.api('/api/workspace')
    const local = s => s.subagents.find(n => n.handle==='local')
    assert.ok(await until(async()=> local(await state())?.status==='running'),'local worker')
    const restartWorker = async () => {
      const gone = once(b.proc,'exit')
      b.proc.kill('SIGKILL')
      await gone
      await b.start()
    }
    const withdraw = async () => {
      if (cut==='lower') await b.api('/api/mesh/link',{from_id,to_id,access:'Read-only'})
      else if (cut==='unlink') await b.api('/api/mesh/unlink',{from_id,to_id})
      else await b.api('/api/mesh/revoke',{machine_id:from_id})
    }
    const r = await a.api('/api/mesh/delegate',{environment_id:to_id,project_id:'garden',remote_project_id:'grove',
      name:'remote',task:result?'orchid-far-'+result:'start-orchard',harness:'claude',permission_mode:mode})
    assert.equal(r.status_code,200)
    if (result) {
      await b.api('/api/agents/message',{target:'@local',message:'owner work',mode:'queue'})
      const waiting = s => s.queue.some(q=>q.prompt.includes('orchid-done'))
      const late = s => s.subagents.find(n=>n.handle==='late')
      const own = s => s.schedules.some(t=>t.title==='local fruit' && t.status==='active')
      assert.ok(await until(async()=>{
        const s = await state()
        return result==='wait' ? waiting(s) : late(s)?.status==='running' && s.schedules.length===3
      }),'side result reached the workspace')
      await withdraw()
      const stopped = s => !s.is_running && !waiting(s) && own(s) && (result==='wait' ? !late(s) :
        late(s)?.status==='failed' && s.schedules.filter(t=>t.status==='cancelled' && !t.run_count).length===2)
      assert.ok(await until(async()=>stopped(await state()),4000),'withdrawal stopped result work')
      const owner = local(await state())
      assert.ok(owner.status==='running' && owner.message_queue.some(m=>m.body.includes('owner work')))
      await restartWorker()
      await sleep(11000)
      assert.ok(stopped(await state()) && !existsSync(join(b.home,'fired')),'result work stayed stopped')
      console.log('ok: '+cut+' removed '+result+' result work across restart')
      continue
    }
    assert.ok(await until(async()=>{
      const s = await state()
      return s.is_running && s.active_prompt.includes('run-orchard') && s.queue.some(q=>q.prompt.includes('queue-orchard')) &&
        local(s).message_queue.length && s.schedules.some(t=>t.title==='remote fruit' && t.status==='active')
    }),'remote agent started workspace turn, queues and schedule')
    const active = (snap,title) => snap.schedules.some(t=>t.title===title && t.status==='active')
    const spawned = ['branch','bud']
    const ready = s => spawned.every(name => active(s,name+' fruit'))
    // Wait for the MCP reply (database commit), not just the in-memory snapshot.
    assert.ok(await until(async()=>existsSync(join(b.home,'bud-ready')) && ready(await state())),'main chat spawn and child scheduled work')
    if (restart) {
      await restartWorker()
      assert.ok(ready(await state()),'schedules restored before withdrawal')
      // Start fresh turns on the restored agents so the cut must stop live work.
      for (const name of spawned) await b.api('/api/agents/message',{target:'@'+name,message:'resume-orchard',mode:'queue'})
      assert.ok(await until(async()=> {
        const s = await state()
        return spawned.every(name => s.subagents.some(n=>n.handle===name && n.status==='running'))
      }),'spawned agents running after restart')
    }
    const pending = (await state()).schedules.filter(t => spawned.some(name => t.title===name+' fruit'))
    assert.equal(pending.length,2)
    assert.ok(pending.every(t=>!t.run_count && t.next_run_unix*1000>Date.now()),'child schedule due before withdrawal')
    const lastDue = Math.max(...pending.map(t=>t.next_run_unix*1000))
    await withdraw()
    await sleep(1800)
    const s = await state()
    const stopped = snap => spawned.every(name => snap.subagents.some(n=>n.handle===name &&
      n.status==='failed' && !n.message_queue.length) &&
      snap.schedules.some(t=>t.title===name+' fruit' && t.status==='cancelled' && !t.run_count))
    assert.ok(stopped(s),'the agent spawned through the main chat, its child and their schedules stopped')
    const left = [active(s,'remote fruit'),s.is_running,s.queue.some(q=>q.prompt.includes('queue-orchard')),!!local(s).message_queue.length]
    assert.ok(active(s,'local fruit') && (restart || local(s).status==='running'),'owner work survives')
    assert.ok(s.a2ui_jsonl.includes('originating machine lost Full access. Cancelled work'),'owner sees cancellation reason')
    await b.stop()
    await b.start()
    // Check past both original deadlines even when the restart was fast.
    await sleep(Math.max(11000,lastDue+2000-Date.now()))
    const after = await state()
    assert.ok(stopped(after),'spawned work stayed stopped after restart')
    assert.ok(active(after,'local fruit'),'owner schedule restored')
    assert.ok(!existsSync(join(b.home,'fired')),'cancelled schedule did not execute')
    left.push(active(after,'remote fruit'),after.queue.some(q=>q.prompt.includes('queue-orchard')))
    assert.deepEqual(left,[false,false,false,false,false,false],cut+' left remote work behind')
    console.log('ok: '+cut+(restart?' after restart':'')+' removed remote work, owner work survived and cancellation persisted')
  } finally { await stop() }
}
