// The same font, baseline, clip and ink as the text on the page. Only the small
// canvas containing the current phase needs to change between incoming messages.
import { FACE_PHASE, getFaceFont, paintRun } from './render.js'

const MEDIUM = 21

export function createActivityPulse(under, over) {
  const tiles = []
  let raf = 0

  function paint(now) {
    const { exports, handle } = window.__fleshWasm
    const rgb = exports.flesh_phase_rgb(handle, now % 1450 / 1450)
    for (const { ctx, el, run, scale, left, top } of tiles) {
      ctx.resetTransform()
      ctx.clearRect(0, 0, el.width, el.height)
      ctx.setTransform(scale, 0, 0, scale, -left, -top)
      run.ink = `rgba(${rgb >> 16},${rgb >> 8 & 255},${rgb & 255},${run.alpha})`
      paintRun(ctx, run, scale)
    }
  }

  function tick(now) {
    raf = 0
    if (!tiles.length || document.hidden) return
    paint(now)
    raf = requestAnimationFrame(tick)
  }

  function trim(n) {
    while (tiles.length > n) tiles.pop().el.remove()
    if (!n && raf) { cancelAnimationFrame(raf); raf = 0 }
  }

  return {
    sync(runs, scale, uiScale, width, height) {
      let n = 0
      for (const r of runs) {
        if (r.face !== FACE_PHASE) continue
        const [x, y, w, h] = r.bounds
        const clipped = x || y || w || h
        const top = Math.floor(r.y * scale)
        const bottom = Math.ceil((r.y + r.h) * scale)
        if (r.y >= height || bottom <= 0 || r.x >= width || r.x + r.w <= 0 ||
            (clipped && (r.y >= y + h || r.y + r.h <= y || r.x >= x + w || r.x + r.w <= x))) continue
        if (!tiles[n]) {
          const el = document.createElement('canvas')
          el.style.cssText = 'position:absolute;top:0;left:0;pointer-events:none'
          tiles.push({ el, ctx: el.getContext('2d') })
        }
        const tile = tiles[n++], { el, ctx } = tile
        const layer = r.overlay ? over : under
        if (el.parentNode !== layer) layer.appendChild(el)
        // The browser's font can extend beyond Blood's estimated width.
        ctx.font = getFaceFont(MEDIUM, r.size)
        const left = Math.max(0, Math.floor(r.x * scale))
        const right = Math.ceil(Math.min(width, clipped ? x + w : width, r.x + Math.max(r.w, ctx.measureText(r.text).width + 1)) * scale)
        const dpr = scale / uiScale
        if (el.width !== right - left) el.width = right - left
        if (el.height !== bottom - top) el.height = bottom - top
        el.style.width = `${el.width / dpr}px`
        el.style.height = `${el.height / dpr}px`
        el.style.transform = `translate(${left / dpr}px,${top / dpr}px)`
        Object.assign(tile, { scale, left, top, run: { ...r, face: MEDIUM } })
      }
      trim(n)
      if (n && !document.hidden) {
        paint(performance.now())
        if (!raf) raf = requestAnimationFrame(tick)
      }
    },
    destroy: () => trim(0),
  }
}
