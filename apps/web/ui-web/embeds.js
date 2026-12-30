// DOM host for `v.surface(...)` slots: keeps one positioned `.flesh-embed` per visible slot.
//
// Mount `container` inside `#surface`, between `#access` and `#overlay`. Right-button pointer events
// and hover then bubble to host.js untouched, so its hold-and-drag radial menu works over embeds.
//
// Renderer modules (./embeds/*.js) export `mount(root, ctx)` and return
//   { update(descriptor), destroy(), resize?(w, h), themeChanged?(), setVisible?(on), focus?(),
//     scroll?({ dx, dy, x, y, kind, event }) -> consumed }
// and may export `fill = true` (sizes itself to the slot, never measured) or `keepAlive = true`
// (stays mounted off-screen for as long as its descriptor exists).

export const EMBED_SLOT_MIN = 0x10000 // lower slots are layout probes (chat scroll 9001-9003, footer 9004-9006, live card 9007, activity bar 9008)
const FOOTER_TOP_SLOT = 9004 // pkg/ui/app.blood, just above the floating composer and trays
const EMBED_SLOT_A2UI_BASE = 0x10010 // framed cards, after the dedicated diff, file and terminal panes
export const FLEET_SLOT = 0xF0001 // owned by fleet.js
export const FEEDBACK_SLOT = 0xF0002 // owned by feedback.js
export const STATUS_MARK_SLOT = 0xF0003 // owned by status_marks.js; every running mark uses it
export const BLEED_SLOT_BASE = 0xF1000 // owned by usage_bleed.js, plus the strength from 1 to 100
export const THUMB_SLOT_BASE = 0xD0000 // owned by attachments.js, plus the attachment's number
export const ZOOM_SLOT_BASE = 0xE0000
const GRACE_MS = 10000
const TOUCH_SLOP = 8
const MEASURE_EPS = 2
const EDITABLE = 'input, textarea, select, [contenteditable="true"]'

const load = file => () => import(`./embeds/${file}.js`)
const RENDERERS = Object.freeze({
  diff: load('diff'), file: load('file'), terminal: load('terminal'), html: load('html'),
  chart: load('chart'), image: load('image'), table: load('table'), component: load('component'),
})
const KIND_ALIASES = Object.freeze({
  diffview: 'diff', filepreview: 'file', htmlframe: 'html', custom: 'component',
})
export const embedKind = kind => {
  const k = String(kind || '').toLowerCase()
  return KIND_ALIASES[k] ?? k
}

export const isEmbedSlot = id => id >= EMBED_SLOT_MIN && id < THUMB_SLOT_BASE
export const isEmbedTarget = node => !!node?.closest?.('.flesh-embed, .flesh-fleet, .flesh-feedback')

const px = v => `${Math.round(v * 100) / 100}px`

/**
 * Pure geometry for one surface: window points -> the CSS strings the element needs.
 * Position and size snap to device pixels so embedded text stays crisp.
 */
export function surfaceStyle(surface, uiScale = 1, dpr = 1, footerTop) {
  const snap = v => Math.round(v * uiScale * dpr) / dpr
  const [x, y, w, h] = surface.rect
  const left = snap(x), top = snap(y)
  // Scrolling a card by a fraction of a pixel must not resize its iframe or change the terminal grid.
  // draw_embed_slot leaves clearance inside the border for rounding. Other surfaces share edges.
  const card = surface.slotId >= EMBED_SLOT_A2UI_BASE && isEmbedSlot(surface.slotId)
  // A fractional viewport can shrink the backing canvas by another pixel at its far edge.
  const fit = v => Math.floor(v * uiScale * dpr + 0.001) / dpr
  const width = Math.max(0, card ? fit(w) : snap(x + w) - left)
  const height = Math.max(0, card ? fit(h) : snap(y + h) - top)
  const [cx, cy, cw, ch] = surface.clip ?? [0, 0, 0, 0]
  let clip = 'none'
  if (cx || cy || cw || ch) { // an all-zero clip means unclipped
    const inset = [
      cy * uiScale - top, left + width - (cx + cw) * uiScale,
      top + height - (cy + ch) * uiScale, cx * uiScale - left,
    ].map(v => Math.max(0, v))
    if (inset.some(v => v > 0.01)) clip = `inset(${inset.map(px).join(' ')})`
  }
  const style = {
    transform: `translate3d(${px(left)}, ${px(top)}, 0)`,
    width: px(width),
    height: px(height),
    'clip-path': clip,
    'border-radius': (surface.radii ?? [0, 0, 0, 0]).map(r => px(Math.max(0, r) * uiScale)).join(' '),
    w: width,
    h: height,
  }
  // The card keeps its full slot. Fit a labelled frame into the part between
  // the scrolling pane's clip and the footer, including after a keyboard resize.
  if (footerTop !== undefined) {
    const start = Math.ceil(Math.max(0, (ch ? cy * uiScale : 0) - top))
    const end = Math.floor(Math.min(height, footerTop - top, ch ? (cy + ch) * uiScale - top : height))
    style['--fcu-top'] = px(start)
    style['--fcu-bottom'] = px(Math.max(0, height - end))
    style['--fcu-display'] = end - start < 24 * uiScale ? 'none' : 'flex'
  }
  return style
}

