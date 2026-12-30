// node scripts/test-menu-input.mjs webkit|brave|firefox [surface.wasm]
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { openRealPage, sleep } from './real-page.mjs'

async function setUp(snapshot) {
  const instantiate = WebAssembly.instantiate
  window.picks = []
  WebAssembly.instantiate = async (...args) => {
    const result = await instantiate(...args), wasm = result.instance?.exports
    if (!wasm?.flesh_radial_commit) return result
    const commit = (handle, p, n) => {
      if (window.breakMenu) throw new WebAssembly.RuntimeError('private test marker')
      picks.push(new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, p, n)))
      return wasm.flesh_radial_commit(handle, p, n)
    }
    return { module: result.module, instance: { exports: { ...wasm, flesh_radial_commit: commit } } }
  }
  await import('/ui-web/host.js')
  while (!window.__fleshRedraw) await new Promise(resolve => setTimeout(resolve, 20))
  const { exports: e, handle } = window.__fleshWasm
  const data = new TextEncoder().encode(JSON.stringify(snapshot)), p = e.blood_alloc(data.length, 16)
  new Uint8Array(e.memory.buffer, p, data.length).set(data)
  e.flesh_apply_snapshot(handle, p, data.length)
  e.blood_free(p, data.length)
  window.__fleshRedraw()
  window.card = () => document.querySelector('.fcu-frame')
  window.state = () => [!!e.flesh_is_radial_open(handle), !!card().closest('[inert]')]
  window.closeMenu = () => { e.flesh_radial_commit(handle, 0, 0); window.__fleshRedraw() }
  window.press = (type, x, y, button, pointerType) => document.querySelector('#surface').dispatchEvent(
    new PointerEvent(type, { clientX: x, clientY: y, button, pointerType, pointerId: 7, isPrimary: true, bubbles: true, cancelable: true }))
  window.ready = true
}

const snapshot = JSON.parse(readFileSync(new URL('fixtures/corners.json', import.meta.url)))
const components = [{ id: 'root', component: 'Column', children: ['demo'] },
  { id: 'demo', component: 'Custom', props: { name: 'sample' }, height: 330 }]
snapshot.a2ui_jsonl = snapshot.a2ui_jsonl.split('\n').map(line => {
  const msg = JSON.parse(line)
  if (msg.updateComponents?.surfaceId === 'workspace') msg.updateComponents.components = components
  return JSON.stringify(msg)
}).join('\n')
Object.assign(snapshot, { queue: [], schedules: [], is_running: false, components: [
  { owner: 'alpha', name: 'sample', version: 1, description: '', inputs: [], height: 330, hash: 'h' },
] })
const routes = { '/api/components/code': { hash: 'h', script: 'flesh.render(() => html(["<button>demo</button>"]))', style: '', paused: false } }
const page = await openRealPage({ browser: process.argv[2], wasm: process.argv[3], setUp, data: snapshot, routes })
const { js } = page
try {
  for (let i = 0; i < 100 && !await js('!!card()?.getBoundingClientRect().width'); i++) await sleep(100)
  await sleep(300)
  const [x, y] = await js('(()=>{const r=card().getBoundingClientRect();return [Math.round(r.x+r.width/2),Math.round(r.y+r.height/2)]})()')
  async function open() {
    await page.typeAt(x, y, '', 2)
    for (let i = 0; i < 50 && !await js('state()[0]'); i++) await sleep(60)
    assert.deepEqual(await js('state()'), [true, true])
    assert.equal(await js('document.activeElement === card()'), false, 'Escape must reach the page')
  }
  const pointer = (type, dx = 0, dy = 0, button = 2, kind = 'mouse') => js(`press('${type}',${x+dx},${y+dy},${button},'${kind}')`)
  const closed = async reason => assert.deepEqual(await js('state()'), [false, false], reason)
  await open()
  await js("document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))")
  await closed('Escape')
  await open()
  await js('closeMenu()')
  await js('new Promise(done => requestAnimationFrame(() => done(true)))')
  await closed('redraw')
  await open()
  await js(`(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    delete document.hidden
    document.dispatchEvent(new Event('visibilitychange'))
  })()`)
  await js('new Promise(done => requestAnimationFrame(() => done(true)))')
  await closed('returning to the tab')
  await open()
  await pointer('pointerdown', -65)
  assert.deepEqual(await js('state()'), [true, true], 'keep the frame covered through contextmenu')
  await pointer('pointerup', -65)
  await closed('right click')
  assert.equal(await js('picks.filter(x=>x==="el_like").length'), 1)
  await open()
  await pointer('pointerdown', 280, 0, 0)
  await closed('outside')
  await open()
  await pointer('pointerdown')
  await pointer('lostpointercapture')
  await closed('capture lost')
  await open()
  for (const type of ['pointerdown', 'pointerup']) await pointer(type, 0, 65, 0, 'touch')
  assert.deepEqual(await js('state()'), [true, true], 'Delete must wait for another press')
  assert.equal(await js('picks.includes("el_remove")'), false)
  await js('window.breakMenu=true')
  await pointer('pointerdown', 0, -65, 0, 'touch')
  await sleep(120)
  assert.equal(await js('document.querySelectorAll(".flesh-error-reload").length'), 1)
  assert.equal(await js('!!window.__fleshWasm'), false)
  assert.doesNotMatch(await js('document.querySelector("#error").textContent'), /private test marker/)
  console.log('ok: card menu closes, confirms once and offers Reload after a direct trap')
} finally { await page.close() }
