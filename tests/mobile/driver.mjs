import '../../scripts/quiet-exit.mjs'
import { openWindow } from '../../apps/web/ui-web/window.js'
import { EV } from '../../apps/web/ui-web/abi.js'

export const label = c => c.name || c.value
export const center = ({ rect: [x, y, w, h] }) => [x + w / 2, y + h / 2]

// Use the host decoder and its bridge, including ABI version and plane validation.
export async function open(bytes, width, height) {
  const prior = globalThis.window
  globalThis.window = {}
  let ui, bridge
  try {
    ui = await openWindow(bytes, width, height, true)
    bridge = window.__fleshWasm
  } finally {
    if (prior === undefined) delete globalThis.window
    else globalThis.window = prior
  }
  const { exports: wasm, handle } = bridge
  let now = 1000
  const driver = {
    width, height, close: ui.close,
    step(kind, x = 0, y = 0, elapsed = 16) {
      now += elapsed
      return this.frame = ui.step(now, kind, 0, Math.round(x * 16), Math.round(y * 16))
    },
    settle() {
      for (let i = 0; i < 10; i++) wasm.flesh_tick_fx(handle, 50)
      return this.step(EV.tick, 0, 0, 500)
    },
    apply(snapshot, fn = 'flesh_apply_snapshot') {
      const data = new TextEncoder().encode(JSON.stringify(snapshot))
      const ptr = wasm.blood_alloc(data.length, 16)
      try {
        new Uint8Array(wasm.memory.buffer, ptr, data.length).set(data)
        if (!wasm[fn](handle, ptr, data.length)) throw Error('Rejected fixture in ' + fn)
      } finally {
        wasm.blood_free(ptr, data.length)
      }
      return this.settle()
    },
    find(name) {
      return this.frame.controls.find(c => name instanceof RegExp ? name.test(label(c)) : label(c) === name)
    },
    tap(name) {
      const control = this.find(name)
      if (!control) throw Error(`Missing ${name} among ${this.frame.controls.map(label).join(', ')}`)
      return this.tapAt(...center(control))
    },
    tapAt(x, y) {
      this.step(EV.down, x, y)
      this.step(EV.up, x, y)
      return this.settle()
    },
    scroll(x, y, dy) {
      this.step(EV.move, x, y)
      return this.step(EV.scroll, 0, dy, 0)
    },
    drain() {
      // A zero-size read reports the next message's size without consuming it.
      for (let count = 0; ; count++) {
        const size = wasm.flesh_pop_outbound(handle, 0, 0) >>> 0
        if (!size) return count
        if (count >= 1024) throw Error('Mobile fixture outbound queue did not drain')
        const ptr = wasm.blood_alloc(size, 16)
        if (!ptr) throw Error(`Cannot allocate ${size} bytes for outbound message`)
        try {
          const read = wasm.flesh_pop_outbound(handle, ptr, size) >>> 0
          if (read !== size) throw Error(`Expected ${size} outbound bytes, got ${read}`)
        } finally {
          wasm.blood_free(ptr, size)
        }
      }
    },
    cancelAt(x, y) {
      this.step(EV.down, x, y)
      this.step(EV.blur)
    },
    swipe(x, y, dy) {
      this.cancelAt(x, y)
      return this.scroll(x, y, dy)
    },
  }
  driver.step(EV.resize, width, height)
  return driver
}
