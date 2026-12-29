// Real daemons on throwaway folders and ports, and devices that use them: each device is a browser profile of its own.
import { spawn } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const sleep = ms => new Promise(r => setTimeout(r, ms))
/** Waits until `f` returns something true, and returns that, or the last value after `ms`. */
export async function until(f, ms = 15000) {
  let got
  for (const end = Date.now() + ms; ;) {
    got = await f()
    if (got || Date.now() > end) return got
    await sleep(60)
  }
}

// Stands in for Claude Code. It writes down each message and answers it; "stay busy" takes until the file `go` exists.
const AGENT = `#!/usr/bin/env node
const fs = require('fs'), home = process.env.HOME
if (process.argv.includes('--version')) { console.log('2.1.0 (Claude Code)'); process.exit() }
const out = d => console.log(JSON.stringify({ ...d, session_id: 's1' }))
out({ type: 'system', subtype: 'init', model: 'x', tools: [] })
const answer = async m => {
  const text = m.message.content.map(c => c.text ?? '').join('')
  out({ ...m, isReplay: true })
  fs.appendFileSync(home + '/turns', JSON.stringify(text) + '\\n')
  if (text.includes('stay busy')) while (!fs.existsSync(home + '/go')) await new Promise(r => setTimeout(r, 100))
  out({ type: 'assistant', message: { id: 'm', role: 'assistant', content: [{ type: 'text', text: 'Got it.' }] } })
  out({ type: 'result', subtype: 'success', is_error: false, result: 'Got it.', total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, num_turns: 1 })
}
let last = Promise.resolve()
require('readline').createInterface({ input: process.stdin }).on('line', l => {
  try { const m = JSON.parse(l); if (m.type === 'user') last = last.then(() => answer(m)) } catch {}
})
`