/** Writes only the properties that differ from `cache`. Never reads layout. */
export function applySurfaceStyle(el, cache, next) {
  let sized = false
  for (const k in next) {
    if (cache[k] === next[k]) continue
    cache[k] = next[k]
    if (k === 'w' || k === 'h') sized = true
    else el.style.setProperty(k, next[k])
  }
  return sized
}

const scrollRoom = (el, dx, dy) => {
  const y = Math.abs(dy) >= Math.abs(dx)
  const at = y ? el.scrollTop : el.scrollLeft
  const max = y ? el.scrollHeight - el.clientHeight : el.scrollWidth - el.clientWidth
  if (max <= 1) return false
  const mode = getComputedStyle(el)[y ? 'overflowY' : 'overflowX']
  if (mode !== 'auto' && mode !== 'scroll') return false
  return (y ? dy : dx) > 0 ? at < max - 1 : at > 1
}
const canScrollWithin = (from, root, dx, dy) => {
  for (let el = from; el && el !== root.parentNode; el = el.parentNode) {
    if (el.nodeType === 1 && scrollRoom(el, dx, dy)) return true
  }
  return false
}

/**
 * @param container      the `#embeds` layer
 * @param onEvent        ({ type, slot, thread_id, surface_id, component_id, ... })
 * @param onMeasured     (slot, h16) natural height in 1/16 window points
 * @param onRightClick   ({ slot, descriptor, clientX, clientY, event }) on `contextmenu`
 * @param onScrollBubble ({ slot, kind: 'wheel'|'touch', phase, dx, dy, clientX, clientY, deltaMode, event })
 *                       scroll the embed could not use. dx/dy are viewport offsets, as in WheelEvent.
 * @param onFrameMenu    ({ clientX, clientY }) a right click inside a frame, whose events never get here
 */
