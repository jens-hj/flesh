// The tooltip of the button under the pointer. Blood says what it reads and where; the page draws it, because the
// composer is a real text field that lies above everything Blood draws, tooltips included.
import { surfaceStyle } from './embeds.js'

const EDGE = 10 // free space to the sides of the window
const GAP = 8 // between the plate and its button
const BELOW = 34 // from the top of the button to a plate under it

/** Where a plate of `w`×`h` goes for a button with its middle at `x` and its top at `y`: above it, else below it, and
 *  always whole inside the window. */
export function placeTooltip(x, y, w, h, winW, winH) {
  const above = y - h - GAP
  const top = above >= GAP ? above : y + BELOW
  return [Math.max(EDGE, Math.min(x - w / 2, winW - w - EDGE)), Math.max(GAP, Math.min(top, winH - h - GAP))]
}

export function createTooltip(surface) {
  const el = document.createElement('div')
  el.className = 'flesh-tip'
  el.setAttribute('aria-hidden', 'true') // the button has the same text as its name
  el.style.display = 'none'
  surface.appendChild(el)
  const decoder = new TextDecoder()
  let shown = ''

  const read = () => {
    const br = window.__fleshWasm
    if (typeof br?.exports?.flesh_get_tooltip !== 'function') return ''
    const cap = 16384, ptr = br.exports.blood_alloc(cap, 16) >>> 0
    if (!ptr) return ''
    try {
      const n = br.exports.flesh_get_tooltip(br.handle, ptr, cap) >>> 0
      return n <= cap ? decoder.decode(new Uint8Array(br.exports.memory.buffer, ptr, n)) : ''
    } finally { br.exports.blood_free(ptr, cap) }
  }
  return {
    /** After every frame. `scale` is the size of the interface, `winW` and `winH` count in its points. */
    sync(scale, winW, winH) {
      const raw = read(), key = raw && [raw, scale, winW, winH].join()
      if (key === shown) return
      shown = key
      if (!raw) { el.style.display = 'none'; return }
      const { text, x, y } = JSON.parse(raw)
      el.textContent = text
      Object.assign(el.style, { display: 'block', maxWidth: `${(winW - 2 * EDGE) * scale}px` })
      const [left, top] = placeTooltip(x, y, el.offsetWidth / scale, el.offsetHeight / scale, winW, winH)
      el.style.transform = surfaceStyle({ rect: [left, top, 0, 0] }, scale, globalThis.devicePixelRatio || 1).transform
    },
    destroy() { el.remove() },
  }
}
