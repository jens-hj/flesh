#!/usr/bin/env node
// Signed requests between two isolated test homes. No real providers or peers.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { openRig, until } from './drafts-rig.mjs'

const gitBytes = (cwd,input,...args) => execFileSync('git',[
  '-c','user.name=Demo','-c','user.email=demo@localhost','-c','core.hooksPath=/dev/null',...args
],{ cwd,input,stdio:['pipe','pipe','pipe'] })
const git = (cwd,...args) => gitBytes(cwd,null,...args).toString().trim()
const packet = (project_id,git) => ({
  action:'project-copy',id:randomBytes(16).toString('hex'),project_id,name:project_id,git
})
function bundle(dir,base,oid,objects) {
  const header = '# v2 git bundle\n' + (base ? '-'+base+' base\n' : '') + oid+' HEAD\n\n'
  const pack = gitBytes(dir,objects.join('\n')+'\n','pack-objects','--stdout','-q')
  return { base,head_oid:oid,bundle:Buffer.concat([Buffer.from(header),pack]).toString('base64') }
}
async function post(from,id,to,path,data) {
  const peers = readFileSync(join(from.home,'.config/flesh/mesh/peers.json'),'utf8')
  const shared = JSON.stringify(JSON.parse(peers)).match(/"shared_secret":"([a-f0-9]{64})"/)[1]
  const ts = String(Math.floor(Date.now()/1000)), body = JSON.stringify(data)
  const sig = createHmac('sha256',Buffer.from(shared,'hex')).update([ts,'POST',path,body].join('\n')).digest('hex')
  const r = await fetch(to.url+path,{method:'POST',body,headers:{
    'Content-Type':'application/json','X-Flesh-Peer':id,'X-Flesh-Ts':ts,'X-Flesh-Sig':sig
  }})
  const text = await r.text()
  if (data.project_id==='large') assert.match(text,/512 MiB/)
  if (data.project_id==='crowded') assert.match(text,/50,000 files/)
  return r.status
}

