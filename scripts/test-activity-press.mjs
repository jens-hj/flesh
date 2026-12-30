// node scripts/test-activity-press.mjs chromium|firefox|webkit [surface.wasm]
import { readFileSync } from 'node:fs'
import { openRealPage, sleep } from './real-page.mjs'

async function setUp(fixture) {
  await import('/ui-web/host.js')
  while (!window.__fleshRedraw) {
    const error = document.querySelector('#error')?.textContent
    if (error) throw Error(error)
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  const { exports: e, handle: h } = window.__fleshWasm
  const send = (name, data) => {
    const bytes = new TextEncoder().encode(JSON.stringify(data)), p = e.blood_alloc(bytes.length, 16)
    new Uint8Array(e.memory.buffer, p, bytes.length).set(bytes)
    e[name](h, p, bytes.length)
    e.blood_free(p, bytes.length)
    window.__fleshRedraw()
  }
  const { mount } = await import('/ui-web/embeds/component.js')
  const board = document.createElement('div')
  board.className = 'flesh-embed'
  board.style.cssText = 'left:42%;top:20%;width:55%;height:80%'
  document.getElementById('embeds').append(board)
  window.ready = true
  window.leaks = 0
  window.beside = y => { board.style.top = (y - 80) + 'px' }
  mount(board, {
    descriptor: { props: { name: 'board', hash: 'board', project: 'demo', action: true, inputs: {} } },
    apiFetch: url => url.startsWith('/api/components/code') ? Response.json({
      hash: 'board', paused: false, style: '', script: 'flesh.render(() => html`<button style="width:100%;height:44px" data-press>Board</button><p>Nothing here</p>`)',
    }) : Promise.resolve(Response.json({})),
    emit: () => window.leaks++, bubble: () => window.leaks++,
  })
  window.workspace = frame => {
    board.hidden = !frame
    const bytes = new TextEncoder().encode('chat_ws'), p = e.blood_alloc(bytes.length, 16)
    new Uint8Array(e.memory.buffer, p, bytes.length).set(bytes)
    e.flesh_radial_commit(h, p, bytes.length)
    window.__fleshRedraw()
    e.blood_free(p, bytes.length)
  }
  window.hold = pointerType => {
    const { x, y } = window.bar()
    const target = document.elementFromPoint(x, y)
    const fire = type => target.dispatchEvent(new PointerEvent(type, {
      pointerType, pointerId: 7, isPrimary: true, clientX: x, clientY: y, button: 0, bubbles: true, cancelable: true,
    }))
    fire('pointerdown')
    window.release = () => fire('pointerup')
  }
  window.raw = () => {
    const p = e.blood_alloc(4096, 16)
    const n = e.flesh_resume_point(h, p, 4096)
    const text = new TextDecoder().decode(new Uint8Array(e.memory.buffer, p, n))
    e.blood_free(p, 4096)
    return JSON.parse(text).raw_chat
  }
  window.endRun = () => send('flesh_apply_snapshot', { ...fixture, schedules: [], user_prompts: [], is_running: false, queue: [] })
  window.loadBar = (pct, n, phase = 'Thinking') => {
    window.__fleshSetUiScale(pct)
    send('flesh_apply_snapshot', { ...fixture, schedules: [], user_prompts: [], is_running: true,
      active_phase: phase, active_prompt: phase, live_stream_text: '', live_activities: [],
      queue: Array.from({ length: n }, (_, i) => ({...fixture.queue[0], mode: 'queue', id: i + 1})) })
  }
  window.bar = () => {
    const boxes = [...document.querySelectorAll('#access-overlay button')]
    const stop = boxes.find(b => (b.ariaLabel || b.getAttribute('aria-description')) === 'Stop active run')
    if (!stop) return null
    const r = stop.getBoundingClientRect()
    const x = Math.round(innerWidth * .65), y = Math.round(r.y + r.height / 2)
    const hit = y => document.elementFromPoint(x, y)
    const composer = boxes.find(b => b.ariaLabel === 'Attach files' || b.getAttribute('aria-description') === 'Attach files')
    const row = boxes.find(b => /^Select queued message/.test(b.ariaLabel || b.getAttribute('aria-description')))
    const targets = [stop, row, composer].filter(Boolean).map(b => b.getBoundingClientRect())
    return { x, y, covered: hit(y)?.tagName, cursor: getComputedStyle(hit(y)).cursor,
      visible: hit(innerHeight * .35)?.tagName,
      through: targets.some(r => hit(r.y + r.height / 2)?.tagName === 'IFRAME') }
  }
}

async function activityCases({ js, typeAt, call }) {
  const errors = []
  for (let i = 0; !await js("!!document.querySelector('iframe.fcu-frame')"); i++) {
    if (i > 100) throw Error('Component did not load')
    await sleep(100)
  }
  const waitBar = async () => {
    for (let i = 0; i < 40; i++) {
      const b = await js('(__fleshRedraw(), bar())')
      if (b) return b
      await sleep(100)
    }
    throw Error('Activity bar missing, raw=' + await js('raw()'))
  }
  for (const pct of [100, 150]) for (const n of [0, 1, 3]) {
    await js(`loadBar(${pct},${n})`)
    await sleep(600)
    const b = await waitBar()
    if (!b || b.visible !== 'IFRAME' || b.through || b.cursor !== 'pointer') errors.push({ pct, n, b })
  }
  // A real button immediately above the tray must stay usable.
  const old = await waitBar()
  await js('endRun()')
  await sleep(1100)
  if (!await js(`document.elementFromPoint(${old.x}, ${old.y}).tagName === 'IFRAME'`)) errors.push('Closed tray still intercepts input')
  await js('loadBar(150, 3)')
  await sleep(650)
  const at = await waitBar()
  await js(`beside(${at.y})`)
  await sleep(350)
  await typeAt(at.x, at.y - 58, '')
  await sleep(350)
  if (await js('leaks') !== 1) errors.push('Adjacent component button missed')
  await js('leaks = 0')
  if (call) {
    const mouse = (type, x, y, buttons) => call('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 })
    await js(`beside(${at.y - 35})`)
    for (const y of [at.y, at.y - 45]) {
      await mouse('mousePressed', at.x, y, 1)
      await mouse('mouseMoved', at.x + 70, y - 60, 1)
      await mouse('mouseReleased', at.x + 70, y - 60, 0)
      if (await js('raw()')) errors.push('Drag opened chat')
    }
  }
  await js("document.querySelector('iframe.fcu-frame').closest('.flesh-embed').style.top = '20%'")
  if (call) {
    const { x, y } = await js(`(() => {
      const row = document.querySelector('[aria-label="Select all queued messages"]').getBoundingClientRect()
      return { x: Math.round(row.x + row.width / 2), y: Math.round(row.y + row.height / 2) }
    })()`)
    await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    await sleep(800)
    if (!await js("document.querySelector('.flesh-tip')?.offsetWidth > 0")) errors.push('Missing queue tooltip')
    const row = await js(`(() => {
      const r = document.querySelector('[aria-label^="Select queued message"]').getBoundingClientRect()
      return { x: Math.round(innerWidth * .65), y: Math.round(r.y + r.height / 2) }
    })()`)
    const right = type => call('Input.dispatchMouseEvent', { type, ...row, button: 'right', clickCount: 1 })
    await right('mousePressed')
    await sleep(350)
    if (!await js(`document.querySelector('.flesh-radial-root')?.offsetWidth > 0 &&
        document.elementFromPoint(innerWidth * .65, innerHeight * .35).tagName !== 'IFRAME'`)) errors.push('Queue menu over frame')
    await right('mouseReleased')
    await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 10, y: 10 })
    await sleep(350)
  }
  for (const frame of [false, true]) for (const device of ['mouse', 'touch']) {
    await js(`workspace(${frame}), loadBar(150, 1)`)
    await sleep(600)
    const { x, y } = await waitBar()
    if (await js('raw()')) throw Error('Workspace did not open')
    const pointer = async down => {
      if (!call) return js(down ? `hold('${device}')` : 'release()')
      if (device === 'mouse') return call('Input.dispatchMouseEvent', {
        type: down ? 'mousePressed' : 'mouseReleased', x, y, button: 'left', clickCount: 1,
      })
      if (down) await call('Emulation.setTouchEmulationEnabled', { enabled: true })
      await call('Input.dispatchTouchEvent', { type: down ? 'touchStart' : 'touchEnd', touchPoints: down ? [{ x, y }] : [] })
    }
    if (call) await call('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: 10 })
    await pointer(true)
    await js("loadBar(150, 3, 'Running command')")
    await sleep(350)
    await pointer(false)
    await sleep(250)
    if (!await js('raw()')) errors.push({ frame, device, lost: true })
  }
  if (await js('leaks')) errors.push('Component received input')
  if (errors.length) throw Error(JSON.stringify(errors))
}

const browser = process.argv[2] || 'chromium'
const data = JSON.parse(readFileSync(new URL('fixtures/corners.json', import.meta.url)))
const page = await openRealPage({ browser, wasm: process.argv[3], setUp, data })
try {
  await activityCases(page)
  console.log(`ok: activity presses and component hit testing in ${browser}`)
} finally { await page.close() }
