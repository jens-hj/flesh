import { EV, A11Y_ACT, ROLE, A11Y_FLAG, CTRL_OVERLAY, EDIT_OP, STRIDE, QUAD, QUAD_KIND, QUAD_OVERLAY, QUAD_CLIP_INDEX, QUAD_FROST, CLIP } from './abi.js'
import { bindEditor } from './editor.js'
import { openWindow } from './window.js'
import { load, renderer, decodeHalf, setFontStacks, forgetTextWidths, textAdvances } from './render.js'
import { createMarkdownPromptOverlay, isPromptControl, isPromptLabel } from './md_editor.js'
import { createTextSelectionOverlay } from './selection.js'
import { createBloodFluid } from './blood_fluid.js'
import { createRadialOverlay } from './radial_overlay.js'
import { createTooltip } from './tooltip.js'
import { createModifierTracker } from './modifiers.js'
import { createEmbedHost, isEmbedTarget, surfaceStyle, applySurfaceStyle } from './embeds.js'
import { createFleetView } from './fleet.js'
import { createFeedbackView } from './feedback.js'
import { createAttachmentImages } from './attachments.js'
import { createActivityPulse } from './activity_pulse.js'
import { createStepTime } from './step_time.js'
import { createStatusMarks } from './status_marks.js'
import { createUsageBleed } from './usage_bleed.js'

// Browsers wrap `setTimeout` delays past signed 32-bit int max to 1 ms.
export const MAX_TIMEOUT_MS = 2_147_483_647

export function clampTimeoutMs(delayMs) {
  if (typeof delayMs !== 'number' || Number.isNaN(delayMs) || delayMs <= 0) return 0
  if (!Number.isFinite(delayMs) || delayMs >= MAX_TIMEOUT_MS) return MAX_TIMEOUT_MS
  return Math.ceil(delayMs)
}

function applyOverlayBoxStyle(el) {
  el.style.position = 'absolute'
  el.style.inset = '0'
  el.style.width = '100%'
  el.style.height = '100%'
  el.style.pointerEvents = 'none'
}

// Mounts `#overlay`, `#overlay-labels`, and `#access-overlay` directly after `#access` so
// opaque overlays paint above base HTML inputs while overlay-owned controls stay visible
// above `#overlay-labels` and `pointer-events: none` keeps uncovered controls interactive.
export function ensureOverlayCanvases(surface, access) {
  const createdIds = []
  const placeAfter = (id, tag, ariaHidden, after) => {
    let c = document.getElementById(id)
    if (!c) {
      c = document.createElement(tag)
      c.id = id
      createdIds.push(id)
    }
    if (ariaHidden) c.setAttribute('aria-hidden', 'true')
    applyOverlayBoxStyle(c)
    const next = after?.parentNode === surface ? after.nextSibling : null
    if (next !== c) {
      if (next) surface.insertBefore(c, next)
      else if (c.parentNode !== surface || c.nextSibling !== null) surface.appendChild(c)
    }
    return c
  }
  const embedsEl = document.getElementById('embeds')
  const overlayAnchor = embedsEl && embedsEl.parentNode === surface ? embedsEl : access
  const overlayBack = placeAfter('overlay', 'canvas', true, overlayAnchor)
  const overlayLabels = placeAfter('overlay-labels', 'canvas', true, overlayBack)
  const accessOverlay = placeAfter('access-overlay', 'div', false, overlayLabels)
  return { overlayBack, overlayLabels, accessOverlay, createdIds }
}

const HOST_STYLE_ID = 'blood-ui-host-style'
const HOST_STYLE_CSS = `@layer blood-ui-host {
  #surface { position: relative; }
  #surface > :is(canvas, #access, #access-overlay),
  :is(#access, #access-overlay) button { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
  :is(#access, #access-overlay) button { margin: 0; background: none; border: 0; padding: 0; color: transparent; border-radius: 6px; }
  :is(#access, #access-overlay) button:focus-visible { outline: 1.5px solid #dee2e7; outline-offset: -5px; border-radius: 12px; }
  :is(#access, #access-overlay) input { position: absolute; top: 0; left: 0; margin: 0; pointer-events: auto; user-select: text; touch-action: auto; background: transparent; border: 0; padding: 0 calc(10px * var(--ui-scale, 1)); font: calc(13px * var(--ui-scale, 1)) system-ui; color: #efeff1; caret-color: #b9d5ff; border-radius: 6px; min-width: 0; box-sizing: border-box; outline: none; }
  :is(#access, #access-overlay):not(.blood-focus) input:focus-visible,
  :is(#access, #access-overlay).no-shapes input:focus-visible { outline: none; }
  @media (forced-colors: none) {
    :is(#access, #access-overlay).blood-focus:not(.no-shapes) button:focus-visible { outline: none; }
  }
  @media (forced-colors: active) {
    :is(#access, #access-overlay) input:focus { outline: 2px solid Highlight; }
  }
  :is(#access, #access-overlay).pointer-focus :is(input, button):focus { outline: none; }
  .blood-ui-sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; pointer-events: none; }
}`
const hostStyleState = new WeakMap()

// Prepends layered fallback CSS for the invisible accessibility mirror so host pages do not need
// to duplicate mirror positioning/hiding rules; both later host @layers and unlayered CSS win.
export function ensureHostStyle() {
  if (typeof document === 'undefined' || !document.head) return () => {}
  const doc = document
  const head = doc.head
  let state = hostStyleState.get(doc)
  if (!state) {
    state = { refs: 0, ownedEl: null }
    hostStyleState.set(doc, state)
  }
  const existingStyle = doc.getElementById(HOST_STYLE_ID)
  if (!existingStyle) {
    const styleEl = doc.createElement('style')
    styleEl.id = HOST_STYLE_ID
    styleEl.textContent = HOST_STYLE_CSS
    head.insertBefore(styleEl, head.firstChild ?? null)
    state.ownedEl = styleEl
  } else if (state.ownedEl && existingStyle !== state.ownedEl) {
    state.ownedEl = null
  }
  state.refs++
  let released = false
  return () => {
    if (released) return
    released = true
    state.refs = Math.max(0, state.refs - 1)
    if (state.refs === 0) {
      if (state.ownedEl && state.ownedEl.isConnected !== false) state.ownedEl.remove()
      state.ownedEl = null
      hostStyleState.delete(doc)
    }
  }
}

function applySrOnlyStyle(el) {
  el.style.position = 'absolute'
  el.style.width = '1px'
  el.style.height = '1px'
  el.style.padding = '0'
  el.style.margin = '-1px'
  el.style.overflow = 'hidden'
  el.style.clipPath = 'inset(50%)'
  el.style.whiteSpace = 'nowrap'
  el.style.border = '0'
  el.style.pointerEvents = 'none'
}

// Pre-mounts polite/assertive live regions as siblings before `surface` (outside `#access` and
// `#access-overlay`) so modal `inert` masking never silences announcements and `surface.children`
// ordering stays unchanged.
export function ensureLiveRegions(surface) {
  const parent = surface?.parentNode
  if (typeof document === 'undefined' || !parent) {
    return { polite: null, assertive: null, createdIds: [] }
  }
  const createdIds = []
  const mount = (id, politeness) => {
    let node = document.getElementById(id)
    let created = false
    if (!node) {
      node = document.createElement('div')
      node.id = id
      applySrOnlyStyle(node)
      createdIds.push(id)
      created = true
    }
    if (node.classList && !node.classList.contains('blood-ui-sr-only')) node.classList.add('blood-ui-sr-only')
    if (node.getAttribute?.('aria-live') == null) node.setAttribute?.('aria-live', politeness)
    if (node.getAttribute?.('aria-atomic') == null) node.setAttribute?.('aria-atomic', 'true')
    if ((created || !node.parentNode) && node.parentNode !== parent) parent.insertBefore(node, surface)
    return node
  }
  try {
    const polite = mount('blood-ui-live-polite', 'polite')
    const assertive = mount('blood-ui-live-assertive', 'assertive')
    return { polite, assertive, createdIds }
  } catch (err) {
    for (const id of createdIds) document.getElementById(id)?.remove()
    throw err
  }
}

// Clears synchronously and writes on a 0 ms timer (not requestAnimationFrame, which suspends in
// hidden tabs) so repeated identical messages re-announce and same-tick messages coalesce.
export function createAnnouncer(politeEl, assertiveEl) {
  let destroyed = false
  const makeSlot = el => ({ el, pending: [], timer: null })
  const politeSlot = makeSlot(politeEl)
  const assertiveSlot = makeSlot(assertiveEl)
  const flush = slot => {
    slot.timer = null
    if (destroyed || !slot.el || !slot.pending.length) { slot.pending.length = 0; return }
    const msg = slot.pending.join('\n')
    slot.pending.length = 0
    slot.el.textContent = msg
  }
  const announce = (text, polite = true) => {
    if (destroyed || typeof text !== 'string') return false
    const cleaned = text.replace(/\u200B+$/g, '')
    if (!cleaned.trim()) return false
    const slot = polite ? politeSlot : assertiveSlot
    if (!slot.el) return false
    slot.pending.push(cleaned)
    if (slot.timer === null) {
      slot.el.textContent = ''
      if (typeof setTimeout === 'function') {
        slot.timer = setTimeout(() => flush(slot), 0)
      } else {
        flush(slot)
      }
    }
    return true
  }
  const destroy = () => {
    destroyed = true
    for (const slot of [politeSlot, assertiveSlot]) {
      if (slot.timer !== null && typeof clearTimeout === 'function') clearTimeout(slot.timer)
      slot.timer = null
      slot.pending.length = 0
    }
  }
  return { announce, destroy }
}

const encoder = new TextEncoder()

const ev = { resize: EV.resize, move: EV.move, down: EV.down, up: EV.up, scroll: EV.scroll, key: EV.key, cancel: EV.blur, access: EV.a11yAction }
const press = A11Y_ACT.press, focus = A11Y_ACT.focus
const el = id => document.getElementById(id)
const setText = (id, text) => { const n = el(id); if (n) n.textContent = text }
const posFinite = v => Number.isFinite(v) && v > 0 ? v : 0
const clampI32 = v => v > 0x7fffffff ? 0x7fffffff : v < -0x80000000 ? -0x80000000 : (Math.round(v) || 0)
const isInputElement = node => !!node && (typeof HTMLInputElement !== 'undefined' ? node instanceof HTMLInputElement : node.tagName === 'INPUT')
const isNativeEditable = node => isInputElement(node) || (!!node && node.tagName === 'TEXTAREA')
const isEditableTarget = node => isInputElement(node) || (!!node && (node.tagName === 'TEXTAREA' || !!node.isContentEditable))
const isTextTarget = node => isEditableTarget(node) || (!!node && node.tagName === 'SELECT')
const INTERACTIVE_SELECTOR = 'a,button,summary,details,input,textarea,select,[contenteditable]:not([contenteditable="false"]),[tabindex]:not([tabindex="-1"])'
const INTERACTIVE_TAGS = new Set(['A', 'BUTTON', 'SUMMARY', 'DETAILS', 'INPUT', 'TEXTAREA', 'SELECT'])
const isInteractiveOutside = node => {
  for (let cur = node; cur; cur = cur.parentNode) {
    if (typeof cur.closest === 'function') return !!cur.closest(INTERACTIVE_SELECTOR)
    if (INTERACTIVE_TAGS.has(cur.tagName) || cur.isContentEditable) return true
    const ce = cur.attrs?.contenteditable
    if (ce !== undefined && ce !== 'false') return true
    const ti = cur.attrs?.tabindex ?? (typeof cur.tabIndex === 'number' && cur.tabIndex >= 0 ? String(cur.tabIndex) : undefined)
    if (ti !== undefined && ti !== '' && ti !== '-1') return true
  }
  return false
}
const f32Scratch = new Float32Array(1)
const u32Scratch = new Uint32Array(f32Scratch.buffer)

// Dual 32-bit FNV-1a snapshot of the rendered frame's geometry, text, and metadata planes,
// evaluated only around synchronous `EV.scroll` steps when `captureScroll` is false so unconsumed
// wheel/page-key events fall through to the host page without changing the ABI v2 wire contract.
function frameDigest(frame) {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  const mix = v => {
    const x = v >>> 0
    h1 = Math.imul(h1 ^ x, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ ((x >>> 16) | (x << 16)), 0x85ebca6b) >>> 0
  }
  const mixF32 = v => { f32Scratch[0] = v; mix(u32Scratch[0]) }
  const mixBytes = (view, count, stride) => {
    const n = (count || 0) * stride
    mix(n)
    if (!n || !view) return
    const len = Math.min(n, view.byteLength)
    const u8 = view instanceof Uint8Array ? view : new Uint8Array(view.buffer, view.byteOffset, len)
    let i = 0
    for (; i + 4 <= len; i += 4) {
      mix(u8[i] | (u8[i + 1] << 8) | (u8[i + 2] << 16) | (u8[i + 3] << 24))
    }
    for (; i < len; i++) mix(u8[i])
  }
  const mixStr = s => {
    if (!s) { mix(0); return }
    mix(s.length)
    for (let i = 0; i < s.length; i++) mix(s.charCodeAt(i))
  }
  mixBytes(frame.quads, frame.count, STRIDE.quad)
  mixBytes(frame.tris, frame.triCount, STRIDE.tri)
  mixBytes(frame.icons, frame.iconCount, STRIDE.icon)
  mixBytes(frame.glyphs, frame.glyphCount, STRIDE.glyph)
  mixBytes(frame.strokes, frame.strokeCount, STRIDE.stroke)
  mixBytes(frame.images, frame.imageCount, STRIDE.image)
  mixBytes(frame.clips, frame.clipCount, STRIDE.clip)
  mixBytes(frame.text, frame.textBytes, 1)
  mixBytes(frame.names, frame.nameBytes, 1)
  mixBytes(frame.runBytes, frame.runBytes ? frame.runBytes.byteLength : 0, 1)
  const runs = frame.runs
  mix(runs ? runs.length : 0)
  if (runs) {
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i]
      mixF32(r.x); mixF32(r.y); mixF32(r.w); mixF32(r.h)
      if (r.bounds) { mix(1); mixF32(r.bounds[0]); mixF32(r.bounds[1]); mixF32(r.bounds[2]); mixF32(r.bounds[3]) } else mix(0)
      if (r.radii) { mix(1); mixF32(r.radii[0]); mixF32(r.radii[1]); mixF32(r.radii[2]); mixF32(r.radii[3]) } else mix(0)
      mixF32(r.size); mix(r.face); mix(r.align); mix(r.overlay ? 1 : 0)
      mixStr(r.ink); mixStr(r.text)
    }
  }
  const ctrls = frame.controls
  mix(ctrls ? ctrls.length : 0)
  if (ctrls) {
    for (let i = 0; i < ctrls.length; i++) {
      const c = ctrls[i]
      mix(Number(c.id & 0xffffffffn)); mix(Number((c.id >> 32n) & 0xffffffffn))
      mix(c.role); mix(c.flags); mix(c.posInSet || 0); mix(c.setSize || 0)
      mixF32(c.rect[0]); mixF32(c.rect[1]); mixF32(c.rect[2]); mixF32(c.rect[3])
      mixStr(c.name); mixStr(c.value)
    }
  }
  mix(frame.modal ? 1 : 0)
  const surfs = frame.surfaces
  mix(surfs ? surfs.length : 0)
  if (surfs) {
    for (let i = 0; i < surfs.length; i++) {
      const s = surfs[i]
      mix(s.slotId); mix((s.visible ? 1 : 0) | (s.overlay ? 2 : 0))
      mixF32(s.rect[0]); mixF32(s.rect[1]); mixF32(s.rect[2]); mixF32(s.rect[3])
      mixF32(s.clip[0]); mixF32(s.clip[1]); mixF32(s.clip[2]); mixF32(s.clip[3])
      if (s.radii) { mix(1); mixF32(s.radii[0]); mixF32(s.radii[1]); mixF32(s.radii[2]); mixF32(s.radii[3]) } else mix(0)
    }
  }
  mix(frame.wakeup?.kind === 'now' ? 2 : frame.wakeup?.kind === 'at' ? 1 : 0)
  return `${h1}:${h2}`
}
const isNavKey = key => typeof key === 'string' && (
  key === 'Tab' || key === 'Enter' || key === ' ' ||
  key.startsWith('Arrow') || key === 'Home' || key === 'End' || key === 'PageUp' || key === 'PageDown'
)
const keyCode = key => key === 'Enter' ? 13
  : key === 'Escape' ? 27
  : typeof key === 'string' && key.length === 1 ? key.codePointAt(0)
  : 0

