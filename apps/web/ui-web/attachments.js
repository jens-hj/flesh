// Pictures of the images attached in the composer: a thumbnail in each chip, and one image shown large, which grows out
// of its thumbnail while the composer makes room. Blood owns the layout and the clicks; this only draws into its slots.
import { THUMB_SLOT_BASE, ZOOM_SLOT_BASE } from './embeds.js'

/** Corner of a thumbnail, as in the chip that `flesh_attachment_chip` draws; `scripts/test-corners.mjs` compares them. */
export const THUMB_RADIUS = 15
const ZOOM_RADIUS = 16
const KEEP_MS = 10000
const MIN_ZOOM = 48

/** Height for the large image: its own size, unless the composer is narrower or the window too low. */
export function zoomHeight(naturalW, naturalH, width, maxH) {
  if (!(naturalW > 0 && naturalH > 0 && width > 0)) return 0
  return Math.max(MIN_ZOOM, Math.min(naturalH, width * naturalH / naturalW, maxH))
}

/** The picture's place inside its slot, `[x, y, w, h]`: whole, at the left edge. */
export function fitRect([x, y, w, h], naturalW, naturalH) {
  const k = Math.min(w / naturalW, h / naturalH)
  return [x, y, naturalW * k, naturalH * k]
}

export const mixRect = (from, to, e) => from.map((v, i) => v + (to[i] - v) * e)

/**
 * @param container layer above the composer. It takes no clicks.
 * @param onHeight  (h16) height the large image needs, in 1/16 window points
 */
export function createAttachmentImages({ container, apiFetch, onHeight, win = window }) {
  const doc = container.ownerDocument
  const items = new Map() // attachment number -> { url, thumb, large, ... }
  let zoomed = 0, sentHeight = 0, destroyed = false

  const place = (el, [x, y, w, h], radius, scale) => {
    Object.assign(el.style, {
      display: 'block', transform: `translate(${x * scale}px, ${y * scale}px)`,
      width: `${w * scale}px`, height: `${h * scale}px`, borderRadius: `${radius * scale}px`,
    })
  }
  const image = item => {
    const el = doc.createElement('img')
    el.className = 'flesh-attached'
    el.alt = '' // the button underneath has the name
    el.draggable = false
    if (item.url) el.src = item.url
    container.appendChild(el)
    return el
  }
  const drop = (n, item) => {
    items.delete(n)
    clearTimeout(item.timer)
    item.thumb.remove()
    item.large.remove()
    if (item.url) win.URL.revokeObjectURL(item.url)
  }
  const load = async (n, item) => {
    try {
      const res = await apiFetch(`/api/attachments/att-${n}/raw`)
      if (!res.ok) return
      const blob = await res.blob()
      if (destroyed || items.get(n) !== item || !blob.type.startsWith('image/')) return
      item.url = win.URL.createObjectURL(blob)
      item.thumb.src = item.large.src = item.url
    } catch { /* the chip keeps its empty tile */ }
  }
  const get = n => {
    let item = items.get(n)
    if (!item) {
      item = { url: '', timer: 0 }
      item.thumb = image(item)
      item.large = image(item)
      items.set(n, item)
      load(n, item)
    }
    clearTimeout(item.timer)
    item.timer = 0
    return item
  }

  return {
    /** Call in the paint task. `progress` comes from `flesh_zoom_progress`, 0 to 1000. */
    sync(frame, scale, progress) {
      const seen = new Map()
      let zoom = null
      for (const s of frame.surfaces ?? []) {
        if (!s.visible || s.slotId < THUMB_SLOT_BASE || s.slotId >= ZOOM_SLOT_BASE + 0x10000) continue
        if (s.slotId < ZOOM_SLOT_BASE) seen.set(s.slotId - THUMB_SLOT_BASE, s)
        else zoom = { n: s.slotId - ZOOM_SLOT_BASE, rect: s.rect }
      }
      for (const [n, s] of seen) {
        const item = get(n)
        place(item.thumb, item.at = s.rect, THUMB_RADIUS, scale)
        item.thumb.style.borderRadius = `${THUMB_RADIUS * scale}px 0 0 ${THUMB_RADIUS * scale}px`
        item.thumb.style.outline = "none"
      }
      if (zoom) {
        const item = get(zoom.n), { naturalWidth: w, naturalHeight: h } = item.large
        if (zoom.n !== zoomed) { zoomed = zoom.n; sentHeight = 0 }
        if (w > 0 && h > 0) {
          const need = Math.round(zoomHeight(w, h, zoom.rect[2], win.innerHeight / scale * 0.45) * 16)
          if (need !== sentHeight) { sentHeight = need; onHeight(need) }
          const e = progress / 1000
          const full = fitRect([zoom.rect[0], zoom.rect[1], zoom.rect[2], need / 16], w, h)
          place(item.large, mixRect(item.at ?? full, full, e), THUMB_RADIUS + (ZOOM_RADIUS - THUMB_RADIUS) * e, scale)
        }
      } else zoomed = 0
      for (const [n, item] of items) {
        if (!seen.has(n)) item.thumb.style.display = 'none'
        if (n !== zoomed) item.large.style.display = 'none'
        if (!seen.has(n) && n !== zoomed) item.timer ||= setTimeout(() => drop(n, item), KEEP_MS)
      }
    },
    destroy() {
      destroyed = true
      for (const [n, item] of [...items]) drop(n, item)
    },
  }
}
