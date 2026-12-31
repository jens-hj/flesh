#!/usr/bin/env node
// Reproduces and guards against the v0.3.3 locked chat input (shield over .flesh-md-area +
// hidden #access-overlay input focus hijack). Composition, undo and paste in editor.js stay as they are.
// Usage:
//   node scripts/test-input-stuck.mjs              # headless unit tests only
//   node scripts/test-input-stuck.mjs webkit|firefox|brave [wasm] # headless + the real page at 150%
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { EDIT_OP } from '../apps/web/ui-web/abi.js'
import { bindEditor } from '../apps/web/ui-web/editor.js'
import { openRealPage, sleep } from './real-page.mjs'

// ---------------------------------------------------------------------------
// Part 1: Headless editor.js composition / undo / paste / readOnly
// ---------------------------------------------------------------------------
function makeFakeInput(initial = '') {
  const b = {
    tagName: 'INPUT',
    type: 'text',
    value: initial,
    readOnly: false,
    disabled: false,
    selectionStart: initial.length,
    selectionEnd: initial.length,
    selectionDirection: 'forward',
    setSelectionRange(a, z, dir = 'forward') {
      this.selectionStart = a
      this.selectionEnd = z
      this.selectionDirection = dir
    },
  }
  return b
}

function runEditorUnitTests() {
  const prevDoc = globalThis.document
  const doc = { activeElement: null }
  globalThis.document = doc
  try {
    // Real composition (dead key / CJK / emoji), undo, paste, readOnly stay intact
    {
      const b = makeFakeInput('')
      doc.activeElement = b
      const ops = []
      let bloodVal = '', bloodRev = 0n
      const sync = bindEditor(b, 5n, (id, op, a, z, text, rev) => {
        ops.push({ op, a, z, text })
        if (op === EDIT_OP.undo) return true
        if (rev !== bloodRev) return false
        const enc = new TextEncoder(), dec = new TextDecoder()
        const bytes = enc.encode(bloodVal)
        const ins = enc.encode(text)
        const next = new Uint8Array(a + ins.length + (bytes.length - z))
        next.set(bytes.subarray(0, a), 0)
        next.set(ins, a)
        next.set(bytes.subarray(z), a + ins.length)
        bloodVal = dec.decode(next)
        bloodRev += 1n
        const n = next.length
        sync({ value: bloodVal }, { focus: 5n, focusRev: bloodRev, selection: [n, n] })
        return true
      })
      sync({ value: '' }, { focus: 5n, focusRev: 0n, selection: [0, 0] })
      // Real dead-key composition: ´ -> é (must NOT commit preedit ´ before compositionend!)
      b.oncompositionstart()
      b.value = '´'
      b.onbeforeinput({ isComposing: true, inputType: 'insertCompositionText', data: '´', cancelable: false, preventDefault() {} })
      b.oninput({ isComposing: true, inputType: 'insertCompositionText', data: '´' })
      assert.equal(ops.length, 0, 'preedit must not commit mid-composition')
      assert.equal(b.isComposing(), true)
      b.value = 'é'
      b.oninput({ isComposing: true, inputType: 'insertCompositionText', data: 'é' })
      assert.equal(ops.length, 0, 'still composing until compositionend')
      b.oncompositionend()
      assert.equal(bloodVal, 'é', 'committed composition must land once')
      assert.equal(ops.length, 1)
      assert.equal(ops[0].op, EDIT_OP.commit)

      // Paste
      let pastePrevented = false
      b.onpaste({ clipboardData: { getData: () => ' 你好😀' }, preventDefault() { pastePrevented = true } })
      assert.equal(pastePrevented, true)
      assert.equal(bloodVal, 'é 你好😀')

      // Undo shortcut
      let undoPrevented = false
      b.onkeydown({ isComposing: false, altKey: false, ctrlKey: true, metaKey: false, shiftKey: false, key: 'z', preventDefault() { undoPrevented = true } })
      assert.equal(undoPrevented, true)
      assert.equal(ops.at(-1).op, EDIT_OP.undo)

      // ReadOnly blocks edits and reverts native mutation
      b.readOnly = true
      b.value = 'tampered'
      b.oninput({ isComposing: false, inputType: 'insertText', data: 'x' })
      assert.equal(b.value, 'é 你好😀', 'readOnly field must revert native mutation')
    }
  } finally {
    globalThis.document = prevDoc
  }
  console.log('ok: editor.js composition, undo, paste, readOnly unit checks passed')
}

