// One slow worker with three tasks, one healthy worker. Run with a throwaway daemon binary.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { resolve } from 'node:path'
import { openRig, until } from './drafts-rig.mjs'

const daemon = resolve(process.argv[2]), web = resolve(process.argv[3] || 'apps/web')
const port = 42000 + process.pid % 8000
const { machine, stop } = await openRig({ daemon, web, browser: false })
const servers = [], slow = [], fast = []
let stall = false
try {
  const origin = await machine('here', port, 'garden')
  const from_id = (await origin.api('/api/mesh/status')).local.machine_id
  for (const [k, times] of [[1,slow],[2,fast]]) {
    const target = port+k, at = target+2
    const proxy = createServer(async (req,res) => {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = Buffer.concat(chunks)
      if (stall && req.url === '/api/mesh/task/control' && JSON.parse(body).action === 'progress') {
        times.push(Date.now())
        if (times === slow) return // no reply until the client's two-second deadline
      }
      const up = request({ host:'127.0.0.1', port:target, path:req.url, method:req.method,
        headers:{...req.headers,host:'127.0.0.1:'+target,connection:'close'} }, r => {
        res.writeHead(r.statusCode,{'Content-Type':'application/json'})
        r.pipe(res)
      })
      up.on('error', () => res.destroy())
      up.end(body)
    })
    servers.push(proxy)
    proxy.listen(at,'127.0.0.1')
    await once(proxy,'listening')
    const worker = await machine('worker'+k,target,'grove','http://127.0.0.1:'+at)
    const uri = (await worker.api('/api/mesh/invite',{})).active_invite_uri
    assert.equal((await origin.api('/api/mesh/join',{uri})).status_code,200)
    const to_id = (await worker.api('/api/mesh/status')).local.machine_id
    for (const m of [origin,worker]) await m.api('/api/mesh/link',{from_id,to_id,access:'Full access'})
    await origin.api('/api/mesh/check',{machine_id:to_id})
    for (let i=0; i<(k===1 ? 3 : 1); ++i) {
      const r = await origin.api('/api/mesh/delegate',{environment_id:to_id,project_id:'garden',remote_project_id:'grove',
        task:'stay busy',name:'tree'+k+i,harness:'claude'})
      assert.equal(r.status_code,200)
    }
  }
  assert.ok(await until(async () => (await origin.api('/api/agents')).filter(n => n.status==='running' && !n.news_note).length===4,30000))
  stall = true
  assert.ok(await until(() => slow.length>=2 && fast.length,20000),'both peers polled')
  assert.ok(slow[1]-slow[0]>=2900,'skip remaining tasks after one timeout')
  assert.ok(fast.some(t => Math.abs(t-slow[0])<1300),'healthy peer polled alongside slow peer')
  console.log('ok: concurrent peers and a single timeout per machine per round')
} finally {
  for (const s of servers) { s.close(); s.closeAllConnections() }
  await stop()
}
