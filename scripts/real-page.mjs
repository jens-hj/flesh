// The real page in a real browser, with made-up data and without a daemon.
import { spawn } from 'node:child_process'
import { globSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { guard } from './guard.mjs'

const root = new URL('../apps/web/', import.meta.url)
export const sleep = ms => new Promise(r => setTimeout(r, ms))

/** Opens the page in `webkit` (WebKitGTK, as in the Linux app, on a hidden screen), `firefox`, `brave` or `chromium`, and waits
 *  until `setUp(data)`, which runs in the page, sets `window.ready`. `monitor` is the scale of the screen, `routes` what the
 *  server answers, by path. Returns `js` (runs an expression in the page), `shot` (a picture as base64), `resize` and `close`. */
export async function openRealPage({ browser, wasm: from, setUp, data, routes = {}, width: W = 1500, height: H = 900, monitor = 1 }) {
  const webkit = browser === 'webkit', gecko = browser === 'firefox', wasm = readFileSync(from ?? new URL('surface.wasm', root))
  const page = readFileSync(new URL('index.html', root), 'utf8').split('<script type="module">')[0] +
    `<script>document.documentElement.dataset.theme='dark'</script><script type="module">(${setUp})(${JSON.stringify(data)}).catch(e => { window.failed = String(e) })</script>`
  const types = { js: 'text/javascript', css: 'text/css', woff2: 'font/woff2', svg: 'image/svg+xml', wgsl: 'text/plain' }
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://x')
    if (pathname === '/') return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page)
    if (pathname === '/surface.wasm') return res.writeHead(200, { 'Content-Type': 'application/wasm' }).end(wasm)
    const answer = routes[pathname] // a picture as SVG text, or data
    if (answer) return res.writeHead(200, { 'Content-Type': typeof answer === 'string' ? types.svg : 'application/json' }).end(typeof answer === 'string' ? answer : JSON.stringify(answer))
    let file
    try { if (/^\/(ui-web|fonts)\/[\w./-]+$/.test(pathname)) file = readFileSync(new URL(pathname.slice(1), root)) } catch {}
    res.writeHead(file ? 200 : 404, { 'Content-Type': types[pathname.split('.').pop()] ?? 'text/plain' }).end(file)
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${server.address().port}/`, home = mkdtempSync(join(tmpdir(), 'flesh-real-page-')), end = guard(home)
  const run = (cmd, args, env) => spawn(cmd, args, { stdio: process.env.FLESH_BROWSER_LOG ? 'inherit' : 'ignore', env: { ...process.env, FLESH_RUN_TOKEN: '', HOME: home, FLESH_TEST_DIR: home, ...env } })
  const port = 20000 + Math.floor(Math.random() * 20000)

  // A real click and keystrokes can reach the locked frame even though page scripts cannot.
  const actions = (x, y, text, button = 0) => [
    { type: 'pointer', id: 'm', actions: [{ type: 'pointerMove', x, y, duration: 0 }, { type: 'pointerDown', button }, { type: 'pointerUp', button }] },
    { type: 'key', id: 'k', actions: [...text].flatMap(value => [{ type: 'keyDown', value }, { type: 'keyUp', value }]) },
  ]

  async function openWebKit() {
    const nix = pattern => globSync(`/nix/store/${pattern}`).at(-1)
    const kit = process.env.FLESH_WEBKITGTK || nix('*-webkitgtk-*+abi=6.0/libexec/webkitgtk-6.0/MiniBrowser')?.replace(/\/libexec\/.*/, '')
    if (!kit) throw Error('No WebKitGTK found. Set FLESH_WEBKITGTK to its folder')
    const display = `:${90 + process.pid % 900}`, size = (w, h) => `${Math.round(w * monitor)}x${Math.round(h * monitor)}`
    let wayland, sway
    if (monitor !== 1) {
      // X11 knows whole scales only, so this screen is a hidden Wayland one, which the window fills
      sway = nix('*-sway-1.*/bin/sway') ?? 'sway'
      writeFileSync(join(home, 'sway'), `output HEADLESS-1 resolution ${size(W, H)} scale ${monitor}\ndefault_border none\nxwayland disable\n`)
      run(sway, ['-c', join(home, 'sway')], { XDG_RUNTIME_DIR: home, WLR_BACKENDS: 'headless', WLR_RENDERER: 'pixman', WLR_LIBINPUT_NO_DEVICES: '1', WAYLAND_DISPLAY: undefined, DISPLAY: undefined, SWAYSOCK: join(home, 'sway.sock') })
      for (let i = 0; i < 100 && !(wayland = globSync(join(home, 'wayland-*')).find(f => !f.endsWith('.lock'))); i++) await sleep(100)
      if (!wayland) throw Error('The hidden Wayland screen did not start. This needs sway')
    } else run(nix('*-xorg-server-*/bin/Xvfb') ?? nix('*-xvfb-*/bin/Xvfb') ?? 'Xvfb', [display, '-screen', '0', '1700x2800x24', '-nolisten', 'tcp'])
    await sleep(800)
    run(`${kit}/bin/WebKitWebDriver`, [`--port=${port}`], { XDG_RUNTIME_DIR: home, XDG_DATA_HOME: undefined, XDG_CONFIG_HOME: undefined, XDG_CACHE_HOME: undefined, DISPLAY: wayland ? undefined : display, WAYLAND_DISPLAY: wayland, GDK_BACKEND: wayland ? 'wayland' : 'x11', DBUS_SESSION_BUS_ADDRESS: `unix:path=${home}/none`, GSK_RENDERER: 'cairo', WEBKIT_DISABLE_DMABUF_RENDERER: '1', LIBGL_ALWAYS_SOFTWARE: '1', WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS: '1' })
    let session = ''
    const wd = async (to, data) => {
      const r = await fetch(`http://127.0.0.1:${port}${session}${to}`, { method: data ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' }, body: data && JSON.stringify(data) }), { value } = await r.json()
      if (!r.ok) throw Error(`${value.error} ${value.message}`)
      return value
    }
    for (let i = 0; i < 100; i++) { try { await wd('/status'); break } catch { await sleep(100) } }
    session = `/session/${(await wd('/session', { capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': { binary: `${kit}/libexec/webkitgtk-6.0/MiniBrowser`, args: ['--automation'] } } } })).sessionId}`
    const resize = async (width, height) => {
      if (sway) await new Promise(done => run(sway.replace(/sway$/, 'swaymsg'), ['-s', join(home, 'sway.sock'), `output HEADLESS-1 resolution ${size(width, height)}`], { XDG_RUNTIME_DIR: home }).once('exit', done))
      else await wd('/window/rect', { width, height })
    }
    await resize(W, H)
    await wd('/url', { url })
    return {
      js: async code => {
        const r = await wd('/execute/async', { script: `const done=arguments[0];(async()=>(${code}))().then(v=>done({v}),e=>done({e:String(e)}))`, args: [] })
        if (r.e) throw Error(r.e)
        return r.v
      },
      async typeAt(...args) { for (const a of actions(...args)) await wd('/actions', { actions: [a] }) },
      shot: () => wd('/screenshot'), resize,
    }
  }
  async function openOther() {
    if (gecko) writeFileSync(join(home, 'user.js'), `user_pref('layout.css.devPixelsPerPx', '${monitor}');\n`)
    run(browser, gecko ? ['--headless', '--no-remote', '--profile', home, '--remote-debugging-port', port, 'about:blank']
      : ['--headless=new', '--no-first-run', `--user-data-dir=${home}`, `--window-size=${W},${H}`, `--force-device-scale-factor=${monitor}`, `--remote-debugging-port=${port}`, 'about:blank'])
    const connect = to => new Promise((ok, no) => { const w = new WebSocket(to); w.onopen = () => ok(w); w.onerror = no })
    let ws
    for (let i = 0; i < 200 && !ws; i++) {
      try { ws = await connect(gecko ? `ws://127.0.0.1:${port}/session` : (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page').webSocketDebuggerUrl) } catch { await sleep(100) }
    }
    if (!ws) throw Error(`${browser} did not start`)
    let seq = 0
    const waiting = new Map()
    ws.onmessage = ({ data }) => { const m = JSON.parse(data), w = waiting.get(m.id); waiting.delete(m.id); if (w) m.error ? w[1](Error(m.message ?? m.error.message)) : w[0](m.result) }
    const call = (method, params) => new Promise((ok, no) => {
      const id = ++seq
      const timer = setTimeout(() => { waiting.delete(id); no(Error(`${browser} timed out on ${method}`)) }, 30000)
      waiting.set(id, [v => { clearTimeout(timer); ok(v) }, e => { clearTimeout(timer); no(e) }])
      ws.send(JSON.stringify({ id, method, params }))
    })
    const wrap = code => `(async()=>JSON.stringify((await (${code})) ?? null))()`
    if (!gecko) {
      const resize = (width, height) => call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 0, mobile: false })
      await resize(W, H)
      await call('Page.navigate', { url })
      return { resize, call,
        js: async code => { const r = await call('Runtime.evaluate', { expression: wrap(code), awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description); return JSON.parse(r.result.value) },
        async typeAt(x, y, text, button = 0) {
          await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
          await sleep(100)
          for (const type of ['mousePressed', 'mouseReleased']) await call('Input.dispatchMouseEvent', { type, x, y, button: button === 2 ? 'right' : 'left', clickCount: 1 })
          await sleep(200)
          for (const letter of text) for (const type of ['keyDown', 'keyUp']) {
            // The other two know Enter by its WebDriver letter
            const enter = letter === '\uE007' && { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }
            await call('Input.dispatchKeyEvent', { type, key: letter, text: type === 'keyUp' ? '' : enter ? '\r' : letter, ...enter })
          }
        },
        shot: async () => (await call('Page.captureScreenshot', { format: 'png' })).data,
      }
    }
    await call('session.new', { capabilities: {} })
    const { context } = (await call('browsingContext.getTree', {})).contexts[0]
    // Firefox waits for an exact viewport size. At fractional monitor scales some sizes never arrive.
    const fit = n => Number.isInteger(n * monitor) ? n : Math.round(n / 4) * 4
    const resize = (width, height) => call('browsingContext.setViewport', { context, viewport: { width: fit(width), height: fit(height) } })
    await resize(W, H)
    await call('browsingContext.navigate', { context, url, wait: 'complete' })
    return {
      resize, js: async code => { const r = await call('script.evaluate', { expression: wrap(code), target: { context }, awaitPromise: true }); if (r.exceptionDetails) throw Error(r.exceptionDetails.text); return JSON.parse(r.result.value) },
      async typeAt(...args) { for (const a of actions(...args)) await call('input.performActions', { context, actions: [a] }) },
      shot: async () => (await call('browsingContext.captureScreenshot', { context })).data,
    }
  }
  const close = async () => { await end(); server.close() }
  try {
    const page = await (webkit ? openWebKit() : openOther())
    for (let i = 0; !(await page.js('!!window.ready').catch(() => false)); i++) {
      const failed = await page.js('window.failed ?? ""').catch(() => '')
      if (failed || i > 300) throw Error(failed || 'The page did not start')
      await sleep(50)
    }
    return { ...page, close }
  } catch (e) { await close(); throw e }
}