// ---------------------------------------------------------------------------
// Part 2: The real page at 150% scale, in WebKitGTK, Firefox or Brave
// ---------------------------------------------------------------------------
async function setUpWeb(snapshot) {
  await import('/ui-web/host.js')
  while (!window.__fleshRedraw) await new Promise(r => setTimeout(r, 20))
  const { exports: e, handle } = window.__fleshWasm
  const enc = new TextEncoder(), dec = new TextDecoder()
  const push = (fn, str) => {
    const b = enc.encode(str), p = e.blood_alloc(b.length, 16) >>> 0
    new Uint8Array(e.memory.buffer, p, b.length).set(b)
    const r = e[fn](handle, p, b.length)
    e.blood_free(p, b.length)
    return r
  }
  const read = fn => {
    const cap = 65536, p = e.blood_alloc(cap, 16) >>> 0
    const n = e[fn](handle, p, cap) >>> 0
    const s = n ? dec.decode(new Uint8Array(e.memory.buffer, p, Math.min(n, cap))) : ''
    e.blood_free(p, cap)
    return s
  }
  push('flesh_apply_snapshot', JSON.stringify(snapshot))
  window.__fleshRedraw()
  window.__push = push
  window.__readPrompt = () => read('flesh_get_prompt')
  window.__popOutbound = () => {
    const out = []
    for (;;) {
      const m = read('flesh_pop_outbound')
      if (!m) break
      out.push(JSON.parse(m))
    }
    return out
  }
  window.__composerInfo = () => {
    const ta = document.querySelector('.flesh-md-area')
    const r = ta?.getBoundingClientRect()
    const hit = r ? document.elementFromPoint(r.x + 40, r.y + r.height / 2) : null
    const ae = document.activeElement
    const hi = [...document.querySelectorAll('#access input, #access-overlay input')]
      .find(i => /^(Ask|Steer) |^The queued message\b/.test(i.ariaLabel || ''))
    return {
      rect: r ? [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] : null,
      hitTag: hit?.tagName ?? null,
      hitClass: hit?.className ?? null,
      hitCursor: hit ? getComputedStyle(hit).cursor : null,
      activeTag: ae?.tagName ?? null,
      activeClass: ae?.className ?? null,
      activeParent: ae?.parentElement?.id ?? null,
      hiddenDisabled: hi?.disabled ?? null,
      taValue: ta?.value ?? null,
      taSel: ta ? [ta.selectionStart, ta.selectionEnd] : null,
      bloodPrompt: window.__readPrompt(),
    }
  }
  window.ready = true
}