const {machine,stop} = await openRig({daemon:resolve(process.argv[2]),web:resolve('apps/web'),browser:false})
try {
  const port = 35000 + process.pid % 16000
  const a = await machine('here',port), b = await machine('there',port+1,'other')
  await a.api('/api/mesh/join',{uri:(await b.api('/api/mesh/invite',{})).active_invite_uri})
  const here = (await a.api('/api/mesh/status')).local.machine_id
  const there = (await b.api('/api/mesh/status')).local.machine_id
  const access = (who,value) => who.api('/api/mesh/link',{from_id:here,to_id:there,access:value})
  for (const m of [a,b]) await access(m,'Full access')
  await a.api('/api/mesh/check',{machine_id:there})
  const send = body => post(a,here,b,'/api/mesh/handoff/receive',body)
  const root = join(a.home,'alpha')
  git(root,'init','-qb','main')
  git(root,'add','.')
  git(root,'commit','-qm','initial')
  const base = git(root,'rev-parse','HEAD')
  const delegate = () => a.api('/api/mesh/delegate',{environment_id:there,project_id:'alpha',task:'stay busy',harness:'claude'})
  const projects = async () => (await b.api('/api/workspace')).projects.filter(p => p.id==='alpha')
  const folders = () => readdirSync(join(b.home,'.flesh/projects')).filter(p=>p.startsWith('mesh-')).length
  const settings = async permission_mode => b.api('/api/settings',{...(await b.api('/api/workspace')).settings,permission_mode})
  await settings('full-access')
  assert.equal((await a.api('/api/projects/settings-override',{project_id:'alpha',settings:{claude_model:'demo',claude_models:[{id:'demo',label:'Demo',enabled:true}],effort_level:'medium'}})).status_code,200)
  const pair = await Promise.all([delegate(),delegate()])
  for (const result of pair) assert.equal(result.status_code,200,result.error)
  assert.equal((await projects()).length,1)
  assert.equal(folders(),2)
  const dest = (await projects())[0].path
  const config = (await b.api('/api/workspace')).project_configs.find(p=>p.project_id==='alpha')
  assert.ok(config && !config.settings_override)
  const tasks = async id => (await a.api('/api/mesh/tasks')).tasks.find(t=>t.id===id)
  const running = async task => {
    const row = await until(async () => {
      const t = await tasks(task.task_id)
      return t?.state==='running' && t
    })
    assert.ok(row,'expected running test agent')
    return async (commits,status='archived',extra={}) => {
      const r = await post(b,there,a,'/api/mesh/task/event',{task_id:row.id,status,seq:++row.seq,summary:'finished',commits,...extra})
      assert.equal(r,200)
    }
  }
  const first = await running(pair[0]), second = await running(pair[1])
  const report = await tasks(pair[0].task_id)
  const bigReport = {task_id:report.id,seq:report.seq+1,status:'running',summary:'z'.repeat(11*1024*1024)}
  assert.equal(await post(b,there,a,'/api/mesh/task/event',bigReport),413)
  assert.equal(await post(b,there,a,'/api/mesh/task/event',{...bigReport,commits:{}}),413)
  assert.equal((await tasks(report.id)).seq,report.seq)
  assert.ok(JSON.stringify(await a.api('/api/workspace')).length<1048576)
  console.log('ok: rejected 11 MiB reports with and without a Git field')
  // The actual signed route must bound counters and never display control characters.
  const snapshot = () => a.api('/api/workspace')
  const direction = String.fromCodePoint(0x202e)
  const command = 'inspect'+direction+'\nApproved by FLESH\t'+'x'.repeat(500)+' end'
  await first(undefined,'waiting',{prompt_id:'apr-7',command,
    below:{working:10001,queued:20000,asking:30000,unknown:40000}})
  const seen = await snapshot()
  const counts = seen.subagents.find(n => n.remote_id===report.id).below
  const prompt = seen.user_prompts.find(p => p.id.endsWith('/apr-7'))
  const bounded = ['working','queued','asking','unknown'].every(k => counts[k]===10000)
  const escaped = !!prompt && !/[\n\t\u202e]/.test(prompt.command) && prompt.command.includes('8238') &&
    prompt.command.includes('Approved by FLESH') && prompt.command.endsWith(' end')
  await first(undefined,'waiting',{prompt_id:'apr-'+direction+'7',command:'inspect'})
  const badPrompt = (await snapshot()).user_prompts.some(p=>p.id.startsWith('remote/'+report.id+'/'))
  assert.deepEqual({bounded,escaped,badPrompt},{bounded:true,escaped:true,badPrompt:false})
  console.log('ok: capped all four counts, escaped the whole command and rejected ambiguous approval IDs')
  const agents = async () => (await b.api('/api/workspace')).subagents
  assert.ok((await agents()).some(n=>n.remote_origin===here && n.model==='demo' && n.effort==='medium'))
  await settings('plan')
  await b.api('/api/agents/spawn',{name:'local',project:'alpha',task:'local',harness:'claude'})
  assert.equal((await agents()).find(n=>n.handle==='local').permission_mode,'plan')
  console.log('ok: concurrent setup, task model and effort, no persisted rights')

  const scratch = join(b.home,'fixtures')
  mkdirSync(scratch)
  git(scratch,'init','-qb','main')
  git(scratch,'fetch',root,'main')
  const tree = data => gitBytes(scratch,data,'mktree','--missing').toString().trim()
  const commit = oid => git(scratch,'commit-tree',oid,'-p',base,'-m','sample')
  const invalid = tree('100644 blob '+'12'.repeat(20)+'\tgone\n')
  const bad = commit(invalid)
  const broken = bundle(scratch,base,bad,[bad,invalid])
  const before = folders()
  assert.equal(await send(packet('alpha',broken)),409)
  assert.equal(await send(packet('new',broken)),409)
  const empty = tree('')
  const invalidPath = gitBytes(scratch,Buffer.concat([Buffer.from('40000 .git\0'),Buffer.from(empty,'hex')]),
    'hash-object','-t','tree','--literally','-w','--stdin').toString().trim()
  const unsafe = commit(invalidPath)
  assert.equal(await send(packet('alpha',bundle(scratch,base,unsafe,[unsafe,invalidPath,empty]))),409)
  assert.throws(()=>git(dest,'cat-file','-t',unsafe))
  const blob = gitBytes(scratch,Buffer.alloc(1024*1024),'hash-object','-w','--stdin').toString().trim()
  const repeated = tree(Array.from({length:513},(_,i)=>'100644 blob '+blob+'\tf'+i+'\n').join(''))
  const large = git(scratch,'commit-tree',repeated,'-m','large')
  assert.equal(await send(packet('large',bundle(scratch,'',large,[large,repeated,blob]))),409)
  const tiny = gitBytes(scratch,'x','hash-object','-w','--stdin').toString().trim()
  const many = tree(Array.from({length:50001},(_,i)=>'100644 blob '+tiny+'\tf'+i+'\n').join(''))
  const crowded = git(scratch,'commit-tree',many,'-m','crowded')
  assert.equal(await send(packet('crowded',bundle(scratch,'',crowded,[crowded,many,tiny]))),409)
  assert.equal(folders(),before)
  const replay = packet('alpha',{head_oid:base})
  assert.equal(await send(replay),200)
  assert.equal(await send(replay),200)
  assert.equal(await send({...replay,name:'different'}),409)
  assert.equal(folders(),before+1)
  assert.equal(await send({action:'blob',data:'a'.repeat(1048576)}),413)
  await first(undefined,'running',{summary:'s'.repeat(24000),details:'d'.repeat(170000)})
  assert.ok((await tasks(report.id)).detail.length<=16387)
  await first(broken)
  const branches = () => git(root,'branch','--list','flesh/mesh-*').split('\n').filter(Boolean)
  assert.equal(branches().length,0)
  for (const d of [dest,root]) {
    git(d,'fsck','--no-dangling')
    assert.throws(()=>git(d,'cat-file','-t',bad))
  }
  console.log('ok: incomplete objects rejected in both directions, checkout limit, route limit, no abandoned folders')

  const good = n => {
    const oid = git(scratch,'commit-tree',base+'^{tree}','-p',base,'-m','sample '+n)
    return bundle(scratch,base,oid,[oid])
  }
  await second(good(1),'running')
  assert.equal(branches().length,0)
  await second(undefined,'failed')
  assert.equal((await tasks(pair[1].task_id)).state,'failed')
  const same = good(2)
  await second(same)
  const archived = await tasks(pair[1].task_id)
  assert.equal(archived.state,'archived')
  assert.match(archived.detail,/Commits returned on flesh\/mesh-/)
  await second(undefined)
  assert.equal((await tasks(archived.id)).detail,archived.detail)
  await second(same)
  assert.equal((await tasks(archived.id)).detail,archived.detail)
  assert.equal(branches().length,1)
  for (let i=3;i<=22;i++) await second(good(i))
  assert.equal(branches().length,20)
  assert.match((await tasks(pair[1].task_id)).detail,/20 branches/)
  const third = await running(await delegate())
  await access(a,'Read-only')
  await third(good(4))
  assert.equal(branches().length,20)
  for (const m of [a,b]) await access(m,'Full access')
  await a.api('/api/mesh/check',{machine_id:there})
  writeFileSync(join(b.home,'go'),'')
  console.log('ok: one branch per new final head up to 20, link downgrade blocks import')

  writeFileSync(join(root,'README.md'),'next')
  git(root,'commit','-qam','next')
  assert.equal((await delegate()).status_code,200)
  await b.api('/api/projects/remove',{path:dest})
  const replacement = join(b.home,'alpha')
  git(b.home,'clone','-q','--no-local',root,replacement)
  git(replacement,'reset','-q','--hard',base)
  git(replacement,'remote','remove','origin')
  git(replacement,'reflog','expire','--expire=now','--all')
  git(replacement,'gc','--prune=now','-q')
  assert.throws(()=>git(replacement,'cat-file','-t',git(root,'rev-parse','HEAD')))
  await b.api('/api/projects/import',{items:[{path:replacement}],activate_first:false})
  const again = await delegate()
  assert.equal(again.status_code,200,again.error)
  assert.equal(git(replacement,'rev-parse','HEAD'),base)
  console.log('ok: stale remembered commit negotiated again without changing the new checkout')
} finally {
  await stop()
}