// The DOM is a keyboard and accessibility surface split between base (`#access`) and overlay
// (`#access-overlay`) containers. Pointer hits are resolved inside Window.input, even when
// controls cross in the middle of a spring.
export function semantics(access, accessOverlay, send, commit, getPointerMode = null, getScale = () => 1) {
  const containers = accessOverlay ? [access, accessOverlay] : [access]
  const nodes = new Map()
  const pendingMoves = new Map()
  const pendingBlurDrops = new Map()
  const parked = new Set()
  let syncing = false, destroyed = false, lastFocus = 0n, syncedFocus = 0n, blurring = null
  let lastSyncOwned = false, hadExternalBlur = false
  let modalOpen = false, modalReturnId = 0n, modalReturnEl = null
  let prevAccessInert = false, prevAccessAriaHidden = null
  let prevOverlayRole = null, prevOverlayAriaModal = null, prevOverlayTabIndex = null, prevOverlayAriaLabel = null
  const restoreModalAttrs = () => {
    if (!modalOpen || !accessOverlay) return
    modalOpen = false
    access.inert = !!prevAccessInert
    if (prevAccessAriaHidden === null) access.removeAttribute?.('aria-hidden')
    else access.setAttribute?.('aria-hidden', prevAccessAriaHidden)
    if (prevOverlayRole === null) accessOverlay.removeAttribute?.('role')
    else accessOverlay.setAttribute?.('role', prevOverlayRole)
    if (prevOverlayAriaModal === null) accessOverlay.removeAttribute?.('aria-modal')
    else accessOverlay.setAttribute?.('aria-modal', prevOverlayAriaModal)
    if (prevOverlayTabIndex === null) accessOverlay.removeAttribute?.('tabindex')
    else accessOverlay.setAttribute?.('tabindex', prevOverlayTabIndex)
    if (prevOverlayAriaLabel === null) accessOverlay.removeAttribute?.('aria-label')
    else accessOverlay.setAttribute?.('aria-label', prevOverlayAriaLabel)
  }
  const action = (kind, id) => send(ev.access, kind, Number(id & 0xffffffffn), Number(id >> 32n))
  const inAccess = target => !!target && containers.some(c => c.contains(target))
  const setClass = (name, on) => { for (const c of containers) c.classList.toggle(name, on) }
  const parkNode = b => {
    b.dataset.offscreen = '1'
    b.style.position = 'fixed'
    b.style.left = '-9999px'
    b.style.top = '-9999px'
    b.style.width = '1px'
    b.style.height = '1px'
    b.style.opacity = '0'
    b.style.pointerEvents = 'none'
    b.style.overflow = 'hidden'
    b.style.transform = ''
  }
  const unparkNode = b => {
    delete b.dataset.offscreen
    b.style.position = ''
    b.style.left = ''
    b.style.top = ''
    b.style.width = ''
    b.style.height = ''
    b.style.opacity = ''
    b.style.pointerEvents = ''
    b.style.overflow = ''
  }
  const clearBlurDrop = b => {
    const entry = pendingBlurDrops.get(b)
    if (!entry) return undefined
    pendingBlurDrops.delete(b)
    if (entry.timer !== null && typeof clearTimeout === 'function') clearTimeout(entry.timer)
    return entry.id
  }
  const dropNode = (id, b) => {
    parked.delete(id)
    pendingMoves.delete(id)
    clearBlurDrop(b)
    if (nodes.get(id) === b) nodes.delete(id)
    b.remove()
  }
  const scheduleBlurDrop = (id, b) => {
    if (!inAccess(b)) {
      const shouldClear = !syncing && lastFocus === id && !inAccess(document.activeElement)
      dropNode(id, b)
      if (shouldClear) action(focus, 0n)
      return
    }
    clearBlurDrop(b)
    // Keep `b` attached until `focusout` bubbles to `#access` / `#access-overlay` so an
    // external blur emits `action(focus, 0n)` before detaching; sweep on a macrotask (not a
    // microtask, which browsers run between `blur` and `focusout` while `activeElement` is
    // `body`) if a synthetic `blur` fires without a matching `focusout`.
    const entry = { id, timer: null }
    pendingBlurDrops.set(b, entry)
    if (typeof setTimeout === 'function') {
      entry.timer = setTimeout(() => {
        entry.timer = null
        if (destroyed || pendingBlurDrops.get(b) !== entry) return
        pendingBlurDrops.delete(b)
        if (!syncing && parked.has(id) && nodes.get(id) === b && !b.isComposing?.() && document.activeElement !== b) {
          const shouldClear = lastFocus === id && !inAccess(document.activeElement)
          dropNode(id, b)
          if (shouldClear) action(focus, 0n)
        }
      }, 0)
    }
  }
  const dropParked = (id, b) => {
    if (blurring === b) {
      scheduleBlurDrop(id, b)
      return
    }
    const shouldClear = !syncing && lastFocus === id && !inAccess(document.activeElement)
    dropNode(id, b)
    if (shouldClear) action(focus, 0n)
  }

  function insertPreservingFocus(b, host, ref) {
    const wasFocused = document.activeElement === b
    let saved = null, savedScroll = null
    if (wasFocused) {
      if (typeof b.setSelectionRange === 'function' && b.selectionStart != null && b.selectionEnd != null) {
        saved = { start: b.selectionStart, end: b.selectionEnd, dir: b.selectionDirection }
      }
      if (typeof b.scrollLeft === 'number') savedScroll = b.scrollLeft
    }
    b.setReparenting?.(true)
    try {
      host.insertBefore(b, ref)
      if (wasFocused) {
        b.focus({ preventScroll: true })
        if (saved) b.setSelectionRange(saved.start, saved.end, saved.dir)
        if (savedScroll !== null) b.scrollLeft = savedScroll
      }
    } finally {
      b.setReparenting?.(false)
    }
  }

  function flushPendingMove(id, b) {
    const pending = pendingMoves.get(id)
    if (!pending || destroyed || nodes.get(id) !== b || b.isComposing?.()) return
    pendingMoves.delete(id)
    const { host, idx } = pending
    const ref = host.children[idx] ?? null
    if (b.parentNode === host && (ref === b || b.nextSibling === ref)) return
    const prevSyncing = syncing
    syncing = true
    try {
      insertPreservingFocus(b, host, ref === b ? b.nextSibling : ref)
    } finally {
      syncing = prevSyncing
    }
  }

  function create(id, input) {
    const b = document.createElement(input ? 'input' : 'button')
    if (input) {
      b.syncEditor = bindEditor(
        b,
        id,
        (cid, op, anchor, caret, text, basis) => {
          if (destroyed || nodes.get(id) !== b) return
          return commit(cid, op, anchor, caret, text, basis)
        },
        () => {
          if (destroyed || nodes.get(id) !== b) return
          if (parked.has(id) && !b.isComposing?.() && (document.activeElement !== b || lastFocus !== id)) {
            dropParked(id, b)
            return
          }
          flushPendingMove(id, b)
        },
      )
      const prevBlur = b.onblur
      b.onblur = e => {
        const prevBlurring = blurring
        blurring = b
        try {
          prevBlur?.(e)
        } finally {
          blurring = prevBlurring
        }
        if (!syncing && parked.has(id) && nodes.get(id) === b && !b.isComposing?.() && !pendingBlurDrops.has(b)) {
          scheduleBlurDrop(id, b)
        }
      }
    } else b.type = 'button'
    b.dataset.id = id.toString(16).padStart(16, '0')
    b.onfocus = () => {
      if (syncing) return
      hadExternalBlur = false
      clearBlurDrop(b)
      for (const pid of [...parked]) {
        if (pid === id) continue
        const pb = nodes.get(pid)
        if (pb && !pb.isComposing?.()) dropNode(pid, pb)
      }
      setClass('pointer-focus', !!(getPointerMode && getPointerMode()))
      action(focus, id)
      if (input && !b.readOnly) {
        const end = encoder.encode(b.value).length
        commit(id, EDIT_OP.select, end, end, '', b.syncEditor.rev())
      }
    }
    if (!input) b.onclick = () => action(press, id)
    nodes.set(id, b)
    return b
  }

  let buttonKey = null
  const onFocusOut = e => {
    if (buttonKey?.target === e.target) buttonKey = null
    const target = e.target
    const dropId = target ? clearBlurDrop(target) : undefined
    if (!syncing && !inAccess(e.relatedTarget) && e.relatedTarget !== access.parentNode) {
      hadExternalBlur = true
    }
    const emitClear = !syncing && !inAccess(e.relatedTarget) && (dropId === undefined || lastFocus === dropId)
    if (dropId !== undefined && !syncing && parked.has(dropId) && !target.isComposing?.() && nodes.get(dropId) === target) {
      dropNode(dropId, target)
    }
    if (emitClear) action(focus, 0n)
  }
  const onKeyDown = e => {
    if (e.defaultPrevented || e.metaKey || e.altKey || e.ctrlKey || e.isComposing) return
    if (e.target.role === 'checkbox' && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault()
      if (!e.repeat) e.target.click()
      return
    }
    const wasPointer = !!(getPointerMode && getPointerMode())
    if (isTextTarget(e.target)) {
      if (e.target.isComposing?.()) return
      if (e.key === 'Escape' && isEditableTarget(e.target) && inAccess(e.target)) {
        e.preventDefault()
        setClass('pointer-focus', false)
        if (!e.repeat) send(ev.key, e.shiftKey ? 2 : 0, 27)
        else if (wasPointer) send(ev.key, 0, 0)
        return
      }
      if (e.key === 'Tab') {
        setClass('pointer-focus', false)
        if (wasPointer) send(ev.key, 0, 0)
      }
      return
    }
    const code = keyCode(e.key)
    if (code || isNavKey(e.key)) setClass('pointer-focus', false)
    if (!code) {
      // Emit zero-key sentinel when switching from pointer to keyboard so Blood clears
      // pointer modality without preventing native Tab/Shift+Tab or arrow navigation.
      if (wasPointer && isNavKey(e.key)) send(ev.key, 0, 0)
      return
    }
    e.preventDefault()
    // A redraw can retire the focused row before the key comes up.
    if ((code === 13 || code === 32) && e.target.localName === 'button') {
      if (!e.repeat) buttonKey = { target: e.target, code }
      return
    }
    if (!e.repeat) send(ev.key, e.shiftKey ? 2 : 0, code)
    else if (wasPointer) send(ev.key, 0, 0)
  }
  for (const c of containers) {
    c.addEventListener('focusout', onFocusOut)
    c.onkeydown = onKeyDown
    c.onkeyup = e => {
      if (buttonKey?.code !== keyCode(e.key)) return
      e.preventDefault()
      const { target, code } = buttonKey
      buttonKey = null
      if (target === e.target && target === document.activeElement && !target.disabled) send(ev.key, e.shiftKey ? 2 : 0, code)
    }
  }

  const sync = (frame, pointerDown) => {
    const prevSyncing = syncing
    syncing = true
    let clearedParkedFocus = false
    let restoredFocusId = 0n
    const active = document.activeElement
    const prevFocus = lastFocus
    const nextFocus = frame.focus ?? 0n
    const surfaceEl = access.parentNode
    const isSurfaceOwned = node => !!node && (inAccess(node) || (surfaceEl != null && node === surfaceEl))
    const activeWasOwned = isSurfaceOwned(active)
    const activeWasInBase = !!(active && access.contains(active))
    const activeWasInAccess = inAccess(active)
    const activeComposing = !!(activeWasInAccess && active.isComposing?.())
    // Capture the active control's ID before control reconciliation drops occluded/removed nodes.
    let activeId = 0n
    if (activeWasInAccess) {
      for (const [id, b] of nodes) {
        if (b === active) { activeId = id; break }
      }
    }
    if (activeWasOwned) hadExternalBlur = false
    try {
      lastFocus = nextFocus
      const pointerFocus = !!(pointerDown || frame.pointerFocus || (getPointerMode && getPointerMode()))
      setClass('blood-focus', !!frame.ring && !pointerFocus)
      if (pointerFocus) setClass('pointer-focus', true)
      else if (getPointerMode || frame.pointerFocus === false || frame.ring || !frame.focus) setClass('pointer-focus', false)
      const live = new Set()
      let baseIx = 0, ovIx = 0
      for (const c of frame.controls) {
        live.add(c.id)
        const isOverlay = !!(c.flags & CTRL_OVERLAY)
        const host = (isOverlay && accessOverlay) ? accessOverlay : access
        const idx = host === accessOverlay ? ovIx++ : baseIx++
        const input = c.role === ROLE.textField
        let b = nodes.get(c.id)
        if (b && input !== isInputElement(b)) { dropNode(c.id, b); b = null }
        b ??= create(c.id, input)
        if (parked.delete(c.id)) {
          clearBlurDrop(b)
          unparkNode(b)
        }
        const at = surfaceStyle({ rect: c.rect }, getScale(), globalThis.devicePixelRatio || 1)
        b.style.transform = at.transform
        b.style.width = at.width
        b.style.height = at.height
        const managedByMd = input && isPromptControl(c)
        const disabled = !!(c.flags & A11Y_FLAG.disabled) || managedByMd
        if (b.disabled !== disabled) b.disabled = disabled
        const readOnly = !!(c.flags & A11Y_FLAG.readOnly)
        if (input) {
          // The same field label is used on both phone and desktop.
          if (c.name === 'Enter the secret' && b.type !== 'password') b.type = 'password'
          if (b.readOnly !== readOnly) b.readOnly = readOnly
          if (managedByMd) {
            b.style.pointerEvents = 'none'
            b.tabIndex = -1
            b.setAttribute('aria-hidden', 'true')
            b.dataset.mdProxy = '1'
          } else {
            b.style.pointerEvents = ''
            if (b.tabIndex === -1) b.removeAttribute('tabindex')
            b.removeAttribute('aria-hidden')
            delete b.dataset.mdProxy
          }
        }
        // The queue header is a three-state checkbox. Blood exposes its label as the
        // container value and uses SELECTED for a partial selection, CHECKED for all.
        const queueCheck = !input && c.value === 'Select all queued messages'
        const label = queueCheck ? c.value : c.name || (c.role === ROLE.button ? c.value : '')
        if (b.ariaLabel !== label) b.ariaLabel = label
        // The canvas leaves an empty field blank. The composer shows its own hint (md_editor.js)
        const hint = input && !managedByMd ? c.name : ''
        if (input && b.placeholder !== hint) b.placeholder = hint
        if (input && !managedByMd) b.syncEditor(c, frame)
        const isPlainButton = !input && c.role !== ROLE.switch
        if (isPlainButton && (c.flags & A11Y_FLAG.selectable)) b.ariaPressed = String(!!(c.flags & A11Y_FLAG.selected))
        else b.removeAttribute('aria-pressed')
        // Only emit aria-expanded="true" on plain buttons: the 6-bit A11Y_FLAG ABI has no EXPANDABLE
        // bit, and ARIA 1.2 disallows aria-expanded on textbox/switch (and aria-posinset/aria-setsize
        // on button/switch/checkbox/textbox; posInSet/setSize stay decoded for Phase 1 set roles).
        if (isPlainButton && (c.flags & A11Y_FLAG.expanded)) b.setAttribute('aria-expanded', 'true')
        else b.removeAttribute('aria-expanded')
        b.removeAttribute('aria-posinset')
        b.removeAttribute('aria-setsize')
        const isMixedSwitch = c.role === ROLE.switch && c.value === 'mixed'
        if (queueCheck) {
          b.role = 'checkbox'
          b.ariaChecked = c.flags & A11Y_FLAG.selected ? 'mixed' : String(!!(c.flags & A11Y_FLAG.checked))
        } else if (c.role === ROLE.switch) {
          const wantRole = isMixedSwitch ? 'checkbox' : 'switch'
          const checked = isMixedSwitch ? 'mixed' : String(!!(c.flags & A11Y_FLAG.checked))
          if (b.role !== wantRole) b.role = wantRole
          if (b.ariaChecked !== checked) b.ariaChecked = checked
        } else if (b.role) {
          b.removeAttribute('role')
          b.removeAttribute('aria-checked')
        }
        const desc = !input && c.value && c.value !== label && !isMixedSwitch ? c.value : ''
        if (desc) b.setAttribute('aria-description', desc)
        else b.removeAttribute('aria-description')
        const ref = host.children[idx] ?? null
        if (b.parentNode === host && (ref === b || b.nextSibling === ref)) {
          pendingMoves.delete(c.id)
        } else if (b.parentNode && typeof host.moveBefore === 'function' && b.isConnected && host.isConnected && (!b.getRootNode || !host.getRootNode || b.getRootNode() === host.getRootNode())) {
          pendingMoves.delete(c.id)
          b.setReparenting?.(true)
          try {
            host.moveBefore(b, ref === b ? b.nextSibling : ref)
          } finally {
            b.setReparenting?.(false)
          }
        } else if (b.parentNode && b.isComposing?.()) {
          pendingMoves.set(c.id, { host, idx })
        } else {
          pendingMoves.delete(c.id)
          insertPreservingFocus(b, host, ref === b ? b.nextSibling : ref)
        }
      }
      for (const [id, b] of nodes) {
        if (live.has(id)) continue
        if (b.type === 'password') {
          b.cancelComposition?.(false)
          b.value = ''
          dropNode(id, b)
          continue
        }
        if (isInputElement(b) && frame.focus === id && frame.focusValue === null) {
          if (!b.readOnly) b.readOnly = true
          b.cancelComposition?.(false)
        }
        const composing = !!b.isComposing?.()
        if (isEditableTarget(b) && (composing || (document.activeElement === b && frame.focus === id))) {
          pendingMoves.delete(id)
          if (!parked.has(id)) {
            parked.add(id)
            parkNode(b)
          }
          if (frame.focus === id && frame.focusValue !== undefined && frame.focusValue !== null) {
            if (b.readOnly) b.readOnly = false
            b.syncEditor({ value: frame.focusValue }, frame)
          }
          continue
        }
        if (parked.has(id) && !composing && frame.focus === id && !inAccess(document.activeElement)) {
          clearedParkedFocus = true
        }
        dropNode(id, b)
      }
      const activeStillComposing = !!(activeWasInAccess && active.isComposing?.())
      const wantModal = !!(frame.modal && accessOverlay)
      let modalJustOpened = false
      let modalRestoreTarget = null
      let modalRestoreId = 0n
      if (wantModal && !modalOpen) {
        modalOpen = true
        modalJustOpened = true
        prevAccessInert = !!access.inert
        prevAccessAriaHidden = access.getAttribute?.('aria-hidden') ?? null
        prevOverlayRole = accessOverlay.getAttribute?.('role') ?? null
        prevOverlayAriaModal = accessOverlay.getAttribute?.('aria-modal') ?? null
        prevOverlayTabIndex = accessOverlay.getAttribute?.('tabindex') ?? null
        prevOverlayAriaLabel = accessOverlay.getAttribute?.('aria-label') ?? null
        modalReturnId = 0n
        modalReturnEl = null
        if (active && (activeWasInBase || (surfaceEl != null && active === surfaceEl))) {
          modalReturnEl = active
          modalReturnId = activeId
        } else if (activeWasInAccess) {
          modalReturnEl = surfaceEl ?? null
        }
        access.inert = true
        access.setAttribute?.('aria-hidden', 'true')
        accessOverlay.setAttribute?.('role', 'dialog')
        accessOverlay.setAttribute?.('aria-modal', 'true')
        if (prevOverlayAriaLabel === null && accessOverlay.getAttribute?.('aria-labelledby') == null) {
          accessOverlay.setAttribute?.('aria-label', 'Dialog')
        }
      } else if (!wantModal && modalOpen) {
        restoreModalAttrs()
        const savedId = modalReturnId
        const savedEl = modalReturnEl
        modalReturnId = 0n
        modalReturnEl = null
        const body = typeof document !== 'undefined' ? document.body : null
        const docEl = typeof document !== 'undefined' ? document.documentElement : null
        const canRestore = !activeStillComposing && (
          activeWasOwned || (lastSyncOwned && !hadExternalBlur && (active == null || active === body || active === docEl))
        )
        if (canRestore && (nextFocus === 0n || nextFocus === savedId)) {
          const byId = savedId !== 0n && !parked.has(savedId) ? nodes.get(savedId) ?? null : null
          let cand = savedId !== 0n ? byId : savedEl
          if (!cand || cand.dataset?.offscreen === '1' || cand.disabled || cand.isConnected === false || !isSurfaceOwned(cand)) {
            cand = surfaceEl ?? null
          }
          if (cand && typeof cand.focus === 'function') {
            modalRestoreTarget = cand
            if (byId && cand === byId) modalRestoreId = savedId
          }
        }
      }

      const focusMoved = nextFocus !== prevFocus
      if (focusMoved) syncedFocus = 0n
      const target = nextFocus !== 0n && !parked.has(nextFocus) ? nodes.get(nextFocus) ?? null : null
      const targetUsable = !!(target && !target.disabled && (!modalOpen || !access.contains(target)))
      const effectiveComposing = activeStillComposing && !(modalOpen && activeWasInBase)
      const focusDom = el => {
        if (!el || typeof el.focus !== 'function') return
        el.setReparenting?.(true)
        try {
          el.focus({ preventScroll: true })
        } finally {
          el.setReparenting?.(false)
        }
      }
      const focusOverlayFallback = () => {
        if (!accessOverlay) return
        const firstOv = [...(accessOverlay.children ?? [])].find(ch => !ch.disabled && !ch.dataset?.offscreen && typeof ch.focus === 'function')
        if (firstOv) {
          if (document.activeElement !== firstOv) focusDom(firstOv)
          for (const [id, b] of nodes) {
            if (b === firstOv) { syncedFocus = id; if (nextFocus !== id) restoredFocusId = id; break }
          }
        } else if (typeof accessOverlay.focus === 'function') {
          if (prevOverlayTabIndex === null) accessOverlay.setAttribute?.('tabindex', '-1')
          if (document.activeElement !== accessOverlay) focusDom(accessOverlay)
        } else if (surfaceEl && document.activeElement !== surfaceEl) {
          focusDom(surfaceEl)
        }
      }
      if (pointerDown) {
        if (targetUsable) {
          target.focus({ preventScroll: true })
          syncedFocus = nextFocus
        } else if (modalJustOpened && activeWasInBase) {
          focusOverlayFallback()
        }
      } else if (!effectiveComposing) {
        if (targetUsable && syncedFocus !== nextFocus && activeWasOwned) {
          if (document.activeElement !== target) focusDom(target)
          syncedFocus = nextFocus
        } else if (targetUsable && document.activeElement === target) {
          syncedFocus = nextFocus
        } else if (modalJustOpened && activeWasOwned && (!accessOverlay.contains(active) || active.isConnected === false)) {
          focusOverlayFallback()
        } else if (modalRestoreTarget && document.activeElement !== modalRestoreTarget) {
          focusDom(modalRestoreTarget)
          if (modalRestoreId !== 0n) {
            syncedFocus = modalRestoreId
            if (nextFocus === 0n) restoredFocusId = modalRestoreId
          }
        } else if (focusMoved && nextFocus === 0n && activeWasInAccess) {
          if (modalOpen) focusOverlayFallback()
          else if (surfaceEl && typeof surfaceEl.focus === 'function') focusDom(surfaceEl)
          else active.blur?.()
        } else if (modalOpen && activeWasOwned && (!accessOverlay.contains(document.activeElement) || document.activeElement?.isConnected === false)) {
          focusOverlayFallback()
        }
      }
      lastSyncOwned = isSurfaceOwned(document.activeElement)
    } finally {
      syncing = prevSyncing
    }
    if (clearedParkedFocus && !destroyed && !syncing) action(focus, 0n)
    else if (restoredFocusId !== 0n && !destroyed && !syncing) action(focus, restoredFocusId)
  }
  sync.destroy = () => {
    destroyed = true
    restoreModalAttrs()
    lastSyncOwned = false
    hadExternalBlur = false
    modalReturnId = 0n
    modalReturnEl = null
    for (const c of containers) {
      c.removeEventListener('focusout', onFocusOut)
      c.onkeydown = null
      c.onkeyup = null
    }
    for (const b of [...pendingBlurDrops.keys()]) clearBlurDrop(b)
    for (const id of [...parked]) nodes.get(id)?.remove()
    parked.clear()
    pendingMoves.clear()
    nodes.clear()
  }
  return sync
}

