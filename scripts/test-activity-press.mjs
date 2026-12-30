// Browser regression for the live bar, sharing the drivers in test-live-row.mjs.
export async function activitySetup(fixture, send, e, h) {
  const { mount } = await import('/ui-web/embeds/component.js')
  const board = document.createElement('div')
  board.className = 'flesh-embed'
  board.style.cssText = 'left:42%;top:20%;width:55%;height:80%'
  document.getElementById('embeds').append(board)
  window.leaks = 0
  mount(board, {
    descriptor: { props: { name: 'board', hash: 'board', project: 'demo', action: true, inputs: {} } },
    apiFetch: url => url.startsWith('/api/components/code') ? Response.json({
      hash: 'board', paused: false, style: '', script: 'flesh.render(() => html`<p>Nothing here</p>`)',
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

export async function activityCases(js, sleep, call) {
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
