import { createServer } from 'node:http'
import { readFile, realpath } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mesh, projects } from './fixtures.mjs'

const root = fileURLToPath(new URL('../../apps/web/', import.meta.url))
const types = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.wasm': 'application/wasm', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2',
}

// Bind an ephemeral loopback port per test. There is deliberately no proxy or
// subprocess fallback, even for requests the mock doesn't understand.
export async function mockDaemon(snapshot = projects) {
  const posts = []
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    try {
      const path = new URL(req.url, 'http://localhost').pathname
      if (path.startsWith('/api/')) {
        if (req.method === 'POST') {
          let body = ''
          for await (const chunk of req) body += chunk
          posts.push({ path, body: JSON.parse(body || '{}') })
        }
        res.setHeader('Content-Type', 'application/json')
        if (path === '/api/bootstrap') return res.end(JSON.stringify({
          epoch: 'demo', head_seq: 0, thread_id: 'main/' + snapshot.project_id, claimed: [], snapshot,
        }))
        return res.end(JSON.stringify(path.startsWith('/api/mesh/') ? mesh(1) : snapshot))
      }
      if (path === '/surface.wasm' && process.env.FLESH_TEST_WASM) {
        res.setHeader('Content-Type', types['.wasm'])
        return res.end(await readFile(process.env.FLESH_TEST_WASM))
      }
      const file = await realpath(resolve(root, '.' + (path === '/' ? '/index.html' : path)))
      const mime = types[extname(file)]
      if (!file.startsWith(root) || !mime) throw Error('unsupported asset')
      const bytes = await readFile(file)
      res.setHeader('Content-Type', mime)
      res.end(bytes)
    } catch {
      res.writeHead(404).end()
    }
  })
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok))
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    posts,
    close() {
      server.closeAllConnections()
      server.close()
    },
  }
}