export async function openRig({ daemon, web, browser = process.env.BROWSER_BIN ?? 'brave', port = 18940, agent = AGENT }) {
  const root = mkdtempSync(join(tmpdir(), 'flesh-drafts-')), procs = [], env = { ...process.env }
  delete env.FLESH_RUN_TOKEN
  let ws
  const stop = async () => {
    ws?.close()
    // The browser is often started by a script, so the whole group has to go
    const end = signal => { for (const p of procs) try { process.kill(-p.pid, signal) } catch { /* gone already */ } }
    end('SIGTERM')
    await sleep(500)
    end('SIGKILL')
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
  process.once('SIGINT', () => stop().then(() => process.exit(1)))
  process.once('SIGTERM', () => stop().then(() => process.exit(1)))

  async function machine(name, at) {
    const home = join(root, name), url = `http://127.0.0.1:${at}`
    mkdirSync(join(home, 'alpha'), { recursive: true }); mkdirSync(join(home, 'bin'))
    writeFileSync(join(home, 'alpha/README.md'), 'x')
    writeFileSync(join(home, 'bin/claude'), agent); chmodSync(join(home, 'bin/claude'), 0o755)
    const m = {
      home, url,
      async start() {
        const log = openSync(join(home, 'log'), 'a'), run = () => spawn(daemon, ['--port', String(at), '--web-root', web, '--endpoint', url, join(home, 'alpha')], {
          cwd: home, detached: true, stdio: ['ignore', log, log], env: { HOME: home, PATH: `${join(home, 'bin')}:${process.env.PATH}`, XDG_RUNTIME_DIR: home },
        })
        // The system can hold on to the port for a moment after a restart
        for (let i = 0; i < 40; i++) {
          procs.push(m.proc = run())
          await sleep(400)
          if (m.proc.exitCode === null) break
        }
        if (!await until(() => fetch(`${url}/api/health`).then(r => r.status > 0, () => false), 15000)) throw Error(`${name} did not start: ${readFileSync(join(home, 'log'), 'utf8').slice(-400)}`)
        m.owner = readFileSync(join(home, '.config/flesh/mesh/owner.header'), 'utf8').trim().split(': ')[1].replace(/^Bearer\s+/i, '')
      },
      async stop() { const gone = new Promise(r => m.proc.once('exit', r)); m.proc.kill(); await Promise.race([gone, sleep(5000)]); m.proc.kill('SIGKILL'); await gone },
      /** Asks the daemon as its owner. */
      async api(path, body) {
        const r = await fetch(url + path, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${m.owner}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })
        const text = await r.text()
        try { return Object.assign(JSON.parse(text), { status_code: r.status }) } catch { return { text, status_code: r.status } }
      },
      turns() { try { return readFileSync(join(home, 'turns'), 'utf8').trim().split('\n').map(l => JSON.parse(l)) } catch { return [] } },
    }
    await m.start()
    return m
  }

  // One browser for all devices
  const b = spawn(browser, ['--headless=new', `--user-data-dir=${join(root, 'browser')}`, `--remote-debugging-port=${port + 50}`, '--no-first-run', '--hide-scrollbars', '--disable-gpu', 'about:blank'], { detached: true, stdio: 'ignore', env })
  procs.push(b)
  const address = await until(() => fetch(`http://127.0.0.1:${port + 50}/json/version`).then(r => r.json()).then(j => j.webSocketDebuggerUrl, () => ''), 20000)
  if (!address) { await stop(); throw Error(`${browser} did not start; set BROWSER_BIN to a Chromium`) }
  ws = new WebSocket(address)
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no })
  let id = 0
  const wait = new Map()
  ws.onmessage = e => { const d = JSON.parse(e.data), w = wait.get(d.id); if (!w) return; wait.delete(d.id); d.error ? w[1](Error(d.error.message)) : w[0](d.result) }
  const call = (method, params = {}, sessionId) => new Promise((ok, no) => { wait.set(++id, [ok, no]); ws.send(JSON.stringify({ id, method, params, sessionId })) })

  /** A device on this machine's page. `size` 400 is a phone. */
  async function device(m, { width = 1300, height = 860, scale = 1 } = {}) {
    const { browserContextId } = await call('Target.createBrowserContext')
    const { targetId } = await call('Target.createTarget', { url: 'about:blank', browserContextId })
    const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true })
    const c = (method, params) => call(method, params, sessionId)
    await c('Page.enable')
    await c('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false })
    await c('Emulation.setFocusEmulationEnabled', { enabled: true })
    // Without WebGPU: in software it sometimes never answers, and the page waits for it before it starts
    // Counts saves, and `sessionStorage.block` makes requests fail as "off" (no answer) or with a status
    await c('Page.addScriptToEvaluateOnNewDocument', { source: `if (location.origin !== 'null') {
      delete Navigator.prototype.gpu
      localStorage.setItem('flesh.owner', ${JSON.stringify(m.owner)}); window.saves = []; window.early = 0; let typed = 0; const f = window.fetch
      addEventListener('input', () => { typed = performance.now() }, true)
      window.fetch = async (u, o) => {
        const p = String(u?.url ?? u), b = JSON.parse(sessionStorage.block ?? 'null')
        if (p.includes('/api/drafts/save')) { window.saves.push(o.body); if (performance.now() - typed < 900) window.early++ }
        if (b && p.includes(b.path)) { await new Promise(r => setTimeout(r, b.wait)); if (b.status) return new Response('{"error":"no"}', { status: b.status }); throw new TypeError('offline') }
        return f(u, o)
      } }` })
    const mouse = (type, x, y, more = {}) => c('Input.dispatchMouseEvent', { type, x, y, ...more })
    const d = {
      call: c,
      async js(expression) { const r = await c('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result?.value },
      async open() {
        await c('Page.navigate', { url: m.url + '/' })
        if (!await until(() => d.js(`!!document.querySelector('.flesh-md-area')?.offsetParent && !!window.__fleshWasm`).catch(() => false), 40000)) throw Error(`The page did not open: ${await d.js(`JSON.stringify([location.href, document.readyState, !!window.__fleshWasm, document.getElementById('status')?.textContent, document.getElementById('error')?.textContent, document.querySelector('.flesh-md-area')?.parentElement.style.display])`).catch(e => e.message)}`)
        // Until its machine has answered, the page does not know whose chats it shows
        await until(() => d.js(`window.__fleshDrafts?.openKey() !== '' `))
        await sleep(300)
      },
      text: () => d.js(`document.querySelector('.flesh-md-area').value`),
      caret: () => d.js(`document.querySelector('.flesh-md-area').selectionStart`),
      shows: (want, ms) => until(async () => (want instanceof RegExp ? want.test(await d.text()) : (await d.text()).trim() === want), ms),
      focus: () => d.js(`(()=>{const a=document.querySelector('.flesh-md-area');a.focus();a.setSelectionRange(a.value.length,a.value.length)})()`),
      blur: () => d.js(`document.activeElement?.blur()`),
      async type(s) { await d.focus(); await c('Input.insertText', { text: s }) },
      async key(key, code, modifiers = 0, text) { await c('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: code, modifiers, text }); await c('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code, modifiers }) },
      async clear() { await d.focus(); await d.js(`document.querySelector('.flesh-md-area').select()`); await d.key('Backspace', 8) },
      async send() { await d.focus(); await d.key('Enter', 13, 0, '\r') },
      async queue() { await d.focus(); await d.key('Enter', 13, 2, '\r') },
      block: (path, status = 0, wait = 0) => d.js(path ? `sessionStorage.block=${JSON.stringify(JSON.stringify({ path, status, wait }))}` : `sessionStorage.removeItem('block')`),
      saves: () => d.js('window.saves.length'),
      /** Where a control is: every one has a button for screen readers in the page. */
      find: re => d.js(`(()=>{const says=b=>[b.ariaLabel,b.getAttribute('aria-description'),b.textContent].filter(Boolean).join(' · ');const b=[...document.querySelectorAll('#access button, #access-overlay button')].find(b=>new RegExp(${JSON.stringify(re)}).test(says(b)));if(!b)return null;const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,w:r.width,h:r.height,label:says(b)}})()`),
      async press(re) {
        const at = await until(() => d.find(re), 4000)
        if (!at) throw Error(`No button ${re}. There is: ${await d.js(`[...document.querySelectorAll('#access button')].map(b=>[b.ariaLabel,b.getAttribute('aria-description'),b.textContent].filter(Boolean).join(' · ')).join(' | ')`)}`)
        await mouse('mouseMoved', at.x, at.y); await mouse('mousePressed', at.x, at.y, { button: 'left', clickCount: 1 }); await mouse('mouseReleased', at.x, at.y, { button: 'left', clickCount: 1 })
        await sleep(80)
      },
      move: (x, y) => mouse('mouseMoved', x, y),
      quote: (text, source = 'agent') => d.js(`(()=>{const {exports:e,handle}=window.__fleshWasm,b=new TextEncoder().encode(JSON.stringify({id:'',source:${JSON.stringify(source)},text:${JSON.stringify(text)},context:''})),p=e.blood_alloc(b.length,16)>>>0;new Uint8Array(e.memory.buffer,p,b.length).set(b);e.flesh_add_citation(handle,p,b.length);e.blood_free(p,b.length);window.__fleshRedraw()})()`),
      async attach(file) { const { root: r } = await c('DOM.getDocument'), { nodeId } = await c('DOM.querySelector', { nodeId: r.nodeId, selector: '#attach-input' }); await c('DOM.setFileInputFiles', { files: [file], nodeId }) },
      async shot(file) { writeFileSync(file, Buffer.from((await c('Page.captureScreenshot', { format: 'png' })).data, 'base64')) },
      size: (w, h, s = 1) => c('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: s, mobile: false }),
      copies: () => d.js(`Object.keys(localStorage).filter(k=>k.startsWith('flesh.draft:')).length`),
      /** The device breaks down: nothing on its page runs any more. */
      crash: () => call('Target.disposeBrowserContext', { browserContextId }),
    }
    await d.open()
    return d
  }
  return { root, machine, device, stop, port }
}
