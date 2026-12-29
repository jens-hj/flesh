#!/usr/bin/env node
// Run with a throwaway daemon and an optional local FLESH branch (default HEAD).
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { openRig, until } from './drafts-rig.mjs'

const agent = String.raw`#!/usr/bin/env node
const fs = require('node:fs')
if (process.argv.includes('--version')) { console.log('2.1.0 (Claude Code)'); process.exit() }
const out = m => console.log(JSON.stringify({ ...m, session_id:'s1' }))
out({type:'system',subtype:'init',model:'x',tools:[]})
require('readline').createInterface({input:process.stdin}).on('line',line=>{
  const m = JSON.parse(line)
  if (m.type!=='user') return
  out({...m,isReplay:true})
  const op = [...JSON.stringify(m.message).matchAll(/fixture-(fail|answer|save[12])/g)].at(-1)?.[1]
  if (op==='fail') {
    out({type:'result',subtype:'error_during_execution',is_error:true,result:'Fixture failed',num_turns:1})
    process.exit(1)
  }
  if (op?.startsWith('save')) {
    const git = (...args) => require('child_process').execFileSync('git',['-c','user.name=Demo','-c','user.email=demo@localhost',...args])
    fs.writeFileSync(op,op)
    git('add',op)
    git('commit','-qm',op)
  }
  out({type:'assistant',message:{id:'m',role:'assistant',content:[{type:'text',text:'Done'}]}})
  out({type:'result',subtype:'success',is_error:false,result:'Done',total_cost_usd:0,usage:{},num_turns:1})
})
`

const git = (cwd,...args) => execFileSync('git',['-c','user.name=Demo','-c','user.email=demo@localhost',
  '-c','core.hooksPath=/dev/null',...args],{cwd,encoding:'utf8'}).trim()
const port = 35000 + process.pid % 16000
const {machine,stop} = await openRig({daemon:resolve(process.argv[2]),web:resolve('apps/web'),browser:false,agent})
try {
  const a = await machine('here',port), b = await machine('there',port+1,'other')
  await a.api('/api/mesh/join',{uri:(await b.api('/api/mesh/invite',{})).active_invite_uri})
  const here = (await a.api('/api/mesh/status')).local.machine_id
  const there = (await b.api('/api/mesh/status')).local.machine_id
  for (const m of [a,b]) await m.api('/api/mesh/link',{from_id:here,to_id:there,access:'Full access'})
  await a.api('/api/mesh/check',{machine_id:there})
  const delegate = args => a.api('/api/mesh/delegate',{environment_id:there,harness:'claude',...args})
  const end = async (id,seq=0) => {
    const row = await until(async ()=>(await a.api('/api/mesh/tasks')).tasks
      .find(t=>t.id===id && t.seq>seq && ['archived','failed'].includes(t.state)),30000)
    assert.ok(row,'final report missing')
    return row
  }

  // This clone belongs to the rig. Nothing from the source worktree or its
  // Git configuration is copied, and the only remote is removed immediately.
  if (!process.argv.includes('--follow-only')) {
    const copy = join(a.home,'sample')
    const ref = process.argv[3] ? ['-b',process.argv[3]] : []
    git(a.home,'clone','-q','--no-local','--single-branch',...ref,process.cwd(),copy)
    git(copy,'remote','remove','origin')
    await a.api('/api/projects/import',{items:[{path:copy}],activate_first:false})
    const project_id = (await a.api('/api/workspace')).projects.find(p=>p.path===copy).id
    for (let n=0;n<65;n++) writeFileSync(join(copy,'untracked-'+n),'local')
    for (const phase of ['initial','incremental']) {
      if (phase==='incremental') {
        for (const number of ['one','two']) {
          writeFileSync(join(copy,'note'),number)
          git(copy,'add','note')
          git(copy,'commit','-qm','sample '+number)
        }
        writeFileSync(join(copy,'note'),'tracked change')
      }
      const result = await delegate({project_id,task:'fixture-answer'})
      assert.equal(result.status_code,200,result.error)
      assert.equal(result.untracked_files_total,65)
      assert.equal(result.untracked_files_left_here.length,50)
      const row = await end(result.task_id)
      assert.equal(row.state,'archived')
      const head = git(copy,'rev-parse','HEAD')
      const w = (await b.api('/api/workspace')).subagents.find(n=>n.worktree_path && git(n.worktree_path,'rev-parse','HEAD')===head)
      assert.ok(w)
      assert.equal(git(w.worktree_path,'rev-list','--count','HEAD'),git(copy,'rev-list','--count','HEAD'))
      assert.equal(git(w.worktree_path,'status','--porcelain'),phase==='initial'?'':'M note')
      console.log('ok: local FLESH clone',phase,'with',git(copy,'rev-list','--count','HEAD'),'commits and 50 of 65 names')
    }
  }

  const root = join(a.home,'alpha')
  git(root,'init','-qb','main')
  git(root,'add','.')
  git(root,'commit','-qm','start')
  for (const task of ['fixture-answer','fixture-fail']) {
    const started = await delegate({project_id:'alpha',task})
    assert.equal(started.status_code,200,started.error)
    let row = await end(started.task_id)
    // The CLI runner archives a failed provider invocation with its error in detail.
    assert.equal(row.state,'archived')
    if (task==='fixture-fail') assert.match(row.detail,/fail|exit|error/i)
    else assert.match(row.detail,/Done/)
    let prev = git(root,'rev-parse','main')
    for (const op of ['save1','save2']) {
      const sent = await delegate({action:'message',task_id:started.task_id,message:'fixture-'+op})
      assert.equal(sent.status_code,200,sent.error)
      row = await end(started.task_id,row.seq)
      assert.equal(row.state,'archived')
      const branch = /flesh\/mesh-[a-f0-9-]+/.exec(row.detail)?.[0]
      assert.ok(branch,'missing branch after '+task+' and '+op)
      assert.equal(git(root,'show',branch+':'+op),op)
      assert.equal(git(root,'rev-parse',branch+'^'),prev)
      prev = git(root,'rev-parse',branch)
    }
    console.log('ok:',task,'then two follow-up commits, each on a new branch')
  }
} finally {
  await stop()
}