export function createEmbedHost({
  container, onEvent, onMeasured, onRightClick, onScrollBubble, onFrameMenu, apiFetch,
  renderers = RENDERERS, graceMs = GRACE_MS,
}) {
  const slots = new Map() // slot id -> record
  const kept = new Map() // identity -> view state that survives a remount (collapsed files, sort, ...)
  let uiScale = 1, editMode = false, modal = false, destroyed = false
  container.classList.add('flesh-embeds')

  const identity = d => `${embedKind(d.kind)}|${d.thread_id ?? ''}|${d.surface_id ?? ''}|${d.component_id ?? d.slot}`
  const recordAt = node => {
    const el = node?.closest?.('.flesh-embed')
    return el ? slots.get(Number(el.dataset.slot)) : undefined
  }
  const emit = (rec, ev) => {
    const { slot, thread_id, surface_id, component_id } = rec.descriptor
    onEvent?.({ slot, thread_id, surface_id, component_id, ...ev })
  }

  const report = (rec, height) => {
    if (rec.dead || rec.hidden || !(height > 0)) return
    // As in embeds_record_measured, ignore tiny decreases but always make room for growth.
    if (height <= rec.measured && rec.measured - height < MEASURE_EPS) return
    rec.measured = height
    // Round up before converting to sixteenths so fitting a measured card cannot cut off its last row.
    const dpr = globalThis.devicePixelRatio || 1
    const slot = rec.descriptor.slot
    const h16 = slot >= EMBED_SLOT_A2UI_BASE ? Math.ceil(Math.ceil(height * dpr) / dpr / uiScale * 16) : Math.round(height / uiScale * 16)
    onMeasured?.(slot, h16)
  }
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(entries => {
    for (const e of entries) {
      const rec = recordAt(e.target)
      if (rec && !rec.fill) report(rec, e.borderBoxSize?.[0]?.blockSize ?? e.contentRect.height)
    }
  })

  const showError = (rec, message) => {
    rec.body.textContent = ''
    const note = document.createElement('div')
    note.className = 'flesh-embed-note'
    note.textContent = rec.descriptor.props?.text || message
    rec.body.appendChild(note)
  }

  async function mount(rec) {
    const loader = renderers[rec.kind]
    if (!loader) { showError(rec, `Unsupported embed: ${rec.kind || 'unknown'}`); return }
    let mod
    try { mod = await loader() } catch { if (!rec.dead) showError(rec, 'Could not load this view. Reload to try again.'); return }
    if (rec.dead) return
    rec.fill = !!mod.fill
    rec.keepAlive = !!mod.keepAlive
    rec.el.classList.toggle('is-fill', rec.fill)
    const ctx = {
      slot: rec.descriptor.slot, kind: rec.kind, descriptor: rec.descriptor, state: rec.state, apiFetch,
      width: rec.cache.w, height: rec.cache.h,
      get uiScale() { return uiScale }, // CSS pixels in a window point
      emit: ev => emit(rec, ev),
      measured: height => report(rec, height),
      // For frames, which keep their events to themselves
      bubble: info => { if (!rec.dead && !rec.inert) bubble(rec, info) },
      menu: at => { if (!rec.dead && !rec.inert) onFrameMenu?.(at) },
    }
    try {
      rec.view = mod.mount(rec.body, ctx)
      rec.rev = rec.descriptor.rev
    } catch (err) {
      console.error('[flesh] embed failed to mount', rec.kind, err)
      showError(rec, 'This view failed to load.')
      return
    }
    rec.view.setVisible?.(!rec.hidden)
    if (!rec.fill) observer?.observe(rec.body)
  }

  function create(d) {
    const el = document.createElement('div')
    el.className = 'flesh-embed'
    el.dataset.slot = String(d.slot)
    el.dataset.kind = embedKind(d.kind)
    const scroller = document.createElement('div')
    scroller.className = 'flesh-embed-scroll'
    const body = document.createElement('div')
    body.className = 'flesh-embed-body'
    scroller.appendChild(body)
    el.appendChild(scroller)
    const id = identity(d)
    if (!kept.has(id)) kept.set(id, {})
    const rec = {
      el, body, id, kind: embedKind(d.kind), descriptor: d, state: kept.get(id), cache: {}, view: null,
      rev: d.rev, measured: 0, hidden: false, inert: false, timer: null, dead: false, fill: false, keepAlive: false,
    }
    slots.set(d.slot, rec)
    return rec
  }
  function drop(slot) {
    const rec = slots.get(slot)
    if (!rec) return
    slots.delete(slot)
    rec.dead = true
    clearTimeout(rec.timer)
    observer?.unobserve(rec.body)
    try { rec.view?.destroy?.() } catch (err) { console.error('[flesh] embed teardown', err) }
    rec.el.remove()
  }
  function hide(rec, described) {
    if (!rec.hidden) {
      rec.hidden = true
      rec.el.style.setProperty('display', 'none')
      rec.view?.setVisible?.(false)
    }
    const keep = rec.keepAlive && described
    if (keep) { clearTimeout(rec.timer); rec.timer = null }
    else rec.timer ??= setTimeout(() => drop(rec.descriptor.slot), graceMs)
  }
  function show(rec) {
    clearTimeout(rec.timer)
    rec.timer = null
    if (!rec.hidden) return
    rec.hidden = false
    rec.el.style.removeProperty('display')
    rec.view?.setVisible?.(true)
  }

  let lastList = null, byslot = new Map()
  const index = descriptors => {
    if (descriptors instanceof Map) return descriptors
    if (descriptors === lastList) return byslot
    lastList = descriptors
    byslot = new Map((descriptors ?? []).map(d => [d.slot, d]))
    const ids = new Set([...byslot.values()].map(identity))
    for (const id of kept.keys()) if (!ids.has(id)) kept.delete(id)
    return byslot
  }

  /** Call in the same task as canvas paint, right after host.js `sync(frame, ...)`. */
  function sync(frame, scale = 1, { editMode: edit = false, modal: isModal = false, descriptors } = {}) {
    if (destroyed) return
    const rescaled = uiScale !== (scale || 1)
    uiScale = scale || 1
    editMode = !!edit
    modal = !!frame.modal || !!isModal
    const dpr = globalThis.devicePixelRatio || 1
    const known = index(descriptors)
    const footer = frame.surfaces?.find(s => s.slotId === FOOTER_TOP_SLOT)
    const footerTop = footer ? footer.rect[1] * uiScale : Infinity
    const seen = new Set()
    for (const surface of frame.surfaces ?? []) {
      const slot = surface.slotId
      if (!isEmbedSlot(slot)) continue
      const d = known.get(slot)
      if (!d || !surface.visible) continue
      seen.add(slot)
      let rec = slots.get(slot)
      if (rec && rec.id !== identity(d)) { drop(slot); rec = null }
      const fresh = !rec
      if (fresh) rec = create(d)
      show(rec)
      const sized = applySurfaceStyle(rec.el, rec.cache, surfaceStyle(surface, uiScale, dpr, rec.kind === 'component' ? footerTop : undefined))
      const inert = editMode || (modal && !surface.overlay)
      if (inert !== rec.inert) {
        rec.inert = inert
        rec.el.toggleAttribute('inert', inert)
        rec.el.style.setProperty('pointer-events', inert ? 'none' : 'auto')
      }
      if (fresh) {
        container.appendChild(rec.el)
        mount(rec)
        continue
      }
      if (sized || rescaled) rec.view?.resize?.(rec.cache.w, rec.cache.h)
      if (rescaled && rec.view && !rec.fill) { // the same pixels are now another height in window points
        rec.measured = 0
        observer?.unobserve(rec.body)
        observer?.observe(rec.body)
      }
      if (rec.descriptor !== d) {
        rec.descriptor = d
        if (rec.view && rec.rev !== d.rev) { rec.rev = d.rev; rec.view.update?.(d) }
      }
    }
    for (const [slot, rec] of slots) if (!seen.has(slot)) hide(rec, known.has(slot))
  }

  // --- Input contract -------------------------------------------------------------------------
  const cleanups = []
  const listen = (target, type, fn, opts) => {
    target.addEventListener(type, fn, opts)
    cleanups.push(() => target.removeEventListener(type, fn, opts))
  }
  const editable = node => !!node?.closest?.(EDITABLE)

  listen(container, 'pointerdown', e => {
    const rec = recordAt(e.target)
    if (!rec || e.button === 2) return // right button belongs to the radial menu on #surface
    e.stopPropagation()
    emit(rec, { type: 'activate' })
  })
  listen(container, 'dblclick', e => { if (recordAt(e.target)) e.stopPropagation() })
  listen(container, 'contextmenu', e => {
    const rec = recordAt(e.target)
    if (!rec || (editable(e.target) && rec.kind !== 'terminal')) return
    e.preventDefault()
    e.stopPropagation()
    onRightClick?.({ slot: rec.descriptor.slot, descriptor: rec.descriptor, clientX: e.clientX, clientY: e.clientY, event: e })
  })
  // Blood's window-level key handler would swallow printable keys. App shortcuts still get through,
  // except in a terminal, which owns every key.
  const onKey = e => {
    const rec = recordAt(e.target)
    if (!rec) return
    const mod = e.metaKey || e.ctrlKey || e.altKey
    const clipboard = mod && /^[acvxz]$/i.test(e.key ?? '')
    const appKey = (mod && !clipboard) || e.key === 'Escape'
    if (e.defaultPrevented || rec.kind === 'terminal' || !appKey) e.stopPropagation()
  }
  listen(container, 'keydown', onKey)
  listen(container, 'keyup', onKey)
  for (const type of ['paste', 'copy', 'cut', 'input', 'beforeinput']) {
    listen(container, type, e => { if (recordAt(e.target)) e.stopPropagation() })
  }

  const bubble = (rec, info) => onScrollBubble?.({ slot: rec.descriptor.slot, deltaMode: 0, phase: 'move', ...info })
  listen(container, 'wheel', e => {
    const rec = recordAt(e.target)
    if (!rec || e.ctrlKey || e.metaKey) return
    e.stopPropagation()
    if (e.defaultPrevented) return
    const swap = e.shiftKey && !e.deltaX
    const dx = swap ? e.deltaY : e.deltaX, dy = swap ? 0 : e.deltaY
    if (rec.view?.scroll?.({ dx, dy, x: e.clientX, y: e.clientY, kind: 'wheel', event: e })) { e.preventDefault(); return }
    if (canScrollWithin(e.target, rec.el, dx, dy)) return
    e.preventDefault()
    bubble(rec, { kind: 'wheel', dx, dy, clientX: e.clientX, clientY: e.clientY, deltaMode: e.deltaMode, event: e })
  }, { passive: false })

  let touch = null
  listen(container, 'touchstart', e => {
    const rec = recordAt(e.target)
    if (!rec || e.touches.length !== 1) { touch = null; return }
    const t = e.touches[0]
    touch = { rec, target: e.target, x: t.clientX, y: t.clientY, at: e.timeStamp, vx: 0, vy: 0, active: false, bubbled: false }
  }, { passive: true })
  listen(container, 'touchmove', e => {
    if (!touch || e.touches.length !== 1) return
    const t = e.touches[0]
    const dx = touch.x - t.clientX, dy = touch.y - t.clientY
    if (!touch.active && Math.hypot(dx, dy) < TOUCH_SLOP) return
    touch.active = true
    const dt = Math.max(1, e.timeStamp - touch.at)
    Object.assign(touch, { x: t.clientX, y: t.clientY, at: e.timeStamp, vx: dx / dt, vy: dy / dt })
    const at = { clientX: t.clientX, clientY: t.clientY }
    if (touch.rec.view?.scroll?.({ dx, dy, x: at.clientX, y: at.clientY, kind: 'touch', event: e })) {
      if (e.cancelable) e.preventDefault()
      return
    }
    if (canScrollWithin(touch.target, touch.rec.el, dx, dy)) return
    // At an edge native scrolling is idle (overscroll-behavior: contain), so handing off never doubles up.
    if (e.cancelable) e.preventDefault()
    touch.bubbled = true
    bubble(touch.rec, { kind: 'touch', dx, dy, ...at, event: e })
  }, { passive: false })
  const endTouch = e => {
    if (touch?.bubbled) {
      const live = e.type === 'touchend' && e.timeStamp - touch.at < 60
      bubble(touch.rec, {
        kind: 'touch', phase: 'end', dx: 0, dy: 0, clientX: touch.x, clientY: touch.y,
        vx: live ? touch.vx : 0, vy: live ? touch.vy : 0, event: e,
      })
    }
    touch = null
  }
  listen(container, 'touchend', endTouch, { passive: true })
  listen(container, 'touchcancel', endTouch, { passive: true })

  let themeWatch = null
  if (typeof MutationObserver !== 'undefined') {
    themeWatch = new MutationObserver(() => { for (const rec of slots.values()) rec.view?.themeChanged?.() })
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-style'] })
  }

  return {
    sync,
    /** Moves keyboard focus into an embed, e.g. when Blood opens a terminal pane. */
    focus: slot => slots.get(slot)?.view?.focus?.(),
    has: slot => slots.has(slot),
    destroy() {
      destroyed = true
      for (const slot of [...slots.keys()]) drop(slot)
      for (const fn of cleanups.splice(0)) fn()
      observer?.disconnect()
      themeWatch?.disconnect()
      container.classList.remove('flesh-embeds')
    },
  }
}