export async function start(opts = {}) {
  const surface = el('surface'), access = el('access'), back = el('back'), labelsEl = el('labels')
  const missing = [
    ['#surface', surface],
    ['#access', access],
    ['#back', back],
    ['#labels', labelsEl],
  ].filter(([, node]) => !node).map(([id]) => id)
  if (missing.length) {
    throw Error(`Missing required surface element: ${missing.join(', ')}`)
  }
  const captureScroll = opts?.captureScroll !== undefined
    ? !!opts.captureScroll : surface.dataset.captureScroll === 'true'
  const fixedHeight = surface.dataset.height && surface.dataset.height !== 'auto'
    ? posFinite(Number(surface.dataset.height)) : 0
  if (fixedHeight > 0) surface.style.height = `${fixedHeight}px`
  const ink = labelsEl.getContext('2d')
  const { overlayBack, overlayLabels, accessOverlay, createdIds: createdOverlayIds } = ensureOverlayCanvases(surface, access)
  const overlayInk = overlayLabels.getContext('2d')
  let releaseHostStyle = () => {}
  let createdLiveIds = []
  let announcer = createAnnouncer(null, null)
  const removeCreatedOverlays = () => {
    announcer.destroy()
    for (const id of createdOverlayIds) el(id)?.remove()
    for (const id of createdLiveIds) el(id)?.remove()
    releaseHostStyle()
  }
  try {
    releaseHostStyle = ensureHostStyle()
    const live = ensureLiveRegions(surface)
    createdLiveIds = live.createdIds
    announcer = createAnnouncer(live.polite, live.assertive)
  } catch (err) {
    removeCreatedOverlays()
    throw err
  }

  let startupLoss = null
  let runtimeReady = false
  const onDeviceLost = err => {
    if (!runtimeReady) {
      startupLoss ??= err
      return
    }
    failRuntime(err, true)
  }
  const [wasmRes, renRes] = await Promise.allSettled([
    load('surface.wasm').then(r => r.arrayBuffer()),
    renderer(back, onDeviceLost, overlayBack),
  ])
  let destroyRenderer = renRes.status === 'fulfilled' ? renRes.value[2] : () => {}
  if (wasmRes.status === 'rejected') { destroyRenderer(); removeCreatedOverlays(); throw wasmRes.reason }
  if (renRes.status === 'rejected') { removeCreatedOverlays(); throw renRes.reason }
  if (startupLoss) { destroyRenderer(); removeCreatedOverlays(); throw startupLoss }
  const bytes = wasmRes.value
  const [kind, draw] = renRes.value
  let width = 0, height = fixedHeight || posFinite(surface.clientHeight) || 134
  let scale = 1, serial = 0, sendSeq = 0, raf = 0, timer = 0, pointer = null, pointerCaptured = false
  let detachWindowPointer = null, observer = null, sync = null, mdPrompt = null, textSel = null, tornDown = false
  let fxRaf = 0, fxLastMs = 0, inFxTick = false, ensureFxLoop = () => {}
  let morphRaf = 0, cancelRightDrag = () => {}
  // Wheel glide: undelivered content motion in EV.scroll units (1/16 px), plus sub-unit trackpad carry.
  let smoothRaf = 0, smoothLastMs = 0, smoothRemX = 0, smoothRemY = 0, smoothPt = null
  let fineRemX = 0, fineRemY = 0
  function cancelSmoothScroll() {
    if (smoothRaf) { cancelAnimationFrame(smoothRaf); smoothRaf = 0 }
    smoothLastMs = 0
    smoothRemX = smoothRemY = fineRemX = fineRemY = 0
    smoothPt = null
  }
  let lastInputWasPointer = false, lastFrame = null, lastStepNow = 0
  let touchScroll = null
  // Touch Down is deferred to distinguish taps from scrolling. Keep the
  // identity at the original point even if the list redraws in the meantime.
  const touchButtonId = (frame, [px, py]) => frame?.controls.findLast(({ role, rect: [x, y, w, h] }) =>
    role === ROLE.button && px >= x * 16 && px < (x + w) * 16 && py >= y * 16 && py < (y + h) * 16)?.id
  let showShapes = el('back-toggle')?.checked !== false, showLabels = el('labels-toggle')?.checked !== false, lastInterleaved = false
  function applyShapesVis() {
    const vis = showShapes ? 'visible' : 'hidden'
    const backEl = el('back')
    if (backEl) backEl.style.visibility = vis
    const ov = el('overlay')
    if (ov) ov.style.visibility = vis
    access.classList.toggle('no-shapes', !showShapes)
    accessOverlay.classList.toggle('no-shapes', !showShapes)
  }
  function applyLabelsVis() {
    const vis = showLabels ? 'visible' : 'hidden'
    const lbl = el('labels')
    if (lbl) lbl.style.visibility = vis
    const ovl = el('overlay-labels')
    if (ovl) ovl.style.visibility = vis
  }
  const cleanups = []
  const listen = (target, type, fn, opts) => {
    if (!target) return
    target.addEventListener(type, fn, opts)
    cleanups.push(() => target.removeEventListener(type, fn, opts))
  }
  let ui
  try {
    ui = await openWindow(bytes, posFinite(surface.clientWidth), height, matchMedia('(prefers-reduced-motion: reduce)').matches,
      err => { if (ui && !tornDown) failRuntime(err) })
  } catch (err) {
    destroyRenderer()
    removeCreatedOverlays()
    throw err
  }
  if (startupLoss) {
    destroyRenderer()
    removeCreatedOverlays()
    try { ui?.close() } catch {}
    throw startupLoss
  }
  runtimeReady = true

  let bloodFluid = null
  let radialOverlay = null
  let tooltip = null
  let embedHost = null
  let fleetView = null
  let feedbackView = null
  let attachedImages = null
  let statusMarks = null, usageBleed = null, activityPulse = null, stepTime = null
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  const MARK_CAP = 128
  let markPtr = 0
  /** Ink and strokes of a status mark; see `status_mark_numbers` in Blood. */
  function readStatusMark(mark, phase) {
    const br = window.__fleshWasm
    if (tornDown || ui.dead || typeof br?.exports?.flesh_status_mark !== 'function') return null
    markPtr ||= br.exports.blood_alloc(MARK_CAP * 4, 16) >>> 0
    if (!markPtr) return null
    const n = br.exports.flesh_status_mark(br.handle, mark, phase, markPtr, MARK_CAP) >>> 0
    return n ? new Float32Array(br.exports.memory.buffer, markPtr, n) : null
  }
  let lastEmbedsRev = -1
  let cachedEmbedDescriptors = []
  let lastFleetRev = -1
  const decoder = new TextDecoder()

  function readWasmJson(exportName, cap = 1 << 19) {
    const br = typeof window !== 'undefined' ? window.__fleshWasm : null
    if (!br || typeof br.exports?.[exportName] !== 'function') return null
    let curCap = cap
    for (let attempt = 0; attempt < 2; attempt++) {
      const ptr = br.exports.blood_alloc(curCap, 16) >>> 0
      if (!ptr) return null
      let n = 0
      try {
        n = br.exports[exportName](br.handle, ptr, curCap) >>> 0
        if (n === 0) return ''
        if (n <= curCap) {
          return decoder.decode(new Uint8Array(br.exports.memory.buffer, ptr, n))
        }
      } finally {
        br.exports.blood_free(ptr, curCap)
      }
      // Payload exceeded initial cap: retry once with the exact returned byte length
      if (attempt === 0 && n > curCap && n <= (16 << 20)) {
        curCap = n
        continue
      }
      return null
    }
    return null
  }

  function pushWasmJson(exportName, obj) {
    const br = typeof window !== 'undefined' ? window.__fleshWasm : null
    if (!br || typeof br.exports?.[exportName] !== 'function') return 0
    const bytes = encoder.encode(typeof obj === 'string' ? obj : JSON.stringify(obj))
    const cap = Math.max(1, bytes.length)
    const ptr = br.exports.blood_alloc(cap, 16) >>> 0
    if (!ptr) return 0
    try {
      if (bytes.length > 0) new Uint8Array(br.exports.memory.buffer, ptr, bytes.length).set(bytes)
      return br.exports[exportName](br.handle, ptr, bytes.length) >>> 0
    } finally {
      br.exports.blood_free(ptr, cap)
    }
  }

  let overlayHitRects = []
  // Events inside a frame cannot bubble to the surface. Keep its exposed
  // area interactive, but hit the surface first over the painted overlays.
  // Mount `shield` below `#overlay` (and `.flesh-md-wrap`) so it intercepts
  // iframes in `#embeds` without ever covering the real composer textarea.
  const shield = document.createElement('div')
  shield.style.cssText = 'position:absolute;inset:0;pointer-events:none'
  const chat = document.createElement('div')
  chat.style.cssText = 'position:absolute;cursor:pointer'
  ;(el('overlay') ?? overlayLabels).before(shield)
  accessOverlay.before(chat)
  cleanups.push(() => { shield.remove(); chat.remove() })
  const chatStyle = {}
  let lastPath = ''
  const hasVisibleEmbed = () => {
    for (const node of surface.querySelectorAll('.flesh-embed')) {
      if (!node.hidden && node.style.display !== 'none') return true
    }
    return false
  }
  function syncShield(frame) {
    const bar = frame.controls.find(c => c.overlay && (c.value === 'Open raw chat' || c.value === 'Show agent activity'))
    chat.hidden = !bar
    if (bar) applySurfaceStyle(chat, chatStyle, surfaceStyle(bar, uiScale, devicePixelRatio))
    const path = radialOverlay?.isOpen() ? 'inset(0)' :
      hasVisibleEmbed() && overlayHitRects.length ? `path("${overlayHitRects.map(hitPath).join('')}")` : ''
    if (path === lastPath) return
    lastPath = path
    shield.style.pointerEvents = path ? 'auto' : 'none'
    shield.style.clipPath = path || 'none'
  }

  // Keep the frame reachable through the gaps and outside rounded corners.
  function hitPath([x, y, right, bottom, radii]) {
    const l = x * uiScale, t = y * uiScale, r = right * uiScale, b = bottom * uiScale
    if (!radii) return `M${l} ${t}H${r}V${b}H${l}Z`
    const [tl, tr, br, bl] = radii.map(v => Math.min(v * uiScale, (r - l) / 2, (b - t) / 2))
    const arc = (v, x, y) => `A${v} ${v} 0 0 1 ${x} ${y}`
    return `M${l + tl} ${t}H${r - tr}${arc(tr, r, t + tr)}V${b - br}${arc(br, r - br, b)}` +
      `H${l + bl}${arc(bl, l, b - bl)}V${t + tl}${arc(tl, l + tl, t)}Z`
  }

  function collectOverlayHitRects(frame) {
    const rects = []
    if (!frame) return rects
    const vw = width || 1280
    const vh = height || 800
    // 1. Visible non-gradient overlay quads (composer, trays, pickers, edit toolbar, badges, tooltips)
    const qCount = frame.quads && frame.count ? Math.min(frame.count, Math.floor(frame.quads.byteLength / STRIDE.quad)) : 0
    const clipCount = frame.clips && frame.clipCount ? Math.min(frame.clipCount, Math.floor(frame.clips.byteLength / STRIDE.clip)) : 0
    if (qCount > 0) {
      const dv = new DataView(frame.quads.buffer, frame.quads.byteOffset, qCount * STRIDE.quad)
      const clipDv = clipCount > 0 ? new DataView(frame.clips.buffer, frame.clips.byteOffset, clipCount * STRIDE.clip) : null
      for (let i = 0; i < qCount; i++) {
        const p = i * STRIDE.quad
        const flags = dv.getUint32(p + QUAD.flags, true)
        if ((flags & QUAD_OVERLAY) === 0) continue
        const kind = dv.getUint32(p + QUAD.kind, true)
        if (kind === QUAD_KIND.gradient) continue
        let x = dv.getFloat32(p + QUAD.rect, true)
        let y = dv.getFloat32(p + QUAD.rect + 4, true)
        let w = dv.getFloat32(p + QUAD.rect + 8, true)
        let h = dv.getFloat32(p + QUAD.rect + 12, true)
        if (!(w > 0 && h > 0)) continue
        // Skip full-viewport non-modal wrappers/scrims (modals already make embeds & fleet inert)
        if (w >= vw * 0.92 && h >= vh * 0.92) continue
        const fillAlphaBits = dv.getUint16(p + QUAD.fill + 6, true) & 0x7fff
        const borderBits = dv.getUint16(p + QUAD.border, true) & 0x7fff
        if (fillAlphaBits === 0 && borderBits === 0 && (flags & QUAD_FROST) === 0) continue
        let cx = 0, cy = 0, cw = 0, ch = 0
        if (flags & QUAD_CLIP_INDEX) {
          const ci = flags >>> 16
          if (clipDv && ci < clipCount) {
            const cp = ci * STRIDE.clip
            cx = clipDv.getFloat32(cp + CLIP.rect, true)
            cy = clipDv.getFloat32(cp + CLIP.rect + 4, true)
            cw = clipDv.getFloat32(cp + CLIP.rect + 8, true)
            ch = clipDv.getFloat32(cp + CLIP.rect + 12, true)
          }
        } else {
          cx = dv.getFloat32(p + QUAD.clip, true)
          cy = dv.getFloat32(p + QUAD.clip + 4, true)
          cw = dv.getFloat32(p + QUAD.clip + 8, true)
          ch = dv.getFloat32(p + QUAD.clip + 12, true)
        }
        if (cw > 0 && ch > 0) {
          const x2 = Math.min(x + w, cx + cw)
          const y2 = Math.min(y + h, cy + ch)
          x = Math.max(x, cx)
          y = Math.max(y, cy)
          w = x2 - x
          h = y2 - y
          if (!(w > 0 && h > 0)) continue
        }
        const radii = dv.getUint32(p + QUAD.radii, true) || dv.getUint32(p + QUAD.radii + 4, true)
          ? [0, 2, 4, 6].map(k => decodeHalf(dv.getUint16(p + QUAD.radii + k, true))) : null
        rects.push([x, y, x + w, y + h, radii])
      }
    }
    // 2. Interactive overlay controls (leave gaps between painted panels in transparent groups open)
    if (Array.isArray(frame.controls)) {
      for (const c of frame.controls) {
        if (!(c.overlay || (c.flags & CTRL_OVERLAY))) continue
        const [x, y, w, h] = c.rect
        if (!(w > 0 && h > 0)) continue
        if (c.role === ROLE.group) continue
        rects.push([x, y, x + w, y + h])
      }
    }
    return rects
  }

  function isOverlayHit(clientX, clientY) {
    if (radialOverlay?.isOpen()) return true
    if (!overlayHitRects.length || !Number.isFinite(clientX) || !Number.isFinite(clientY)) return false
    const box = surface.getBoundingClientRect()
    const wx = (clientX - box.left) / uiScale
    const wy = (clientY - box.top) / uiScale
    for (let i = 0; i < overlayHitRects.length; i++) {
      const r = overlayHitRects[i]
      if (wx >= r[0] && wx <= r[2] && wy >= r[1] && wy <= r[3]) return true
    }
    return false
  }

  function syncEmbedsAndFleet(frame) {
    const br = typeof window !== 'undefined' ? window.__fleshWasm : null
    if (embedHost) {
      if (br && typeof br.exports?.flesh_embeds_rev === 'function') {
        const rev = br.exports.flesh_embeds_rev(br.handle) >>> 0
        if (rev !== lastEmbedsRev) {
          const raw = readWasmJson('flesh_get_embeds')
          if (raw !== null && raw !== '') {
            try {
              const parsed = JSON.parse(raw)
              if (Array.isArray(parsed)) {
                cachedEmbedDescriptors = parsed
                lastEmbedsRev = rev
              }
            } catch {
              // Preserve previous descriptors instead of blanking embeds on transient parse error
            }
          }
        }
      }
      const editMode = !!(br && typeof br.exports?.flesh_is_edit_mode === 'function'
        && (br.exports.flesh_is_edit_mode(br.handle) >>> 0) === 1)
      // The overlay still holds the previous frame until sync() below.
      const radialOpen = br?.exports.flesh_is_radial_open?.(br.handle) === 1
      // WebKit can leave the keyboard in an inert iframe, swallowing Escape.
      if (radialOpen && document.activeElement?.tagName === 'IFRAME') surface.focus({ preventScroll: true })
      embedHost.sync(frame, uiScale, { editMode, modal: radialOpen, descriptors: cachedEmbedDescriptors })
    }
    if (fleetView) {
      if (br && typeof br.exports?.flesh_get_fleet_rev === 'function') {
        const frev = br.exports.flesh_get_fleet_rev(br.handle) >>> 0
        if (frev !== lastFleetRev) {
          const raw = readWasmJson('flesh_get_fleet_view')
          if (raw !== null && raw !== '') {
            try {
              fleetView.update(JSON.parse(raw))
              lastFleetRev = frev
            } catch {}
          }
        }
      }
      fleetView.sync(frame, uiScale)
    }
    if (feedbackView && typeof br?.exports?.flesh_feedback_progress === 'function') {
      feedbackView.sync(frame, uiScale, br.exports.flesh_feedback_progress(br.handle) >>> 0, lastClickClient.x)
    }
    if (attachedImages && typeof br?.exports?.flesh_zoom_progress === 'function') {
      attachedImages.sync(frame, uiScale, br.exports.flesh_zoom_progress(br.handle) >>> 0)
    }
    statusMarks?.sync(frame, uiScale)
    activityPulse?.sync(frame.runs, scale, uiScale, width, height)
    stepTime?.sync(frame.runs, scale, uiScale)
  }
  let lastClickClient = {
    x: typeof window !== 'undefined' ? window.innerWidth * 0.72 : 900,
    y: typeof window !== 'undefined' ? window.innerHeight * 0.80 : 640,
  }
  let lastBloodCfgPacked = -1
  let lastBloodCursorPct = -1
  function syncBloodConfig() {
    const br = typeof window !== 'undefined' ? window.__fleshWasm : null
    if (!br || typeof br.exports?.flesh_get_blood_config !== 'function' || !bloodFluid?.setConfig) return
    const packed = br.exports.flesh_get_blood_config(br.handle) >>> 0
    const cursorPct = typeof br.exports.flesh_get_blood_cursor_pct === 'function'
      ? br.exports.flesh_get_blood_cursor_pct(br.handle) >>> 0
      : 55
    if (packed === lastBloodCfgPacked && cursorPct === lastBloodCursorPct) return
    lastBloodCfgPacked = packed
    lastBloodCursorPct = cursorPct
    const seepPct = packed & 0xffff
    const spreadPct = (packed >>> 16) & 0xffff
    bloodFluid.setConfig({ seepPct, spreadPct, cursorPct })
  }

  function drainBloodSwells() {
    const br = typeof window !== 'undefined' ? window.__fleshWasm : null
    if (!br || typeof br.exports?.flesh_pop_blood_swell !== 'function' || !bloodFluid) return
    const packed = br.exports.flesh_pop_blood_swell(br.handle)
    if (!packed) return
    const n = typeof packed === 'bigint' ? packed : BigInt(packed)
    if ((n >> 32n) === 0n) return
    const strRaw = Number(n & 0xffffn)
    const dirRaw = Number((n >> 16n) & 0xffffn)
    const dirSigned = dirRaw >= 0x8000 ? dirRaw - 0x10000 : dirRaw
    const strength = Math.max(0.4, Math.min(2.2, strRaw / 100))
    const dirX = Math.max(-2, Math.min(2, dirSigned / 100))
    bloodFluid.swell(lastClickClient.x, lastClickClient.y, { strength, dirX })
  }

  function clearSchedule() {
    if (raf) { cancelAnimationFrame(raf); raf = 0 }
    if (timer) { clearTimeout(timer); timer = 0 }
  }

  function clearAllSchedules() {
    clearSchedule()
    if (fxRaf) { cancelAnimationFrame(fxRaf); fxRaf = 0 }
    if (morphRaf) { cancelAnimationFrame(morphRaf); morphRaf = 0 }
    cancelSmoothScroll()
  }

  function paint(frame) {
    lastInterleaved = !!draw(frame, width, height, scale, { baseInk: ink, overlayInk, showShapes, showLabels })
  }

  function releasePointer() {
    if (detachWindowPointer) {
      const detach = detachWindowPointer
      detachWindowPointer = null
      detach()
    }
    if (pointer === null) return
    const id = pointer
    const wasCaptured = pointerCaptured
    pointer = null
    pointerCaptured = false
    if (!wasCaptured || typeof surface.releasePointerCapture !== 'function') return
    try {
      if (typeof surface.hasPointerCapture !== 'function' || surface.hasPointerCapture(id)) {
        surface.releasePointerCapture(id)
      }
    } catch {}
  }

  function teardown() {
    if (tornDown) return
    tornDown = true
    lastFrame = null
    lastInterleaved = false
    releasePointer()
    cancelRightDrag()
    observer?.disconnect()
    clearAllSchedules()
    textSel?.destroy()
    textSel = null
    bloodFluid?.destroy()
    bloodFluid = null
    radialOverlay?.destroy()
    radialOverlay = null
    tooltip?.destroy()
    tooltip = null
    embedHost?.destroy()
    embedHost = null
    fleetView?.destroy()
    fleetView = null
    feedbackView?.destroy()
    feedbackView = null
    attachedImages?.destroy()
    attachedImages = null
    activityPulse?.destroy()
    stepTime?.destroy()
    statusMarks?.destroy()
    statusMarks = null
    usageBleed = null
    mdPrompt?.destroy()
    mdPrompt = null
    sync?.destroy()
    while (cleanups.length) cleanups.pop()()
    if (typeof window !== 'undefined') {
      if (window.__fleshBlood) window.__fleshBlood = null
      window.__fleshWasm = null
      window.__fleshSetFonts = null
      window.__fleshCheckFx = null
      window.__fleshNav = null
      window.__fleshRedraw = null
    }
    destroyRenderer()
    while (access.firstChild) access.firstChild.remove()
    while (accessOverlay.firstChild) accessOverlay.firstChild.remove()
    removeCreatedOverlays()
    surface.style.cursor = ''
    if (typeof document !== 'undefined' && document.body) document.body.style.cursor = ''
    try { ui?.close() } catch {}
  }

  const CURSOR_MAP = ['', 'col-resize', 'grab', 'grabbing']
  let activeCursor = ''
  function syncCursor() {
    const br = typeof window !== 'undefined' ? window.__fleshWasm : null
    if (!br || typeof br.exports?.flesh_get_cursor !== 'function') return
    const code = br.exports.flesh_get_cursor(br.handle) >>> 0
    const next = CURSOR_MAP[code] || ''
    if (next === activeCursor) return
    activeCursor = next
    surface.style.cursor = next
    if (typeof document !== 'undefined' && document.body) {
      document.body.style.cursor = next
    }
  }

  function failRuntime(err, forceTeardown = false) {
    const isTrap = err instanceof WebAssembly.RuntimeError || !!ui?.dead
    if (isTrap && typeof window !== 'undefined') {
      try { window.__fleshDrafts?.preserve?.() } catch {}
    }
    lastFrame = null
    lastInterleaved = false
    if (forceTeardown || isTrap) teardown()
    else clearAllSchedules()
    fail(err, { isTrap })
  }

  function send(type = 0, mods = 0, a = 0, b = 0, now = performance.now()) {
    if (tornDown || ui.dead || document.hidden) return null
    const mySeq = ++sendSeq
    let frame
    lastFrame = null
    lastInterleaved = false
    try {
      if (type === ev.key) lastInputWasPointer = false
      lastStepNow = now
      frame = ui.step(now, type, mods, a, b)
      if (frame.quit) {
        setText('status', 'Closed')
        setText('counter', `${++serial} · closed`)
        teardown()
        return null
      }
      lastFrame = frame
      if (touchScroll && touchScroll.button !== touchButtonId(frame, touchScroll.pt)) touchScroll.changed = true
      frame.pointerFocus = lastInputWasPointer
      overlayHitRects = collectOverlayHitRects(frame)
      statusMarks?.follow(frame)
      usageBleed?.follow(frame, uiScale)
      paint(frame)
      sync(frame, type === ev.down)
      syncEmbedsAndFleet(frame)
      mdPrompt?.sync(frame, uiScale)
      syncCursor()
      syncBloodConfig()
      drainBloodSwells()
      radialOverlay?.sync()
      syncShield(frame)
      tooltip?.sync(uiScale, width, height)
    } catch (err) {
      failRuntime(err, serial === 0)
      return null
    }
    if (tornDown || ui.dead) return null
    if (sendSeq !== mySeq) return lastFrame
    if (!inFxTick) ensureFxLoop()
    const state = frame.wakeup.kind === 'now' ? 'moving' : frame.wakeup.kind === 'at' ? 'waiting' : 'at rest'
    setText('counter', `${++serial} · ${state}`)
    setText('stats', `${frame.count} shapes · ${frame.runs.length} labels · ${frame.controls.length} HTML controls`)
    clearSchedule()
    if (frame.wakeup.kind === 'now') {
      raf = requestAnimationFrame(() => { raf = 0; send() })
    } else if (frame.wakeup.kind === 'at') {
      const waitMs = clampTimeoutMs(frame.wakeup.deadline - performance.now())
      timer = setTimeout(() => { timer = 0; send() }, waitMs)
    }
    return frame
  }

  function repaintIfInterleaved() {
    if (!lastInterleaved || !lastFrame || tornDown || ui.dead || !(width > 0 && height > 0)) return
    try {
      paint(lastFrame)
    } catch (err) {
      failRuntime(err)
    }
  }

  // Reuses the same timestamp for the preceding `EV.move` and `EV.scroll` so `route_event_tick`
  // never injects a `Tick` between them; an unconsumed scroll leaves `FrameBuffers` untouched.
  function dispatchScroll(movePt, sx, sy) {
    const now = movePt ? performance.now() : lastStepNow
    // Route the scroll before following the new end of a streaming reply.
    // Embedded pages still need separate frames to detect scroll consumption.
    const br = window.__fleshWasm
    if (movePt && captureScroll && br?.exports.flesh_scroll_point) {
      br.exports.flesh_scroll_point(br.handle, movePt[0], movePt[1])
    } else if (movePt && !send(ev.move, 0, movePt[0], movePt[1], now)) return false
    if (tornDown || ui.dead) return false
    const before = !captureScroll && lastFrame ? frameDigest(lastFrame) : null
    const after = send(ev.scroll, 0, sx, sy, now)
    if (!after) return false
    return captureScroll || (before !== null && frameDigest(after) !== before)
  }

  let uiScale = 1
  // Real elements over the canvas are laid out at their real size: a scale() would blur their text in WebKitGTK
  const applyAccessScale = () => {
    // On the root, because notifications, the drop overlay and enlarged pictures lie outside the surface
    document.documentElement?.style?.setProperty?.('--ui-scale', String(uiScale))
    if (lastFrame) mdPrompt?.sync(lastFrame, uiScale)
  }

  function resize(force = false) {
    if (tornDown || ui.dead || document.hidden) return
    const cssW = posFinite(surface.clientWidth)
    const cssH = fixedHeight || posFinite(surface.clientHeight)
    const rawDpr = typeof devicePixelRatio === 'number' ? posFinite(devicePixelRatio) : 0
    const baseDpr = Math.min(rawDpr || 1, 3)
    const nextW = cssW / uiScale
    const nextH = cssH / uiScale
    const nextS = baseDpr * uiScale
    if (!cssW || !cssH || (!force && nextW === width && nextH === height && nextS === scale)) return
    width = nextW
    height = nextH
    scale = nextS
    const pxW = Math.max(1, Math.round(cssW * baseDpr))
    const pxH = Math.max(1, Math.round(cssH * baseDpr))
    for (const canvas of surface.querySelectorAll(':scope > canvas')) {
      canvas.width = pxW
      canvas.height = pxH
    }
    applyAccessScale()
    send(ev.resize, 0, Math.round(width * 16), Math.round(height * 16))
  }

  function readPoint(e) {
    const box = surface.getBoundingClientRect()
    const bw = posFinite(box?.width)
    const bh = posFinite(box?.height)
    if (!bw || !bh) return null
    const x = Math.round(16 * (e.clientX - box.left) * width / bw)
    const y = Math.round(16 * (e.clientY - box.top) * height / bh)
    return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null
  }

  function point(type, e) {
    const pt = readPoint(e)
    if (!pt) return false
    send(type, 0, pt[0], pt[1])
    return true
  }

  try {
    const hasTabIndex = (typeof surface.getAttribute === 'function'
      ? surface.getAttribute('tabindex')
      : surface.attrs?.tabindex) != null
    const addAttrOnce = (node, name, val) => {
      const had = (typeof node.getAttribute === 'function' ? node.getAttribute(name) : node.attrs?.[name]) != null
      if (!had && typeof node.setAttribute === 'function') {
        node.setAttribute(name, val)
        cleanups.push(() => node.removeAttribute?.(name))
      }
    }
    if (!hasTabIndex && typeof surface.setAttribute === 'function') {
      surface.setAttribute('tabindex', '-1')
      cleanups.push(() => surface.removeAttribute?.('tabindex'))
    }
    addAttrOnce(back, 'aria-hidden', 'true')
    addAttrOnce(labelsEl, 'aria-hidden', 'true')
    for (const c of [access, accessOverlay]) {
      addAttrOnce(c, 'translate', 'no')
      if (c.classList && !c.classList.contains('notranslate')) {
        c.classList.add('notranslate')
        cleanups.push(() => c.classList.remove('notranslate'))
      }
    }
    sync = semantics(access, accessOverlay, send, (id, op, anchor, caret, text, basis) => {
      if (tornDown || ui.dead) return false
      lastFrame = null
      lastInterleaved = false
      try {
        const ok = ui.edit(performance.now(), id, op, anchor, caret, text, basis)
        send()
        return ok
      } catch (err) {
        failRuntime(err)
        return false
      }
    }, () => lastInputWasPointer, () => uiScale)
    mdPrompt = createMarkdownPromptOverlay(
      surface,
      overlayLabels,
      () => {
        if (!tornDown && !ui.dead) send(EV.tick, 0, 0, 0)
      },
      null,
    )
    const embedsLayer = el('embeds')
    if (embedsLayer) {
      const embedApiFetch = (path, opts) => (typeof window !== 'undefined' && typeof window.__fleshApiFetch === 'function')
        ? window.__fleshApiFetch(path, opts)
        : fetch(path, opts)
      embedHost = createEmbedHost({
        container: embedsLayer,
        apiFetch: embedApiFetch,
        onMeasured: (slot, h16) => {
          const br = typeof window !== 'undefined' ? window.__fleshWasm : null
          if (!br || typeof br.exports?.flesh_embed_measured !== 'function') return
          if ((br.exports.flesh_embed_measured(br.handle, slot, h16) >>> 0) === 1 && !tornDown && !ui.dead) {
            send(EV.tick, 0, 0, 0)
          }
        },
        onEvent: evObj => {
          if (pushWasmJson('flesh_embed_event', evObj) === 1 && !tornDown && !ui.dead) {
            send(EV.tick, 0, 0, 0)
            window.__fleshOnStep?.()
          }
        },
        onScrollBubble: info => {
          if (tornDown || ui.dead || !info) return
          const pt = readPoint({ clientX: info.clientX, clientY: info.clientY })
          const mult = info.deltaMode === 1 ? 28 : info.deltaMode === 2 ? (height || 600) * uiScale * 0.85 : 1
          const sx = clampI32(-info.dx * mult * 16 / uiScale)
          const sy = clampI32(-info.dy * mult * 16 / uiScale)
          if (sx !== 0 || sy !== 0) dispatchScroll(pt, sx, sy)
        },
        onFrameMenu: at => {
          if (tornDown || ui.dead || radialOverlay?.isOpen()) return
          const pt = readPoint(at)
          if (!pt) return
          for (const type of ['move', 'down', 'up']) send(EV[type], rightMod, pt[0], pt[1])
        },
      })
      feedbackView = createFeedbackView({
        container: embedsLayer,
        apiFetch: embedApiFetch,
        onEvent: h16 => {
          const br = typeof window !== 'undefined' ? window.__fleshWasm : null
          if (tornDown || ui.dead || typeof br?.exports?.flesh_feedback_event !== 'function') return
          br.exports.flesh_feedback_event(br.handle, h16)
          send(EV.tick, 0, 0, 0)
          window.__fleshOnStep?.()
        },
      })
      const attachedLayer = document.createElement('div')
      attachedLayer.id = 'attached'
      accessOverlay.before(attachedLayer)
      attachedImages = createAttachmentImages({
        container: attachedLayer,
        apiFetch: embedApiFetch,
        // Not during the frame that asked for it
        onHeight: h16 => queueMicrotask(() => {
          const br = typeof window !== 'undefined' ? window.__fleshWasm : null
          if (tornDown || ui.dead || typeof br?.exports?.flesh_zoom_height !== 'function') return
          br.exports.flesh_zoom_height(br.handle, h16)
          send(EV.tick, 0, 0, 0)
          window.__fleshOnStep?.()
        }),
      })
      const markLayer = id => Object.assign(document.createElement('div'), { id, ariaHidden: 'true' })
      const marksUnder = markLayer('marks'), marksOver = markLayer('marks-over')
      embedsLayer.after(marksUnder)
      accessOverlay.before(marksOver)
      activityPulse = createActivityPulse(marksUnder, marksOver)
      stepTime = createStepTime(marksUnder, marksOver)
      statusMarks = createStatusMarks({
        under: marksUnder, over: marksOver, still: () => reducedMotion.matches, read: readStatusMark,
      })
      usageBleed = createUsageBleed({ el: marksUnder, still: () => reducedMotion.matches })
      const setMotion = () => {
        const br = window.__fleshWasm
        if (tornDown || ui.dead || typeof br?.exports?.flesh_set_motion !== 'function') return
        if ((br.exports.flesh_set_motion(br.handle, reducedMotion.matches ? 0 : 1) >>> 0) === 1) window.__fleshRedraw?.()
      }
      listen(reducedMotion, 'change', setMotion)
      setMotion()
      fleetView = createFleetView({
        container: embedsLayer,
        marks: statusMarks,
        onEvent: evObj => {
          if (pushWasmJson('flesh_fleet_event', evObj) === 1 && !tornDown && !ui.dead) {
            send(EV.tick, 0, 0, 0)
            window.__fleshOnStep?.()
          }
        },
      })
    }
    bloodFluid = createBloodFluid(el('blood-fluid'))
    if (statusMarks) bloodFluid?.setLeaks?.(statusMarks.leaks, usageBleed.leaks)
    if (typeof window !== 'undefined') window.__fleshBlood = bloodFluid
    radialOverlay = createRadialOverlay(surface, () => uiScale)
    tooltip = createTooltip(surface)
    let lastBloodX = NaN
    let lastBloodY = NaN
    listen(window, 'pointermove', e => {
      if (tornDown || ui.dead || !bloodFluid || radialOverlay?.isOpen()) return
      if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return
      if (!Number.isNaN(lastBloodX)) {
        bloodFluid.stir?.(e.clientX, e.clientY, e.clientX - lastBloodX, e.clientY - lastBloodY)
      }
      lastBloodX = e.clientX
      lastBloodY = e.clientY
    }, { passive: true })
    listen(window, 'pointerleave', () => { lastBloodX = NaN; lastBloodY = NaN }, { passive: true })
    listen(window, 'blur', () => { lastBloodX = NaN; lastBloodY = NaN })
    textSel = createTextSelectionOverlay(
      surface,
      access,
      () => lastFrame,
      () => {
        if (!tornDown && !ui.dead) send(EV.tick, 0, 0, 0)
        mdPrompt?.textarea?.focus({ preventScroll: true })
      },
      () => uiScale,
    )
    setText('status', `Blood / Wasm / ${kind}`)
    setText('renderer', kind === 'WebGPU' ? 'WebGPU uses the shared WGSL shader' : 'Canvas 2D draws the shapes here')
    let held = null
    // Blood scopes button ids to their card (including the prompt id). Keep the
    // meaning too: a toggle or a reused row can change under a stationary finger.
    const containsPoint = ([x, y, w, h], [px, py]) =>
      px >= x * 16 && px < (x + w) * 16 && py >= y * 16 && py < (y + h) * 16
    const buttonAt = pt => {
      let hit = null
      for (const c of lastFrame?.controls ?? []) {
        if (c.role !== ROLE.button && c.role !== ROLE.switch) continue
        if (!containsPoint(c.rect, pt)) continue
        if (!hit || (c.flags & CTRL_OVERLAY) || !(hit.flags & CTRL_OVERLAY)) hit = c
      }
      return hit
    }
    // The queue header id includes its waiting ids and current selection.
    // Reflow may move a row, but a different batch invalidates a held pick.
    const queueBatch = button => /^(Select queued message|Deselect message #)/.test(button?.name) || /^(Select queued message|Deselect message #)/.test(button?.value)
      ? lastFrame?.controls.find(c => c.value === 'Select all queued messages' || c.name === 'Select all queued messages')?.id
      : undefined
    const finishButton = (start, e, touch) => {
      const { button, pt, x, y } = start
      const now = buttonAt(pt)
      // A deferred Down on empty space must never press a newly arrived button.
      if (!button && !(touch && now)) return false
      const away = Math.hypot(e.clientX - x, e.clientY - y) > 8
      const end = readPoint(e)
      if (!end || (away && (touch || !button || !containsPoint(button.rect, end)))) {
        if (!touch) send(ev.cancel)
        return true
      }
      const current = button && lastFrame?.controls.find(c => c.id === button.id)
      if (!current || start.batch !== queueBatch(current) || current.role !== button.role || current.name !== button.name ||
          current.value !== button.value || current.flags !== button.flags ||
          (current.flags & A11Y_FLAG.disabled) || current.rect[2] <= 0 || current.rect[3] <= 0) {
        if (!touch) send(ev.cancel)
        if (!(button?.flags & A11Y_FLAG.disabled)) window.dispatchEvent(new Event('flesh-press-changed'))
        return true
      }
      // Preserve the usual Down/Up pair (including controls that act on Down).
      // After a reflow use the same id-based activation as keyboard navigation.
      if (now?.id === button.id && buttonAt(end)?.id === button.id) return false
      if (!touch) send(ev.cancel)
      const id = button.id
      send(ev.access, A11Y_ACT.press, Number(id & 0xffffffffn), Number(id >> 32n))
      return true
    }
    let rightDragId = null
    let rightDragCaptured = false
    let rightDragWindowCleanup = null
    const rightMod = 1 << 16
    const releaseRightDrag = () => {
      if (rightDragWindowCleanup) {
        const fn = rightDragWindowCleanup
        rightDragWindowCleanup = null
        fn()
      }
      if (rightDragId === null) return
      const id = rightDragId
      const cap = rightDragCaptured
      rightDragId = null
      rightDragCaptured = false
      if (cap && typeof surface.releasePointerCapture === 'function') {
        try {
          if (typeof surface.hasPointerCapture !== 'function' || surface.hasPointerCapture(id)) {
            surface.releasePointerCapture(id)
          }
        } catch {}
      }
    }
    cancelRightDrag = releaseRightDrag
    const commitRadialToWasm = action => {
      const br = typeof window !== 'undefined' ? window.__fleshWasm : null
      if (!br || typeof br.exports?.flesh_radial_commit !== 'function') return false
      const bytes = encoder.encode(action || '')
      const cap = Math.max(1, bytes.length)
      const ptr = br.exports.blood_alloc(cap, 1) >>> 0
      if (!ptr) return false
      try {
        if (bytes.length > 0) new Uint8Array(br.exports.memory.buffer, ptr, bytes.length).set(bytes)
        br.exports.flesh_radial_commit(br.handle, ptr, bytes.length)
      } finally {
        br.exports.blood_free(ptr, cap)
      }
      if (!tornDown && !ui.dead) {
        send(EV.tick, 0, 0, 0)
        window.__fleshOnStep?.()
      }
      return true
    }
    const dismissMenu = () => {
      releaseRightDrag()
      radialOverlay.cancel()
      commitRadialToWasm('')
    }
    listen(window, 'keydown', e => {
      if (e.key !== 'Escape' || !radialOverlay?.isOpen()) return
      e.preventDefault()
      e.stopImmediatePropagation()
      dismissMenu()
    }, true)
    const onRightPointerUp = e => {
      if (rightDragId === null || e.pointerId !== rightDragId) return
      releaseRightDrag()
      if (radialOverlay?.isOpen()) {
        const act = radialOverlay.commit(e.clientX, e.clientY)
        // If destructive action entered double-confirmation state, keep overlay open for explicit click
        if (radialOverlay.isOpen()) return
        if (commitRadialToWasm(act)) return
      }
      const pt = readPoint(e)
      if (pt) {
        send(ev.move, rightMod, pt[0], pt[1])
        send(ev.up, rightMod, pt[0], pt[1])
      } else {
        send(ev.cancel)
      }
    }
    const press = (pt, target) => {
      const frame = send(ev.down, 0, pt[0], pt[1])
      if (frame && !tornDown && !access.contains(target) && !accessOverlay.contains(target)
          && (!frame.focus || (!access.contains(document.activeElement) && !accessOverlay.contains(document.activeElement)))
          && document.activeElement !== surface) {
        surface.focus?.({ preventScroll: true })
      }
    }
    const onPointerUp = e => {
      if (pointer === e.pointerId && textSel?.onPointerUp(e)) {
        held = null
        const pressed = !touchScroll || touchScroll.dragging
        touchScroll = null
        releasePointer()
        if (pressed) send(ev.cancel)
        return
      }
      if (rightDragId !== null && e.pointerId === rightDragId) {
        onRightPointerUp(e)
        return
      }
      if (pointer === null || pointer !== e.pointerId) return
      const touch = touchScroll
      const start = held
      held = null
      touchScroll = null
      releasePointer()
      if (touch?.scrolling) return
      if (start && !touch?.dragging && finishButton(start, e, touch)) return
      if (touch && !touch.dragging) press(touch.pt, touch.target)
      if (!point(ev.up, e)) send(ev.cancel)
    }
    const onPointerCancel = e => {
      if (rightDragId !== null && e.pointerId === rightDragId) {
        if (radialOverlay?.isOpen()) return dismissMenu()
        releaseRightDrag()
        send(ev.cancel)
        return
      }
      if (pointer === null || e.pointerId !== pointer) return
      textSel?.clear()
      held = null
      touchScroll = null
      releasePointer()
      send(ev.cancel)
    }
    const triggerNavStep = dir => {
      const br = typeof window !== 'undefined' ? window.__fleshWasm : null
      if (!br || typeof br.exports?.flesh_nav_step !== 'function') return false
      const moved = (br.exports.flesh_nav_step(br.handle, dir) >>> 0) === 1
      if (moved) window.__fleshRedraw?.()
      return moved
    }
    window.__fleshNav = triggerNavStep
    // Keep side buttons out of drag handlers and browser history. Cancelling
    // pointerdown suppresses compatibility mouse events, so only stop it here.
    const handleSideButton = e => {
      if (tornDown || ui.dead || (e.button !== 3 && e.button !== 4)) return
      if (e.type !== 'pointerdown') e.preventDefault()
      e.stopImmediatePropagation()
      if (e.type === 'mouseup') triggerNavStep(e.button === 3 ? -1 : 1)
    }
    for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'auxclick']) {
      listen(window, type, handleSideButton, true)
    }
    const handleSurfacePointerDown = (e, fromOverlayCapture = false) => {
      if (tornDown) return
      if (Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) {
        lastClickClient.x = e.clientX
        lastClickClient.y = e.clientY
      }
      lastInputWasPointer = true
      access.classList.add('pointer-focus')
      accessOverlay.classList.add('pointer-focus')
      // Double-confirmation radial click handler (when waiting for explicit Confirm / Cancel click)
      if (e.button !== 2 && radialOverlay?.isOpen() && rightDragId === null) {
        e.preventDefault()
        const act = radialOverlay.commit(e.clientX, e.clientY)
        if (radialOverlay.isOpen()) return
        commitRadialToWasm(act)
        return
      }
      // Right-click-hold-drag radial pie context menu!
      if (e.button === 2 && e.isPrimary && !isNativeEditable(e.target)) {
        e.preventDefault()
        const pt = readPoint(e)
        if (!pt) return
        releaseRightDrag()
        let captured = false
        if (typeof surface.setPointerCapture === 'function') {
          try {
            surface.setPointerCapture(e.pointerId)
            captured = true
          } catch {}
        }
        rightDragId = e.pointerId
        rightDragCaptured = captured
        if (!captured) {
          const onMoveWin = ev2 => {
            if (rightDragId !== ev2.pointerId) return
            if (radialOverlay?.isOpen()) {
              radialOverlay.onMove(ev2.clientX, ev2.clientY)
              return
            }
            const p2 = readPoint(ev2)
            if (p2) send(ev.move, rightMod, p2[0], p2[1])
          }
          const capture = { capture: true }
          window.addEventListener('pointermove', onMoveWin, capture)
          window.addEventListener('pointerup', onRightPointerUp, capture)
          window.addEventListener('pointercancel', onPointerCancel, capture)
          rightDragWindowCleanup = () => {
            window.removeEventListener('pointermove', onMoveWin, capture)
            window.removeEventListener('pointerup', onRightPointerUp, capture)
            window.removeEventListener('pointercancel', onPointerCancel, capture)
          }
        }
        // Keep the frame inert through the native contextmenu. WebKit otherwise
        // sends that same press to the iframe after the menu has disappeared.
        if (radialOverlay?.isOpen()) return
        send(ev.move, 0, pt[0], pt[1])
        send(ev.down, rightMod, pt[0], pt[1])
        return
      }
      if (pointer !== null || e.button !== 0 || !e.isPrimary) return
      if (!fromOverlayCapture && isEmbedTarget(e.target)) return
      if (!fromOverlayCapture && isNativeEditable(e.target)) {
        textSel?.clear()
        if (point(ev.down, e)) send(ev.cancel)
        return
      }
      if (e.target?.closest?.('.flesh-cite-pill')) return
      e.preventDefault()
      const pt = readPoint(e)
      if (!pt) return
      if (!fromOverlayCapture) textSel?.onPointerDown(e)
      // Some Blood controls apply a value immediately on Down, even if a
      // subsequent Cancel arrives. Defer touch Down until tap or drag intent.
      const pressTarget = fromOverlayCapture ? surface : e.target
      const hit = buttonAt(pt)
      held = { button: hit, batch: queueBatch(hit), pt, x: e.clientX, y: e.clientY }
      touchScroll = e.pointerType === 'touch'
        ? { x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY, target: pressTarget, pt, button: touchButtonId(lastFrame, pt) }
        : null
      let captured = false
      if (typeof surface.setPointerCapture === 'function') {
        try {
          surface.setPointerCapture(e.pointerId)
          captured = true
        } catch {}
      }
      pointer = e.pointerId
      pointerCaptured = captured
      if (!captured) {
        const capture = { capture: true }
        window.addEventListener('pointerup', onPointerUp, capture)
        window.addEventListener('pointercancel', onPointerCancel, capture)
        detachWindowPointer = () => {
          window.removeEventListener('pointerup', onPointerUp, capture)
          window.removeEventListener('pointercancel', onPointerCancel, capture)
        }
      }
      if (!touchScroll) press(pt, pressTarget)
    }
    listen(surface, 'pointerdown', e => handleSurfacePointerDown(e, false))
    // Capture-phase overlay guard: Blood overlays (`composer`, trays, pickers, edit toolbar, radial)
    // paint visually above `.flesh-embed` / `.flesh-fleet`; intercept hits before embeds swallow them.
    listen(surface, 'pointerdown', e => {
      if (tornDown || !isEmbedTarget(e.target) || !isOverlayHit(e.clientX, e.clientY)) return
      e.stopPropagation()
      handleSurfacePointerDown(e, true)
    }, true)
    listen(surface, 'click', e => {
      if (tornDown || !isEmbedTarget(e.target) || !isOverlayHit(e.clientX, e.clientY)) return
      e.stopPropagation()
      e.preventDefault()
    }, true)
    listen(surface, 'dblclick', e => {
      if (tornDown || !isEmbedTarget(e.target) || !isOverlayHit(e.clientX, e.clientY)) return
      e.stopPropagation()
      e.preventDefault()
    }, true)
    listen(surface, 'contextmenu', e => {
      if (tornDown || !isEmbedTarget(e.target) || !isOverlayHit(e.clientX, e.clientY)) return
      e.stopPropagation()
      e.preventDefault()
    }, true)
    // Coalesce high-frequency pointermove events (e.g. 1000Hz mice on Linux WebKitGTK) to 1 per rAF
    let pendingMovePt = null
    let pendingMoveRaf = 0
    const flushPendingMove = () => {
      if (pendingMoveRaf) {
        cancelAnimationFrame(pendingMoveRaf)
        pendingMoveRaf = 0
      }
      if (!pendingMovePt || tornDown || ui.dead) {
        pendingMovePt = null
        return
      }
      const pt = pendingMovePt
      pendingMovePt = null
      send(ev.move, 0, pt[0], pt[1])
    }
    cleanups.push(() => {
      if (pendingMoveRaf) cancelAnimationFrame(pendingMoveRaf)
      pendingMoveRaf = 0
      pendingMovePt = null
    })
    const handleSurfacePointerMove = (e, fromOverlayCapture = false) => {
      if (radialOverlay?.isOpen()) {
        radialOverlay.onMove(e.clientX, e.clientY)
        return
      }
      if (rightDragId !== null && e.pointerId === rightDragId) {
        const pt = readPoint(e)
        if (pt) send(ev.move, rightMod, pt[0], pt[1])
        return
      }
      if (!fromOverlayCapture && (isNativeEditable(e.target) || isEmbedTarget(e.target))) return
      if (!fromOverlayCapture && textSel?.onPointerMove(e)) return
      if (touchScroll && pointer === e.pointerId) {
        const dxTotal = e.clientX - touchScroll.x
        const dyTotal = e.clientY - touchScroll.y
        if (!touchScroll.scrolling && !touchScroll.dragging) {
          if (Math.hypot(dxTotal, dyTotal) <= 8) return
          textSel?.clear()
          // The current ABI exposes flesh_slider's 28px input row as a
          // group. Only lock to it for an unambiguous horizontal gesture.
          const [px, py] = touchScroll.pt
          const slider = !touchScroll.changed && touchScroll.button == null && Math.abs(dxTotal) > Math.abs(dyTotal) * 1.5 &&
            lastFrame?.controls.some(({ role, rect: [x, y, w, h] }) =>
              role === ROLE.group && h === 28 && w >= 150 &&
              px >= x * 16 && px <= (x + w) * 16 && py >= y * 16 && py <= (y + h) * 16)
          if (slider) {
            touchScroll.dragging = true
            press(touchScroll.pt, touchScroll.target)
          } else {
            touchScroll.scrolling = true
          }
        }
        if (touchScroll.scrolling) {
          const dx = e.clientX - touchScroll.lastX
          const dy = e.clientY - touchScroll.lastY
          touchScroll.lastX = e.clientX
          touchScroll.lastY = e.clientY
          const sx = clampI32(dx * 16 / uiScale)
          const sy = clampI32(dy * 16 / uiScale)
          if (sx !== 0 || sy !== 0) {
            dispatchScroll(touchScroll.pt, sx, sy)
          }
          return
        }
      }
      if (e.isPrimary && (pointer === null || e.pointerId === pointer)) {
        const pt = readPoint(e)
        if (!pt) return
        pendingMovePt = pt
        if (smoothRaf) smoothPt = pt
        if (!pendingMoveRaf) {
          pendingMoveRaf = requestAnimationFrame(flushPendingMove)
        }
      }
    }
    listen(surface, 'pointermove', e => handleSurfacePointerMove(e, false))
    listen(surface, 'pointermove', e => {
      if (tornDown || !isEmbedTarget(e.target) || !isOverlayHit(e.clientX, e.clientY)) return
      e.stopPropagation()
      handleSurfacePointerMove(e, true)
    }, true)
    listen(surface, 'pointerup', e => {
      if (tornDown || !isEmbedTarget(e.target) || !isOverlayHit(e.clientX, e.clientY)) return
      e.stopPropagation()
      flushPendingMove()
      onPointerUp(e)
    }, true)
    listen(surface, 'pointerup', e => {
      flushPendingMove()
      onPointerUp(e)
    })
    listen(surface, 'dblclick', e => {
      if (tornDown || ui.dead || isNativeEditable(e.target) || isEmbedTarget(e.target)) return
      textSel?.onDblClick(e)
    })
    listen(surface, 'contextmenu', e => {
      if (tornDown || ui.dead) return
      if (isNativeEditable(e.target) || isEmbedTarget(e.target)) return
      // Suppress OS browser context menu so our right-click-hold-drag radial pie menu owns it!
      e.preventDefault()
    })
    listen(surface, 'pointerleave', () => {
      if (pointer === null) {
        cancelSmoothScroll()
        send(ev.move, 0, -16, -16)
        syncCursor()
      }
    })
    listen(surface, 'lostpointercapture', onPointerCancel)
    listen(surface, 'pointercancel', onPointerCancel)
    let lastFineWheelMs = -Infinity
    const tickSmoothScroll = now => {
      smoothRaf = 0
      if (tornDown || ui.dead) return
      const dt = smoothLastMs ? Math.min(0.05, Math.max(0.001, (now - smoothLastMs) / 1000)) : 1 / 60
      smoothLastMs = now
      const k = 1 - Math.exp(-16 * dt)
      // Below 0.25 px flush the rest. Otherwise move at least one wire unit so high refresh rates never stall.
      const take = rem => Math.abs(rem) < 4 ? clampI32(rem) : clampI32(rem * k) || Math.sign(rem)
      const sx = take(smoothRemX)
      const sy = take(smoothRemY)
      smoothRemX -= sx
      smoothRemY -= sy
      if ((sx !== 0 || sy !== 0) && !dispatchScroll(smoothPt, sx, sy)) {
        cancelSmoothScroll()
        return
      }
      if (tornDown || ui.dead) return
      // What is left under half a unit cannot be sent yet; it carries into the next notch.
      if (Math.abs(smoothRemX) > 0.5 || Math.abs(smoothRemY) > 0.5) {
        smoothRaf = requestAnimationFrame(tickSmoothScroll)
      } else {
        smoothLastMs = 0
      }
    }
    listen(window, 'pointerdown', cancelSmoothScroll, true)
    listen(window, 'blur', cancelSmoothScroll)
    listen(window, 'keydown', e => {
      if (e.key === 'PageUp' || e.key === 'PageDown' || e.key === 'Home' || e.key === 'End' || e.key === 'Escape') {
        cancelSmoothScroll()
      }
    }, true)
    const handleSurfaceWheel = e => {
      if (tornDown || ui.dead || e.defaultPrevented || e.ctrlKey || e.metaKey) return
      if (e.target && e.target.tagName === 'TEXTAREA' && e.target.scrollHeight > e.target.clientHeight) return
      // Read deltaMode first: Firefox reports pixel deltas when the deltas are read before it.
      const mode = e.deltaMode
      if (!Number.isFinite(e.deltaX) || !Number.isFinite(e.deltaY)) return
      const mult = mode === 1 ? 28 : mode === 2 ? (height || 600) * uiScale * 0.85 : 1
      // EV_SCROLL uses content-motion sign (+a content right, +b content down); DOM wheel is viewport-offset.
      const dx = -e.deltaX * mult * 16 / uiScale
      const dy = -e.deltaY * mult * 16 / uiScale
      if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return
      // Large steps are wheel notches, unless they continue a trackpad stream (a fast flick).
      const nowMs = performance.now()
      const large = Math.max(Math.abs(e.deltaX), Math.abs(e.deltaY)) >= 40
      const notch = mode !== 0 || (large && nowMs - lastFineWheelMs > 120)
      if (!notch) lastFineWheelMs = nowMs
      if (dx * smoothRemX < 0) smoothRemX = 0
      if (dy * smoothRemY < 0) smoothRemY = 0
      const pt = readPoint(e)
      // Without captureScroll the page needs a synchronous consumed/unconsumed answer, so never defer.
      if (notch && captureScroll && !reducedMotion.matches) {
        smoothRemX += dx
        smoothRemY += dy
        smoothPt = pt
        if (!smoothRaf) smoothRaf = requestAnimationFrame(tickSmoothScroll)
        textSel?.clear()
        e.preventDefault()
        return
      }
      if (smoothRaf) smoothPt = pt
      if (dx * fineRemX < 0) fineRemX = 0
      if (dy * fineRemY < 0) fineRemY = 0
      fineRemX += dx
      fineRemY += dy
      const sx = clampI32(fineRemX)
      const sy = clampI32(fineRemY)
      fineRemX -= sx
      fineRemY -= sy
      if (sx === 0 && sy === 0) {
        if (captureScroll) e.preventDefault()
        return
      }
      if (dispatchScroll(pt, sx, sy)) {
        textSel?.clear()
        e.preventDefault()
      }
    }
    listen(surface, 'wheel', e => {
      if (tornDown || ui.dead || !isEmbedTarget(e.target) || !isOverlayHit(e.clientX, e.clientY)) return
      e.stopPropagation()
      handleSurfaceWheel(e)
    }, { capture: true, passive: false })
    listen(surface, 'wheel', handleSurfaceWheel, { passive: false })
    const isRootTarget = node => !node || node === window || node === document
      || (document.body != null && node === document.body)
      || (document.documentElement != null && node === document.documentElement)
    const inSurface = node => !!node && (surface.contains(node) || access.contains(node) || accessOverlay.contains(node))
    // Submit button: Queue exactly while Ctrl/Cmd is held, Steer otherwise. `flesh_set_submit_armed` decides
    // what a click does and is set at once; the morph (0.0 -> 1.0) only animates towards it.
    const modifiers = createModifierTracker()
    let morphCur = 0
    let morphTarget = 0
    let morphLastMs = 0
    const isPromptFocused = () => {
      const active = document.activeElement
      if (!active || !isTextTarget(active) || !inSurface(active)) return false
      if (active.classList?.contains('flesh-md-area')) return true
      return isPromptLabel(active.getAttribute?.('aria-label') || active.placeholder)
    }
    const tickMorph = now => {
      morphRaf = 0
      if (tornDown || ui.dead) return
      const dt = morphLastMs ? Math.min(48, Math.max(4, now - morphLastMs)) : 16
      morphLastMs = now
      const stepAmt = dt / 120
      if (morphCur < morphTarget) morphCur = Math.min(morphTarget, morphCur + stepAmt)
      else if (morphCur > morphTarget) morphCur = Math.max(morphTarget, morphCur - stepAmt)
      const br = typeof window !== 'undefined' ? window.__fleshWasm : null
      if (br && typeof br.exports?.flesh_set_submit_morph === 'function') {
        br.exports.flesh_set_submit_morph(br.handle, Math.round(morphCur * 1000))
        send(EV.tick, 0, 0, 0)
      }
      if (Math.abs(morphCur - morphTarget) > 0.001) {
        morphRaf = requestAnimationFrame(tickMorph)
      } else {
        morphLastMs = 0
      }
    }
    // Typing in another field or a terminal (Ctrl+C) leaves the button alone. Focus on the canvas counts,
    // because pressing the button itself takes focus from the prompt.
    const ownsSubmit = () => {
      const active = document.activeElement
      return isPromptFocused() || !active || (!isTextTarget(active) && !isEmbedTarget(active))
    }
    const updateMorphTarget = () => {
      if (tornDown || ui.dead) return
      const next = (modifiers.held && ownsSubmit()) ? 1 : 0
      if (next === morphTarget) return
      morphTarget = next
      const br = typeof window !== 'undefined' ? window.__fleshWasm : null
      if (typeof br?.exports?.flesh_set_submit_armed === 'function') {
        br.exports.flesh_set_submit_armed(br.handle, next)
        send(EV.tick, 0, 0, 0)
      }
      if (!morphRaf) {
        morphLastMs = 0
        morphRaf = requestAnimationFrame(tickMorph)
      }
    }
    const syncModifiers = e => {
      modifiers.sync(e)
      updateMorphTarget()
    }
    for (const type of ['keydown', 'keyup', 'pointermove', 'pointerdown']) listen(window, type, syncModifiers, true)
    listen(document, 'focusin', () => updateMorphTarget())
    listen(document, 'focusout', () => setTimeout(updateMorphTarget, 0))
    listen(window, 'keydown', e => {
      if (tornDown || ui.dead) return
      const inTerminalEmbed = !!e.target?.closest?.('.flesh-embed[data-kind="terminal"]')
      const inEmbed = isEmbedTarget(e.target)
      // Global FLESH app shortcuts (forwarded to Blood unless focused inside a terminal embed;
      // on held key repeats, still suppress browser defaults without double-dispatching)
      if (!e.defaultPrevented && !e.isComposing && !inTerminalEmbed) {
        const br = typeof window !== 'undefined' ? window.__fleshWasm : null
        const dispatchShortcut = code => {
          if (!br || typeof br.exports?.flesh_dispatch_shortcut !== 'function') return false
          const ok = (br.exports.flesh_dispatch_shortcut(br.handle, code) >>> 0) === 1
          if (ok) {
            send(EV.tick, 0, 0, 0)
            window.__fleshOnStep?.()
          }
          return ok
        }
        const fire = code => {
          e.preventDefault()
          if (!e.repeat) dispatchShortcut(code)
        }
        const mod = (e.metaKey || e.ctrlKey) && !e.altKey
        const k = typeof e.key === 'string' ? e.key.toLowerCase() : ''
        if (mod && !e.shiftKey && k === 'k') { fire(1); return }
        if (mod && !e.shiftKey && k === 'b') { fire(2); return }
        if (mod && !e.shiftKey && e.key === '\\') { fire(3); return }
        if (mod && !e.shiftKey && k === 'j') { fire(4); return }
        if (mod && e.shiftKey && k === 'e') { fire(5); return }
        if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && !isNativeEditable(e.target)) {
          if (e.key === 'ArrowUp') { fire(6); return }
          if (e.key === 'ArrowDown') { fire(7); return }
        }
      }
      if (inEmbed) return
      if (!isTextTarget(e.target) && textSel?.onKeyDown(e)) return
      const noMod = !e.metaKey && !e.ctrlKey && !e.altKey
      let needKeyModeSync = false
      if (noMod && !e.isComposing && !e.defaultPrevented && (e.key === 'Tab' || (!isTextTarget(e.target) && isNavKey(e.key)))) {
        needKeyModeSync = lastInputWasPointer
        lastInputWasPointer = false
        access.classList.remove('pointer-focus')
        accessOverlay.classList.remove('pointer-focus')
      }
      const syncKeyMode = () => {
        if (needKeyModeSync && !tornDown && !ui.dead) {
          needKeyModeSync = false
          send(ev.key, 0, 0)
        }
      }
      // Standard browser Back/Forward keyboard shortcuts: Alt+ArrowLeft / Alt+ArrowRight, Cmd+[ / Cmd+]
      if (!e.defaultPrevented && !e.isComposing && !e.repeat) {
        if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !isNativeEditable(e.target)) {
          if (e.key === 'ArrowLeft') {
            e.preventDefault()
            triggerNavStep(-1)
            return
          }
          if (e.key === 'ArrowRight') {
            e.preventDefault()
            triggerNavStep(1)
            return
          }
        }
        if (e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
          if (e.key === '[') {
            e.preventDefault()
            triggerNavStep(-1)
            return
          }
          if (e.key === ']') {
            e.preventDefault()
            triggerNavStep(1)
            return
          }
        }
      }
      // Universal top-down Escape dismissal:
      //   1. Clear active text selection / Cite pill first if present
      //   2. Cancel any in-flight right-click radial drag and forward Escape to Blood's GlobalEscape stack
      if (!e.defaultPrevented && !e.isComposing && noMod && e.key === 'Escape') {
        if (textSel?.onKeyDown(e)) {
          e.preventDefault()
          return
        }
        if (rightDragId !== null) {
          releaseRightDrag()
        }
        if (inSurface(e.target) || isRootTarget(e.target) || e.target?.closest?.('.flesh-md-wrap')) {
          e.preventDefault()
          if (!e.repeat) send(ev.key, 0, 27)
          return
        }
      }
      // Forward Enter (steer default), Ctrl/Cmd+Enter (queue), and autocomplete nav keys from focused text inputs.
      if (!e.defaultPrevented && !e.isComposing && !e.altKey && !e.shiftKey
          && isTextTarget(e.target) && inSurface(e.target)) {
        const br = window.__fleshWasm
        const nav = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? 2
          : e.key === 'Tab' || e.key === 'Enter' ? 3 : 0
        // The real textarea owns focus. Dispatch directly, before Enter can steer.
        if (nav && noMod && !e.target.isComposing?.() && br?.exports.flesh_completion_key &&
            (e.target === mdPrompt?.textarea || e.target.placeholder?.startsWith('Jump to thread')) &&
            br.exports.flesh_has_autocomplete(br.handle)) {
          e.preventDefault()
          if (!e.repeat || nav !== 3) {
            br.exports.flesh_completion_key(br.handle, nav)
            send(EV.tick, 0, 0, 0)
            window.__fleshOnStep?.()
          }
          return
        }
        if (e.key === 'Enter') {
          e.preventDefault()
          if (e.target === mdPrompt?.textarea) mdPrompt.syncIfDirty?.()
          if (!e.repeat) send(ev.key, modifiers.held ? 1 : 0, 13)
          return
        }
      }
      if (e.defaultPrevented || !noMod || e.isComposing) return
      if (isTextTarget(e.target)) { syncKeyMode(); return }
      if (e.key === 'PageDown' || e.key === 'PageUp') {
        syncKeyMode()
        if (e.shiftKey) return
        const active = document.activeElement
        if (active && !isRootTarget(active) && !inSurface(active)) return
        if (!inSurface(e.target) && !(captureScroll && isRootTarget(e.target))) return
        // PageDown scrolls the viewport down -> negative EV_SCROLL content-motion delta.
        const delta = (e.key === 'PageDown' ? -1 : 1) * Math.round((height || 600) * 0.85)
        const sy = clampI32(delta * 16)
        if (sy === 0) return
        if (dispatchScroll([Math.round(width * 8), Math.round(height * 8)], 0, sy)) {
          e.preventDefault()
        }
        return
      }
      if (access.contains(e.target) || accessOverlay.contains(e.target)) { syncKeyMode(); return }
      const active = document.activeElement
      const targetIn = inSurface(e.target)
      const activeIn = inSurface(active)
      const ownsKeys = (targetIn || (captureScroll && isRootTarget(e.target)))
        && (!active || activeIn || (captureScroll && isRootTarget(active)))
        && (targetIn || !isInteractiveOutside(e.target))
        && (!active || activeIn || !isInteractiveOutside(active))
      if (!ownsKeys) { syncKeyMode(); return }
      if (e.key === 'Escape') {
        e.preventDefault()
        if (!e.repeat) send(ev.key, e.shiftKey ? 2 : 0, 27)
        else syncKeyMode()
      } else if (typeof e.key === 'string' && e.key.length === 1) {
        e.preventDefault()
        if (!e.repeat) send(ev.key, e.shiftKey ? 2 : 0, e.key.codePointAt(0))
        else syncKeyMode()
      } else {
        syncKeyMode()
      }
    })
    listen(window, 'blur', () => {
      modifiers.reset()
      updateMorphTarget()
      touchScroll = null
      textSel?.clear()
      releasePointer()
      send(ev.cancel)
    })
    observer = new ResizeObserver(resize)
    observer.observe(surface)
    listen(window, 'resize', resize)
    if (window.visualViewport && !fixedHeight) {
      // Safari pans the visual viewport independently of the layout viewport
      // when the keyboard opens. Keep canvas, accessibility and editor together.
      const vv = window.visualViewport
      const onVv = () => {
        if (vv.height <= 100 || vv.width <= 0 || Math.abs(vv.scale - 1) >= 0.01) return
        const top = 'var(--safe-top, env(safe-area-inset-top, 0px))'
        const left = 'var(--safe-left, env(safe-area-inset-left, 0px))'
        const right = 'var(--safe-right, env(safe-area-inset-right, 0px))'
        const bottom = window.innerHeight - vv.height > 120
          ? '0px' : 'var(--safe-bottom, env(safe-area-inset-bottom, 0px))'
        surface.style.top = `calc(${vv.offsetTop || 0}px + ${top})`
        surface.style.left = `calc(${vv.offsetLeft || 0}px + ${left})`
        surface.style.width = `calc(${vv.width}px - ${left} - ${right})`
        surface.style.height = `calc(${vv.height}px - ${top} - ${bottom})`
        resize()
      }
      listen(vv, 'resize', onVv)
      listen(vv, 'scroll', onVv)
      onVv()
    }
    listen(window, 'pagehide', e => {
      if (e.persisted) return
      teardown()
    })
    listen(el('back-toggle'), 'change', e => {
      showShapes = !!e.target.checked
      applyShapesVis()
      repaintIfInterleaved()
    })
    listen(el('labels-toggle'), 'change', e => {
      showLabels = !!e.target.checked
      applyLabelsVis()
      repaintIfInterleaved()
    })
    showShapes = el('back-toggle')?.checked !== false
    showLabels = el('labels-toggle')?.checked !== false
    listen(el('inspect'), 'change', e => {
      access.classList.toggle('inspect', e.target.checked)
      accessOverlay.classList.toggle('inspect', e.target.checked)
    })
    teardown.announce = announcer.announce
    const tickFx = now => {
      fxRaf = 0
      if (tornDown || ui.dead || document.hidden) return
      const br = typeof window !== 'undefined' ? window.__fleshWasm : null
      if (!br || typeof br.exports?.flesh_tick_fx !== 'function') return
      const dt = fxLastMs ? Math.min(48, Math.max(4, Math.round(now - fxLastMs))) : 16
      fxLastMs = now
      const still = br.exports.flesh_tick_fx(br.handle, dt) >>> 0
      inFxTick = true
      try {
        if (still !== 2) send(EV.tick, 0, 0, 0)
      } finally {
        inFxTick = false
      }
      if (still) {
        fxRaf = requestAnimationFrame(tickFx)
      } else {
        fxLastMs = 0
      }
    }
    ensureFxLoop = () => {
      if (fxRaf || tornDown || ui.dead || document.hidden) return
      const br = typeof window !== 'undefined' ? window.__fleshWasm : null
      if (!br || typeof br.exports?.flesh_tick_fx !== 'function') return
      if ((br.exports.flesh_tick_fx(br.handle, 0) >>> 0) === 1) {
        fxLastMs = 0
        fxRaf = requestAnimationFrame(tickFx)
      }
    }
    let activeBodyFont = 'ibm-plex-sans'
    let activeMonoFont = 'jetbrains-mono'
    const applyFonts = (bodyKey, monoKey) => {
      const bKey = bodyKey || 'ibm-plex-sans'
      const mKey = monoKey || 'jetbrains-mono'
      if (bKey === activeBodyFont && mKey === activeMonoFont) return
      activeBodyFont = bKey
      activeMonoFont = mKey
      const stacks = setFontStacks(bKey, mKey)
      if (typeof document !== 'undefined' && document.documentElement) {
        document.documentElement.style.setProperty('--flesh-font-body', stacks.body)
        document.documentElement.style.setProperty('--flesh-font-mono', stacks.mono)
      }
      if (typeof document !== 'undefined' && document.fonts?.load) {
        const primaryBody = stacks.body.split(',')[0].trim()
        const primaryMono = stacks.mono.split(',')[0].trim()
        Promise.allSettled([
          document.fonts.load(`400 13px ${primaryBody}`),
          document.fonts.load(`600 13px ${primaryBody}`),
          document.fonts.load(`400 12px ${primaryMono}`),
        ]).then(sendGlyphWidths)
      }
      if (!tornDown && !ui.dead) send(EV.tick, 0, 0, 0)
    }
    window.__fleshSetFonts = applyFonts
    // Blood lays out text without seeing these fonts, so it needs their real widths. Again whenever one has loaded.
    const sendGlyphWidths = () => {
      if (tornDown || ui.dead) return
      forgetTextWidths()
      if (pushWasmJson('flesh_set_glyph_widths', textAdvances()) === 1) window.__fleshRedraw?.()
    }
    if (document.fonts) {
      listen(document.fonts, 'loadingdone', sendGlyphWidths)
      document.fonts.ready.then(sendGlyphWidths)
    }
    window.__fleshSetUiScale = pct => {
      const n = Number(pct)
      const clamped = Number.isFinite(n) && n >= 75 && n <= 150 ? Math.round(n) : 100
      const next = clamped / 100
      if (Math.abs(next - uiScale) < 0.001) return
      uiScale = next
      resize(true)
    }
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      document.fonts.ready.then(() => {
        if (!tornDown && !ui.dead) send(EV.tick, 0, 0, 0)
      })
    }
    window.__fleshCheckFx = ensureFxLoop
    // External changes are already in WASM. The next input, animation or
    // scheduled frame consumes all of them. send() cancels the redundant RAF.
    window.__fleshRedraw = () => {
      if (tornDown || ui.dead || document.hidden || raf || fxRaf) return
      raf = requestAnimationFrame(() => { raf = 0; send(EV.tick) })
    }
    listen(document, 'visibilitychange', () => {
      if (document.hidden) {
        if (radialOverlay?.isOpen()) dismissMenu()
        clearSchedule()
        cancelAnimationFrame(fxRaf)
        fxRaf = fxLastMs = 0
      } else {
        window.__fleshRedraw()
        resize() // Also consume a resize or scale change that happened while hidden.
      }
    })
    if (!showShapes) applyShapesVis()
    if (!showLabels) applyLabelsVis()
    resize()
    return teardown
  } catch (err) {
    teardown()
    throw err
  }
}

function fail(err, { isTrap = false } = {}) {
  console.error('[flesh]', err)
  setText('status', 'Preview unavailable')
  const errEl = el('error')
  if (!errEl || errEl.classList?.contains('is-trap')) return
  errEl.hidden = false
  errEl.classList?.toggle?.('is-trap', isTrap)
  if (!isTrap) {
    errEl.textContent = err?.message ?? String(err)
    return
  }
  const msg = document.createElement('span')
  msg.className = 'flesh-error-msg'
  msg.textContent = 'This page stopped working. Recent typing may be lost.'
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'flesh-error-reload'
  btn.textContent = 'Reload'
  btn.addEventListener('click', () => location.reload())
  errEl.replaceChildren(msg, btn)
}

if (typeof document !== 'undefined' && document.getElementById('surface')) {
  start().catch(err => fail(err, { isTrap: err instanceof WebAssembly.RuntimeError }))
}
