#!/usr/bin/env node
// node scripts/test-mesh-projects.mjs <daemon> [web root]
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createServer, request } from 'node:http'
import { once } from 'node:events'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { openRig, until } from './drafts-rig.mjs'

const agent = String.raw`#!/usr/bin/env node
const fs = require('node:fs')
if (process.argv.includes('--version')) { console.log('2.1.0 (Claude Code)'); process.exit() }
const out = m => console.log(JSON.stringify({ ...m, session_id: 's1' }))
out({ type: 'system', subtype: 'init', model: 'x', tools: [] })
require('readline').createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line)
  if (m.type !== 'user') return
  out({ ...m, isReplay: true })
  if (fs.existsSync('source') && process.cwd().endsWith('/work')) {
    // Reserve a small turn on the throwaway receiving daemon. No build is run.
    if (!fs.existsSync(process.env.HOME + '/turn-checked')) {
      require('child_process').execFileSync(process.env.FLESH_HEAVY, ['heavy','--gb','1','--','sleep','2'], {timeout:15000})
      fs.writeFileSync(process.env.HOME + '/turn-checked','')
    }
    const git = (...args) => require('child_process').execFileSync('git', ['-c','user.name=Test','-c','user.email=test@localhost',...args])
    fs.writeFileSync('answer', fs.readFileSync('source'))
    git('add','answer')
    git('commit','-qm','done')
  }
  out({ type: 'assistant', message: { id: 'm', role: 'assistant', content: [{ type: 'text', text: 'Done' }] } })
  out({ type: 'result', subtype: 'success', is_error: false, result: 'Done', total_cost_usd: 0, usage: {}, num_turns: 1 })
})
`

