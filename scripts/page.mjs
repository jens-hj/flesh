import './quiet-exit.mjs'
import { EV, QUAD, QUAD_CLIP_INDEX, QUAD_OVERLAY, STRIDE } from '../apps/web/ui-web/abi.js'

const half = v => {
  const e = (v >> 10) & 31, m = v & 1023
  return (v >> 15 ? -1 : 1) * (e === 0 ? m * 2 ** -24 : e === 31 ? Infinity : (1 + m / 1024) * 2 ** (e - 15))
}

/** Rounded boxes with a visible fill or border. Radii are cut to half the box, as they are when drawn. `clip` is the area
 *  that shows, or null, `alpha` how solid the fill is,
 *  `overlay` whether it floats above the page. */
export function boxes({ quads, count, clips }) {
  const view = a => new DataView(a.buffer, a.byteOffset, a.byteLength), d = view(quads), table = view(clips), out = []
  for (let i = 0; i < count; i++) {
    const p = i * STRIDE.quad, f = o => d.getFloat32(p + o, true), h = o => half(d.getUint16(p + o, true))
    if (d.getUint32(p + QUAD.kind, true) !== 0) continue
    const [x, y, w, hgt] = [0, 4, 8, 12].map(o => f(QUAD.rect + o)), top = Math.min(w, hgt) / 2
    const seen = h(QUAD.fill + 6) > 0.02 || h(QUAD.border) > 0
    const flags = d.getUint32(p + QUAD.flags, true)
    const area = [0, 4, 8, 12].map(o => flags & QUAD_CLIP_INDEX ? table.getFloat32((flags >>> 16) * STRIDE.clip + o, true) : f(QUAD.clip + o))
    if (w >= 8 && hgt >= 8 && seen) out.push({ i, x, y, w, h: hgt, clip: area.some(v => v) ? area : null, alpha: h(QUAD.fill + 6), overlay: !!(flags & QUAD_OVERLAY), r: [0, 2, 4, 6].map(o => Math.min(h(QUAD.radii + o), top)) })
  }
  return out
}

/** The first control with this text, or whose text matches this pattern. */
export const control = (frame, name) => frame.controls.find(c => name instanceof RegExp ? name.test(c.name || c.value) : c.name === name || c.value === name)

/** What the page learns about its own machine, which it needs before chats have drafts. */
export const MESH = { local: { machine_id: 'm1', hostname: 'desk', endpoint: '', fingerprint: '', pubkey_b64: '' }, local_enabled: true, active_machine_id: 'm1', peers: [], links: [], active_invite_uri: '', active_invite_expires_in_s: 0 }

const RIGHT = 1 << 16 // the right button in an event's modifiers

/** Opens FLESH without a browser: sends it events and data, and returns what it draws. */
export async function openPage(wasm, width, height) {
  globalThis.window = globalThis.window ?? {}
  const { openWindow } = await import('../apps/web/ui-web/window.js')
  const ui = await openWindow(wasm, width, height, true)
  const { exports: e, handle } = window.__fleshWasm
  let now = 0
  const text = v => new TextEncoder().encode(typeof v === 'string' ? v : JSON.stringify(v))
  const page = {
    send(name, value) {
      const bytes = text(value), ptr = e.blood_alloc(Math.max(bytes.length, 1), 16) >>> 0
      new Uint8Array(e.memory.buffer, ptr, bytes.length).set(bytes)
      const got = e[name](handle, ptr, bytes.length)
      e.blood_free(ptr, Math.max(bytes.length, 1))
      return got
    },
    draw() {
      for (let k = 0; k < 40; k++) { e.flesh_tick_fx(handle, 40); now += 40 }
      return ui.step(now += 16, EV.resize, 0, width * 16, height * 16)
    },
    /** Lets `ms` pass and draws one frame. `draw` waits until everything has settled. */
    frame(ms = 16) { e.flesh_tick_fx(handle, ms); return ui.step(now += ms, EV.resize, 0, width * 16, height * 16) },
    /** Presses `left` px to the left of the first control with this text; icons and rows carry no text themselves. */
    press(name, left = 0) {
      const c = control(page.draw(), name)
      if (!c) throw Error(`No button "${name}"`)
      page.tap(c.rect[0] + c.rect[2] / 2 - left, c.rect[1] + c.rect[3] / 2)
    },
    /** Rests the pointer on a control: some buttons only have a box then. */
    hover(name) {
      const c = control(page.draw(), name)
      if (!c) throw Error(`No button "${name}"`)
      ui.step(now += 16, EV.move, 0, Math.round((c.rect[0] + c.rect[2] / 2) * 16), Math.round((c.rect[1] + c.rect[3] / 2) * 16))
    },
    tap(...at) {
      const [x, y] = at.map(v => Math.round(v * 16))
      page.draw()
      ui.step(now += 16, EV.move, 0, x, y); ui.step(now += 16, EV.down, 0, x, y); ui.step(now += 16, EV.up, 0, x, y)
    },
    /** One event in window points, and the frame it leads to. */
    event: (kind, mods, ...at) => ui.step(now += 16, kind, mods, ...at.map(v => Math.round(v * 16))),
    /** One event as it is, without a place. */
    raw: (kind, ...rest) => ui.step(now += 16, kind, ...rest),
    exports: e,
    handle,
    /** Reads what an export writes into a buffer. */
    read(name) {
      const cap = 65536, ptr = e.blood_alloc(cap, 16) >>> 0, n = e[name](handle, ptr, cap) >>> 0
      const got = new TextDecoder().decode(new Uint8Array(e.memory.buffer, ptr, n))
      e.blood_free(ptr, cap)
      return got
    },
    /** Presses the right button, picks `action` from the menu that opens or nothing, and returns the menu or null. */
    menuAt(x, y, action = '') {
      page.event(EV.move, 0, x, y); page.event(EV.down, RIGHT, x, y)
      const menu = JSON.parse(page.read('flesh_get_radial_state') || 'null')
      page.send('flesh_radial_commit', action); page.event(EV.up, RIGHT, x, y)
      return menu
    },
    motion: on => e.flesh_set_motion(handle, on),
    close: () => ui.close(),
  }
  ui.step(0, EV.resize, 0, width * 16, height * 16)
  return page
}
