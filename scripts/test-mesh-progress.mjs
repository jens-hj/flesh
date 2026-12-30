// node scripts/test-mesh-progress.mjs <daemon> [web root]
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { resolve } from 'node:path'
import { openRig, until, sleep } from './drafts-rig.mjs'

const agent = String.raw`#!/usr/bin/env node
if (process.argv.includes('--version')) { console.log('2.1.0 (Claude Code)'); process.exit() }
const out = m => console.log(JSON.stringify({ ...m, session_id: 'sample' }))
out({ type: 'system', subtype: 'init', model: 'x', tools: [] })
require('readline').createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line)
  if (m.type !== 'user') return
  out({ ...m, isReplay: true })
  out({ type: 'assistant', message: { id: 'm', role: 'assistant', content: [
    { type: 'text', text: 'Checking the orchard' },
    { type: 'tool_use', id: 'step', name: 'Bash', input: { command: 'ls orchard-private', description: 'Inspect trees' } },
  ] } })
})
`

const daemon = resolve(process.argv[2]), web = resolve(process.argv[3] || 'apps/web')
const port = 34000 + process.pid % 12000
const { machine, stop } = await openRig({ daemon, web, browser: false, agent })
const frames = [], polls = []
let quiet = false, old = false
// Observe only the size and changed fields. A lost poll must not block a terminal event.
const proxy = createServer(async (req, res) => {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const data = Buffer.concat(chunks)
  const progress = req.url === '/api/mesh/task/control' && JSON.parse(data).action === 'progress'
  if (progress) {
    polls.push(Date.now())
    if (quiet) return res.destroy()
  }
  const up = request({ host: '127.0.0.1', port: port+1, path: req.url, method: req.method,
    headers: { ...req.headers, host: '127.0.0.1:' + (port+1), connection: 'close' } }, async r => {
    const bytes = []
    for await (const b of r) bytes.push(b)
    let body = Buffer.concat(bytes)
    if (old && req.url === '/api/mesh/ping') {
      const ping = JSON.parse(body)
      ping.caps = ping.caps.filter(c => c !== 'task_progress1')
      body = Buffer.from(JSON.stringify(ping))
    }
    if (progress && r.statusCode === 200) {
      const item = JSON.parse(body)
      assert.ok(!body.toString().includes('orchard-private'), 'command stayed local')
      frames.push({ size: body.length, steps: item.steps?.length || 0 })
    }
    res.writeHead(r.statusCode, { 'Content-Type': 'application/json', 'Content-Length': body.length })
    res.end(body)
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
  const link = async access => {
    for (const host of [a,b]) await host.api('/api/mesh/link',{from_id:here,to_id:away,access})
    await a.api('/api/mesh/check',{machine_id:away})
  }
  await link('Full access')
  let started = await a.api('/api/mesh/delegate',{environment_id:away,project_id:'garden',remote_project_id:'grove',
    task:'check a tree',harness:'claude',name:'gardener'})
  assert.equal(started.status_code,200,'delegate')
  const snapshot = async () => (await a.api('/api/bootstrap')).snapshot.subagents.find(n => n.id===started.agent_id)
  const tool = async name => {
    const r = await a.api('/mcp',{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:{target:started.agent_id}}})
    const data = JSON.parse(r.result.content[0].text)
    return Array.isArray(data) ? data.find(n => n.id===started.agent_id) : data
  }
  const live = n => !!(n?.active_phase && n.live_activities.some(i => i.kind==='command' && i.title.includes('Inspect trees') && !i.detail) &&
    n.live_stream_text.includes('orchard') && n.logs.length && n.started_unix && n.news_unix && !n.news_note)
  assert.ok(await until(async () => live(await snapshot())), 'live bootstrap')
  for (const name of ['flesh_read_agent','flesh_list_agents']) assert.ok(live(await tool(name)),name)
  assert.ok(await until(() => frames.some(f => f.size<200 && !f.steps)),'small unchanged heartbeat')
  assert.ok(frames.every(f => f.size<=65536) && polls.every((t,i) => !i || t-polls[i-1]>=2900),'size and rate')
  console.log('ok: bootstrap, both tools, live command, text, logs, heartbeat and limits')
  quiet = true
  assert.ok(await until(async () => (await snapshot()).news_note.startsWith('No news'),22000),'quiet')
  assert.equal((await tool('flesh_read_agent')).status,'unknown')
  quiet = false
  assert.ok(await until(async () => live(await snapshot())), 'reconnected')
  old = true
  await a.api('/api/mesh/check',{machine_id:away})
  assert.ok(await until(async () => (await snapshot()).news_note.includes('too old')), 'legacy worker')
  assert.equal((await tool('flesh_read_agent')).status,'running','last worker status')
  old = false
  await link('Full access')
  assert.ok(await until(async () => live(await snapshot())), 'upgraded')
  // First revoke only at the worker, even if the origin still believes it has access.
  await b.api('/api/mesh/link',{from_id:here,to_id:away,access:'Read-only'})
  assert.ok(await until(async () => (await snapshot()).status==='failed'), 'worker stops the task')
  await link('Read-only')
  const count = frames.length
  await sleep(3500)
  assert.equal(frames.length,count,'no deliveries after downgrade')
  await link('Full access')
  assert.equal((await snapshot()).status,'failed','restoring access does not restart the task')
  started = await a.api('/api/mesh/delegate',{environment_id:away,project_id:'garden',remote_project_id:'grove',
    task:'check a second tree',harness:'claude',name:'second'})
  assert.equal(started.status_code,200,'second delegate')
  assert.ok(await until(async () => live(await snapshot())), 'restored access')
  console.log('ok: quiet link, reconnect, old capabilities and downgrade')
  await a.stop()
  await a.start()
  assert.ok(await until(async () => live(await snapshot())), 'origin restart')
  // A hard stop cannot send a final reply. Recovery must report the interrupted turn.
  const gone = once(b.proc,'exit')
  b.proc.kill('SIGKILL')
  await gone
  await b.start()
  assert.ok(await until(async () => (await snapshot()).status==='failed'), 'worker restart')
  const ended = polls.length
  await sleep(3500)
  assert.equal(polls.length,ended,'finished tasks are free')
  console.log('ok: both restarts and no polling after failure')
} finally {
  proxy.close()
  proxy.closeAllConnections()
  await stop()
}