const daemon = resolve(process.argv[2]), web = resolve(process.argv[3] || 'apps/web')
const port = 38000 + process.pid % 12000
const { machine, stop } = await openRig({ daemon, web, browser: false, agent })
let old = false, drop = false
const sizes = []
// Change only the capabilities returned by ping, or interrupt one project upload.
const proxy = createServer(async (req, res) => {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const data = Buffer.concat(chunks)
  const upload = req.url === '/api/mesh/handoff/receive' && JSON.parse(data).action === 'project-copy'
  if (upload) sizes.push(JSON.parse(data).git.bundle.length)
  const up = request({ host: '127.0.0.1', port: port+1, path: req.url, method: req.method,
    headers: { ...req.headers, host: '127.0.0.1:' + (port+1), connection: 'close' } }, async r => {
    const bytes = []
    for await (const b of r) bytes.push(b)
    let body = Buffer.concat(bytes)
    if (old && req.url === '/api/mesh/ping') {
      const ping = JSON.parse(body)
      ping.version = '0.2.0'
      ping.caps = ['query_sig','sse','tasks1','handoff1','self_update1']
      body = Buffer.from(JSON.stringify(ping))
    }
    res.writeHead(r.statusCode, { 'Content-Type': 'application/json', 'Content-Length': body.length })
    res.end(body)
  })
  up.on('error', () => res.destroy())
  if (drop && upload) { up.write(data.subarray(0,data.length/2), () => up.destroy()); res.destroy() }
  else up.end(data)
})
try {
  proxy.listen(port+2, '127.0.0.1')
  await once(proxy,'listening')
  const a = await machine('here', port)
  const b = await machine('there', port+1, 'other', 'http://127.0.0.1:' + (port+2))
  const root = join(a.home,'alpha')
  const git = (cwd,...args) => execFileSync('git',['-c','user.name=Test','-c','user.email=test@localhost',...args],{cwd,encoding:'utf8'}).trim()
  const commit = value => {
    writeFileSync(join(root,'source'),value)
    git(root,'add','.')
    git(root,'commit','-qm',value)
    return git(root,'rev-parse','HEAD')
  }
  git(root,'init','-qb','main')
  writeFileSync(join(root,'.gitignore'),'.env\n')
  writeFileSync(join(root,'.env'),'not shared')
  const first = commit('one')
  writeFileSync(join(root,'dirty'),'uncommitted')
  const clash = join(b.home,'clash')
  mkdirSync(clash)
  await b.api('/api/projects/import',{items:[{path:clash,name_override:'alpha'}],activate_first:false})
  const projects = async () => (await b.api('/api/workspace')).projects
  assert.ok((await projects()).some(p => p.name==='alpha' && p.id!=='alpha'), 'same name fixture')
  const joined = await a.api('/api/mesh/join',{uri:(await b.api('/api/mesh/invite',{})).active_invite_uri})
  assert.equal(joined.status_code,200,'pairing')
  const away = (await b.api('/api/mesh/status')).local.machine_id
  const here = (await a.api('/api/mesh/status')).local.machine_id
  const link = async access => {
    await a.api('/api/mesh/link',{from_id:here,to_id:away,access})
    await b.api('/api/mesh/link',{from_id:here,to_id:away,access})
    assert.ok(await until(async () => (await a.api('/api/mesh/status')).links.some(l => l.to_id===away && l.access===access)), access)
    await a.api('/api/mesh/check',{machine_id:away})
  }
  const delegate = (extra={}) => a.api('/api/mesh/delegate',{environment_id:away,project_id:'alpha',task:'commit answer',harness:'claude',...extra})
  await link('Read-only')
  assert.equal((await delegate()).status_code,403)
  old = true
  await link('Full access')
  assert.match((await delegate()).error,/Update FLESH on .* first/)
  old = false
  await link('Full access')
  drop = true
  assert.equal((await delegate()).status_code,502)
  assert.ok(!(await projects()).some(p => p.id==='alpha'))
  drop = false
  const run = async expected => {
    const task = await delegate()
    assert.equal(task.status_code,200,task.error)
    if (expected==='one') {
      assert.ok(await until(async () => (await b.api('/api/workspace')).builds.some(j => j.project==='alpha' && j.gb===1 && j.since>0)), 'remote turn')
      assert.equal((await a.api('/api/workspace')).builds.length,0)
    }
    const result = await until(async () => (await a.api('/api/mesh/tasks')).tasks.find(t => t.id===task.task_id && ['failed','archived'].includes(t.state)),30000)
    assert.ok(result,'agent did not finish')
    const branch = /flesh\/mesh-[a-f0-9-]+/.exec(result.detail)?.[0]
    assert.ok(branch,'result missing branch, task state ' + result.state)
    assert.equal(git(root,'show',branch+':answer'),expected)
    assert.equal(git(root,'branch','--show-current'),'main')
    const n = (await b.api('/api/workspace')).subagents.find(n => n.remote_origin===here && n.worktree_path && readFileSync(join(n.worktree_path,'source'),'utf8')===expected)
    assert.ok(n && n.worktree_path.startsWith(join(b.home,'.flesh/projects/')))
    assert.ok(!existsSync(join(n.worktree_path,'.env')))
    assert.equal(readFileSync(join(n.worktree_path,'dirty'),'utf8'),'uncommitted')
    return n.worktree_path
  }
  const ready = async () => (await a.api('/api/mesh/status')).peers.find(p => p.machine_id===away).projects_ready
  assert.ok(await ready())
  const path = await run('one')
  assert.ok((await a.api('/api/workspace')).notifications.some(n => n.title.startsWith('Setting up alpha on ')))
  const main = (await projects()).find(p => p.id==='alpha').path
  assert.equal(git(main,'rev-parse','HEAD'),first)
  writeFileSync(join(main,'own'),'independent commit')
  git(main,'add','own')
  git(main,'commit','-qm','own')
  const own = git(main,'rev-parse','HEAD')
  writeFileSync(join(main,'source'),'local edits')
  writeFileSync(join(path,'source'),'agent edits')
  const next = commit('two')
  const second = await run('two')
  assert.notEqual(path,second)
  assert.equal(git(root,'rev-parse','HEAD'),next)
  assert.equal(readFileSync(join(path,'source'),'utf8'),'agent edits')
  assert.equal(readFileSync(join(main,'source'),'utf8'),'local edits')
  assert.ok(sizes.at(-1)>0)
  await run('two')
  assert.equal(sizes.at(-1),0)
  assert.equal(git(main,'rev-parse','HEAD'),own)
  const create = await a.api('/mcp',{jsonrpc:'2.0',id:24,method:'tools/call',params:{name:'flesh_thread_create',
    arguments:{environment_id:away, project_id:'alpha',title:'new on other machine'}}})
  assert.equal(create.result?.isError,false)
  const remote = (await b.api('/api/threads?project_id=alpha')).threads.find(t => t.title==='new on other machine')
  assert.ok(remote.worktree_path.startsWith(b.home+'/.flesh/projects/'))
  const extra = await a.api('/api/threads/create',{project_id:'alpha',title:'handoff example'})
  const hand = await a.api('/api/mesh/handoff',{thread_id:extra.thread.id,environment_id:away})
  assert.equal(hand.status_code,200,hand.error)
  assert.equal(readFileSync(join(hand.thread.worktree_path,'dirty'),'utf8'),'uncommitted')
  assert.equal((await delegate({ remote_project_id:'other' })).status_code,200)
  await link('Read-only')
  assert.ok(!await ready())
  console.log('ok: remote build turn, setup notice, threads and handoff, permissions, old capabilities, interrupted setup, same name, isolated copies, updates, preserved edits, returned commits, explicit project')
} finally {
  proxy.closeAllConnections()
  proxy.close()
  await stop()
}