async function runBrowserTests(browser, wasmPath) {
  const snapshot = JSON.parse(readFileSync(new URL('fixtures/corners.json', import.meta.url), 'utf8'))
  const components = [
    { id: 'root', component: 'Column', children: ['demo'] },
    { id: 'demo', component: 'Custom', props: { name: 'sample' }, height: 330 },
  ]
  snapshot.a2ui_jsonl = snapshot.a2ui_jsonl.split('\n').map(line => {
    const msg = JSON.parse(line)
    if (msg.updateComponents?.surfaceId === 'workspace') msg.updateComponents.components = components
    return JSON.stringify(msg)
  }).join('\n')
  Object.assign(snapshot, {
    is_running: true,
    active_phase: 'Working',
    active_provider_id: 'claude',
    queue: [],
    schedules: [],
    components: [{ owner: 'alpha', name: 'sample', version: 1, description: '', inputs: [], height: 330, hash: 'h' }],
  })
  const routes = { '/api/components/code': { hash: 'h', script: 'flesh.render(() => html(["<button>demo</button>"]))', style: '', paused: false } }

  const page = await openRealPage({
    browser,
    wasm: wasmPath,
    setUp: setUpWeb,
    data: snapshot,
    routes,
    width: 1200,
    height: 800,
    monitor: 1.5,
  })
  try {
    for (let i = 0; i < 80 && !await page.js('document.querySelectorAll(".flesh-embed").length > 0'); i++) await sleep(100)
    await sleep(300)

    // Case 1: Workspace tab with an active embed (exact v0.3.3 trigger)
    const before = await page.js('window.__composerInfo()')
    assert.equal(before.hitTag, 'TEXTAREA', `composer covered by ${before.hitTag}.${before.hitClass} instead of TEXTAREA`)
    assert.equal(before.hitClass, 'flesh-md-area')
    assert.equal(before.hiddenDisabled, true, 'hidden composer proxy input must be disabled')
    const [x, y, , h] = before.rect
    const cx = x + 40, cy = Math.round(y + h / 2)

    await page.typeAt(cx, cy, 'OK hello')
    await sleep(120)
    const afterType = await page.js('window.__composerInfo()')
    assert.equal(afterType.activeClass, 'flesh-md-area', `focus hijacked to ${afterType.activeTag}#${afterType.activeParent}`)
    assert.equal(afterType.taValue, 'OK hello', `textarea got "${afterType.taValue}"`)
    assert.equal(afterType.bloodPrompt, 'OK hello', `Blood got "${afterType.bloodPrompt}"`)

    // Send with Enter, then keep typing
    await page.typeAt(cx, cy, '\uE007')
    await sleep(120)
    const rpcs = await page.js('window.__popOutbound()')
    const sent = rpcs.find(r => r.endpoint === '/api/agent/prompt')
    assert.ok(sent, 'Enter did not submit prompt')
    assert.equal(JSON.parse(sent.body_json).prompt, 'OK hello', 'truncated prompt was sent')

    await page.typeAt(cx, cy, 'next message')
    await sleep(120)
    const afterSecond = await page.js('window.__composerInfo()')
    assert.equal(afterSecond.activeClass, 'flesh-md-area')
    assert.equal(afterSecond.taValue, 'next message')
    assert.equal(afterSecond.bloodPrompt, 'next message')

    // Case 2: Switch to Raw Chat while embed is hidden (grace period) + idle ("Ask anything")
    await page.js(`(()=>{
      const s = ${JSON.stringify({ ...snapshot, is_running: false, active_phase: '' })}
      window.__push('flesh_apply_snapshot', JSON.stringify(s))
      window.__push('flesh_radial_commit', 'glob_raw')
      window.__fleshRedraw()
    })()`)
    await sleep(200)
    const rawInfo = await page.js('window.__composerInfo()')
    assert.equal(rawInfo.hitTag, 'TEXTAREA', `raw chat composer covered by ${rawInfo.hitTag}`)
    assert.equal(rawInfo.hitClass, 'flesh-md-area')
    assert.equal(rawInfo.hiddenDisabled, true)
    const shieldPeInRaw = await page.js(`(() => {
      const s = document.getElementById('surface')
      const ov = document.getElementById('overlay')
      const shield = ov?.previousElementSibling
      return {
        embedHidden: document.querySelector('.flesh-embed')?.style.display === 'none',
        shieldPe: shield?.style.pointerEvents ?? null,
        shieldBeforeWrap: !!(shield && document.querySelector('.flesh-md-wrap') &&
          (shield.compareDocumentPosition(document.querySelector('.flesh-md-wrap')) & Node.DOCUMENT_POSITION_FOLLOWING)),
      }
    })()`)
    assert.equal(shieldPeInRaw.embedHidden, true, 'expected hidden grace-period embed in raw chat')
    assert.equal(shieldPeInRaw.shieldBeforeWrap, true, 'shield must sit below .flesh-md-wrap')
    assert.equal(shieldPeInRaw.shieldPe, 'none', 'hidden embed must not keep shield active in raw chat')
    // Clear and click-type fresh in raw chat
    await page.js(`(()=>{ const ta = document.querySelector('.flesh-md-area'); ta.value = ''; ta.dispatchEvent(new Event('input', { bubbles: true })) })()`)
    const [rx, ry, , rh] = rawInfo.rect
    await page.typeAt(rx + 40, Math.round(ry + rh / 2), 'raw chat works')
    await sleep(120)
    const afterRaw = await page.js('window.__composerInfo()')
    assert.equal(afterRaw.activeClass, 'flesh-md-area')
    assert.equal(afterRaw.taValue, 'raw chat works')
    assert.equal(afterRaw.bloodPrompt, 'raw chat works')

    // Case 3: Switch back to workspace with embed -> verify shield is active above embeds
    //         so overlay chrome does NOT fall through to IFRAME while composer stays clickable
    await page.js(`(()=>{ window.__push('flesh_radial_commit', 'chat_ws'); window.__fleshRedraw() })()`)
    await sleep(250)
    const shieldInWs = await page.js(`(() => {
      const ov = document.getElementById('overlay')
      const shield = ov?.previousElementSibling
      const att = [...document.querySelectorAll('#access-overlay button')].find(b => b.ariaLabel === 'Attach files')
      const r = att?.getBoundingClientRect()
      const el = r ? document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) : null
      return { shieldPe: shield?.style.pointerEvents ?? null, chromeHit: el?.tagName ?? null }
    })()`)
    assert.equal(shieldInWs.shieldPe, 'auto', 'shield must be active while a visible embed is mounted')
    assert.notEqual(shieldInWs.chromeHit, 'IFRAME', 'composer toolbar button fell through to iframe')

    // Case 4: Main-thread stall (250ms) + window blur/focus + Enter while typing
    await page.js(`(()=>{
      const ta = document.querySelector('.flesh-md-area')
      ta.value = ''; ta.dispatchEvent(new Event('input', { bubbles: true }))
      window.__popOutbound()
      let stalled = false
      ta.addEventListener('input', () => {
        if (stalled) return
        stalled = true
        const end = performance.now() + 250
        while (performance.now() < end) {}
      })
      window.dispatchEvent(new Event('blur'))
      window.dispatchEvent(new Event('focus'))
    })()`)
    const wsInfo = await page.js('window.__composerInfo()')
    await page.typeAt(wsInfo.rect[0] + 40, Math.round(wsInfo.rect[1] + wsInfo.rect[3] / 2), 'stalled ok\uE007still typing')
    await sleep(150)
    const afterStall = await page.js('window.__composerInfo()')
    const stallRpcs = await page.js('window.__popOutbound()')
    assert.equal(JSON.parse(stallRpcs.find(r => r.endpoint === '/api/agent/prompt').body_json).prompt, 'stalled ok')
    assert.equal(afterStall.taValue, 'still typing')
    assert.equal(afterStall.bloodPrompt, 'still typing')

    console.log(`ok: composer click/type/send/raw-chat/stall verified in ${browser} at 150%`)
  } finally {
    await page.close()
  }
}

runEditorUnitTests()
if (process.argv[2]) await runBrowserTests(process.argv[2], process.argv[3])
