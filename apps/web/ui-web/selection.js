// FLESH Arbitrary Canvas Text Selection & Floating "Cite" Popover
// Character-exact selection across any text runs in agent responses or user messages,
// with arterial crimson highlights, Ctrl+C copy, double-click word select, and ❞ Cite.

import { ROLE } from './abi.js'
import { getFaceFont } from './render.js'

const encoder = new TextEncoder()

function buildSelectableRuns(frame, measureCtx, minX = 0, maxY = Infinity) {
  if (!frame || !frame.runs || !frame.runs.length) return []
  const items = []
  for (let i = 0; i < frame.runs.length; i++) {
    const r = frame.runs[i]
    if (!r || r.overlay || !r.text || !r.text.length) continue
    if (r.x + r.w < minX || r.y > maxY) continue
    // Skip clipped-out runs outside scroll bounds
    if (r.bounds && r.bounds[2] > 0 && r.bounds[3] > 0) {
      const bx0 = r.bounds[0], by0 = r.bounds[1], bx1 = bx0 + r.bounds[2], by1 = by0 + r.bounds[3]
      if (r.y + r.h <= by0 + 1 || r.y >= by1 - 1 || r.x + r.w <= bx0 + 1 || r.x >= bx1 - 1) continue
    }
    const fontStr = getFaceFont(r.face, r.size)
    let measuredW = r.w
    if (measureCtx) {
      measureCtx.font = fontStr
      const mw = measureCtx.measureText(r.text).width
      if (Number.isFinite(mw) && mw > 0) measuredW = Math.min(Math.max(mw, 1), Math.max(r.w, mw))
    }
    let rx = r.x
    if (r.align === 1) rx = r.x + Math.max(0, (r.w - measuredW) / 2)
    else if (r.align === 2) rx = r.x + Math.max(0, r.w - measuredW)
    items.push({
      run: r,
      text: r.text,
      x: rx,
      y: r.y,
      w: measuredW,
      h: Math.max(r.h, r.size * 1.25),
      cy: r.y + r.h * 0.5,
      fontStr,
      bounds: r.bounds,
    })
  }
  // Sort into natural visual reading order (lines top-to-bottom, runs left-to-right)
  items.sort((a, b) => {
    if (Math.abs(a.cy - b.cy) > Math.min(a.h, b.h) * 0.55) return a.cy - b.cy
    return a.x - b.x
  })
  return items
}

export function charOffsetInItem(item, clientX, measureCtx) {
  const relX = clientX - item.x
  if (relX <= 0) return 0
  if (relX >= item.w) return item.text.length
  if (!measureCtx) {
    return Math.max(0, Math.min(item.text.length, Math.round((relX / Math.max(1, item.w)) * item.text.length)))
  }
  measureCtx.font = item.fontStr
  let lo = 0, hi = item.text.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    const w = measureCtx.measureText(item.text.slice(0, mid)).width
    if (w < relX) lo = mid + 1
    else hi = mid
  }
  if (lo > 0) {
    const wPrev = measureCtx.measureText(item.text.slice(0, lo - 1)).width
    const wCur = measureCtx.measureText(item.text.slice(0, lo)).width
    if (Math.abs(relX - wPrev) < Math.abs(wCur - relX)) return lo - 1
  }
  return lo
}

export function xForCharInItem(item, charIdx, measureCtx) {
  if (charIdx <= 0) return item.x
  if (charIdx >= item.text.length) return item.x + item.w
  if (!measureCtx) return item.x + (charIdx / item.text.length) * item.w
  measureCtx.font = item.fontStr
  return item.x + measureCtx.measureText(item.text.slice(0, charIdx)).width
}

export function hitTestSelectable(items, x, y, measureCtx, strict = false) {
  if (!items.length) return null
  // Group into visual rows
  let bestIdx = -1
  let bestDy = Infinity
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    const dy = y < it.y ? (it.y - y) : y > (it.y + it.h) ? (y - (it.y + it.h)) : 0
    if (dy < bestDy) {
      bestDy = dy
      bestIdx = i
    }
  }
  if (bestIdx === -1) return null
  if (strict && bestDy > 6) return null

  const rowCy = items[bestIdx].cy
  const rowTol = Math.max(8, items[bestIdx].h * 0.65)
  const rowItems = []
  for (let i = 0; i < items.length; i++) {
    if (Math.abs(items[i].cy - rowCy) <= rowTol) rowItems.push(i)
  }
  if (!rowItems.length) return null

  // Find run on this visual row closest to x
  let chosen = rowItems[0]
  let bestDx = Infinity
  for (const idx of rowItems) {
    const it = items[idx]
    const dx = x < it.x ? (it.x - x) : x > (it.x + it.w) ? (x - (it.x + it.w)) : 0
    if (dx < bestDx) {
      bestDx = dx
      chosen = idx
    }
  }
  if (strict && bestDx > 14) return null
  const offset = charOffsetInItem(items[chosen], x, measureCtx)
  return { itemIdx: chosen, offset }
}

function cmpPos(a, b) {
  if (a.itemIdx !== b.itemIdx) return a.itemIdx - b.itemIdx
  return a.offset - b.offset
}

export function extractSelectionData(items, aPos, bPos, measureCtx) {
  if (!items.length || !aPos || !bPos) return null
  const start = cmpPos(aPos, bPos) <= 0 ? aPos : bPos
  const end = cmpPos(aPos, bPos) <= 0 ? bPos : aPos
  if (start.itemIdx === end.itemIdx && start.offset === end.offset) return null

  const rects = []
  const textParts = []
  let prevItem = null

  for (let i = start.itemIdx; i <= end.itemIdx; i++) {
    const it = items[i]
    const lo = i === start.itemIdx ? start.offset : 0
    const hi = i === end.itemIdx ? end.offset : it.text.length
    if (hi <= lo) continue
    const slice = it.text.slice(lo, hi)

    if (prevItem) {
      const sameRow = Math.abs(it.cy - prevItem.cy) <= Math.min(it.h, prevItem.h) * 0.65
      if (!sameRow) {
        textParts.push('\n')
      } else {
        const gap = it.x - (prevItem.x + prevItem.w)
        if (gap > 3 && !textParts[textParts.length - 1]?.endsWith(' ') && !slice.startsWith(' ')) {
          textParts.push(' ')
        }
      }
    }
    textParts.push(slice)
    prevItem = it

    const x0 = xForCharInItem(it, lo, measureCtx)
    const x1 = xForCharInItem(it, hi, measureCtx)
    if (x1 > x0 + 0.5) {
      rects.push({ x: x0, y: it.y - 1, w: x1 - x0, h: it.h + 2, bounds: it.bounds })
    }
  }

  const text = textParts.join('').trim()
  if (!text) return null

  // Infer whether this excerpt came from a User ("YOU") card or an Agent message
  let source = 'agent'
  const firstY = items[start.itemIdx].y
  let nearestYouY = -Infinity
  let nearestAgentEventY = -Infinity
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    if (it.y > firstY + 4) break
    if (it.text === 'YOU' && it.run.face === 1) nearestYouY = it.y
    if (it.text.startsWith('[') && it.text.includes('] ')) nearestAgentEventY = it.y
  }
  // If a YOU badge sits immediately above within ~160px and after any agent status divider, mark user
  if (nearestYouY > nearestAgentEventY && (firstY - nearestYouY) < 160) {
    source = 'user'
  }

  // Build brief surrounding context (up to ~60 chars on start/end line)
  const startIt = items[start.itemIdx]
  const endIt = items[end.itemIdx]
  const pre = startIt.text.slice(Math.max(0, start.offset - 28), start.offset).trim()
  const suf = endIt.text.slice(end.offset, Math.min(endIt.text.length, end.offset + 28)).trim()
  const context = [pre ? `…${pre}` : '', suf ? `${suf}…` : ''].filter(Boolean).join(' / ')

  const anchorRect = rects[rects.length - 1] || rects[0]
  return { text, source, context, rects, anchorRect }
}

function isPointOnInteractiveControl(frame, x, y) {
  if (!frame || !frame.controls) return false
  for (let i = 0; i < frame.controls.length; i++) {
    const c = frame.controls[i]
    if (c.role !== ROLE.button && c.role !== ROLE.switch && c.role !== ROLE.textField) continue
    const [cx, cy, cw, ch] = c.rect
    if (x >= cx && x <= cx + cw && y >= cy && y <= cy + ch) return true
  }
  return false
}

export function createTextSelectionOverlay(surface, afterNode, getFrame, onCiteAdded, getScale = () => 1) {
  const hlLayer = document.createElement('div')
  hlLayer.className = 'flesh-sel-layer'
  hlLayer.setAttribute('aria-hidden', 'true')

  const pill = document.createElement('button')
  pill.type = 'button'
  pill.className = 'flesh-cite-pill'
  pill.style.display = 'none'
  pill.innerHTML = `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M6.6 3.5H3.2C2.54 3.5 2 4.04 2 4.7V8.1C2 8.76 2.54 9.3 3.2 9.3H5.2V10.1C5.2 11.15 4.45 11.9 3.3 12.1L3.7 13.4C5.65 13 6.8 11.65 6.8 9.6V4.7C6.8 4.04 6.26 3.5 6.6 3.5ZM13.8 3.5H10.4C9.74 3.5 9.2 4.04 9.2 4.7V8.1C9.2 8.76 9.74 9.3 10.4 9.3H12.4V10.1C12.4 11.15 11.65 11.9 10.5 12.1L10.9 13.4C12.85 13 14 11.65 14 9.6V4.7C14 4.04 13.46 3.5 13.8 3.5Z" fill="currentColor"/></svg><span>Cite</span>`

  const mountAfter = afterNode && afterNode.parentNode === surface ? afterNode.nextSibling : null
  if (mountAfter) {
    surface.insertBefore(hlLayer, mountAfter)
    surface.insertBefore(pill, hlLayer.nextSibling)
  } else {
    surface.appendChild(hlLayer)
    surface.appendChild(pill)
  }

  const measureCanvas = typeof document !== 'undefined' ? document.createElement('canvas') : null
  const measureCtx = measureCanvas ? measureCanvas.getContext('2d') : null

  let items = []
  let dragging = false
  let pending = null
  let holdTimer = null
  let lastTap = null
  const stopHold = () => {
    clearTimeout(holdTimer)
    holdTimer = null
  }
  let anchor = null
  let focus = null
  let activeSel = null

  const clear = () => {
    stopHold()
    lastTap = null
    dragging = false
    pending = null
    anchor = null
    focus = null
    activeSel = null
    hlLayer.innerHTML = ''
    pill.style.display = 'none'
  }

  const paintSelection = (showPill) => {
    hlLayer.innerHTML = ''
    activeSel = extractSelectionData(items, anchor, focus, measureCtx)
    if (!activeSel || !activeSel.rects.length) {
      pill.style.display = 'none'
      return
    }
    const s = (typeof getScale === 'function' ? getScale() : 1) || 1
    const frag = document.createDocumentFragment()
    for (const r of activeSel.rects) {
      const box = document.createElement('div')
      box.className = 'flesh-sel-rect'
      box.style.transform = `translate3d(${r.x * s}px,${r.y * s}px,0)`
      box.style.width = `${r.w * s}px`
      box.style.height = `${r.h * s}px`
      frag.appendChild(box)
    }
    hlLayer.appendChild(frag)

    if (showPill && activeSel.anchorRect) {
      const sw = surface.clientWidth || 1280
      const ar = activeSel.anchorRect
      const pillW = 74
      const pillH = 30
      let px = (ar.x + ar.w) * s - pillW * 0.5
      let py = ar.y * s - pillH - 8
      if (py < 8) py = (ar.y + ar.h) * s + 8
      px = Math.max(8, Math.min(sw - pillW - 8, px))
      pill.style.transform = `translate3d(${Math.round(px)}px,${Math.round(py)}px,0)`
      pill.style.display = 'inline-flex'
    } else {
      pill.style.display = 'none'
    }
  }

  const commitCite = () => {
    if (!activeSel || !activeSel.text) return
    const payload = JSON.stringify({
      id: '',
      source: activeSel.source,
      text: activeSel.text,
      context: activeSel.context,
    })
    const br = typeof window !== 'undefined' ? window.__fleshWasm : null
    if (br && typeof br.exports?.flesh_add_citation === 'function') {
      const bytes = encoder.encode(payload)
      const ptr = br.exports.blood_alloc(bytes.length, 16) >>> 0
      if (ptr) {
        try {
          new Uint8Array(br.exports.memory.buffer, ptr, bytes.length).set(bytes)
          br.exports.flesh_add_citation(br.handle, ptr, bytes.length)
        } finally {
          br.exports.blood_free(ptr, bytes.length)
        }
      }
    }
    clear()
    onCiteAdded?.()
  }

  pill.addEventListener('pointerdown', e => {
    e.preventDefault()
    e.stopPropagation()
  })
  pill.addEventListener('click', e => {
    e.preventDefault()
    e.stopPropagation()
    commitCite()
  })

  const getLocalPt = e => {
    const box = surface.getBoundingClientRect()
    if (!box.width || !box.height) return null
    const s = (typeof getScale === 'function' ? getScale() : 1) || 1
    return [(e.clientX - box.left) / s, (e.clientY - box.top) / s]
  }

  const canSelectInFrame = (frame, x, y) => {
    if (!frame || frame.modal) return false
    // Skip Edit Workspace Mode (hovering/clicking cards to lock/like/remove)
    if (frame.runs?.some(r => r.text === 'EDIT WORKSPACE' || r.text === 'EDIT MODE')) return false
    // Skip sidebar (x < 255 on desktop) and composer region at bottom
    const sw = surface.clientWidth || 1280
    const sh = surface.clientHeight || 820
    const minX = sw >= 780 ? 250 : 0
    if (x < minX || y > sh - 104) return false
    if (isPointOnInteractiveControl(frame, x, y)) return false
    return true
  }

  const onPointerDown = e => {
    if (e.target === pill || pill.contains(e.target)) return false
    if (e.button !== 0 || !e.isPrimary) return false
    const pt = getLocalPt(e)
    if (!pt) return false
    const frame = getFrame()
    if (!canSelectInFrame(frame, pt[0], pt[1])) {
      clear()
      return false
    }
    const sw = surface.clientWidth || 1280
    const sh = surface.clientHeight || 820
    const candItems = buildSelectableRuns(frame, measureCtx, sw >= 780 ? 250 : 0, sh - 100)
    const hit = hitTestSelectable(candItems, pt[0], pt[1], measureCtx, true)
    if (!hit) {
      clear()
      return false
    }
    if (activeSel) clear()
    items = candItems
    pending = { x: pt[0], y: pt[1], hit, pointerId: e.pointerId }
    if (e.pointerType === 'touch') {
      pending.touch = true
      pending.clientX = e.clientX
      pending.clientY = e.clientY
      holdTimer = setTimeout(() => {
        holdTimer = null
        pending.selected = selectWord(items, hit)
      }, 450)
    }
    return false
  }

  const onPointerMove = e => {
    if (pending && pending.pointerId !== e.pointerId) return false
    if (pending?.touch) {
      // Measure slop in CSS pixels, just like the host's scroll threshold.
      if (pending.selected) return true
      if (Math.hypot(e.clientX - pending.clientX, e.clientY - pending.clientY) > 8) clear()
      return false
    }
    if (!pending && !dragging) return false
    const pt = getLocalPt(e)
    if (!pt) return false
    if (pending && !dragging) {
      if (Math.hypot(pt[0] - pending.x, pt[1] - pending.y) < 5) return false
      dragging = true
      anchor = pending.hit
      pending = null
    }
    if (dragging) {
      const hit = hitTestSelectable(items, pt[0], pt[1], measureCtx, false)
      if (hit) {
        focus = hit
        paintSelection(false)
      }
      return true
    }
    return false
  }

  const onPointerUp = e => {
    if (pending) {
      if (pending.pointerId !== e.pointerId) return false
      stopHold()
      const tap = pending
      pending = null
      if (!tap.touch) return false
      if (tap.selected) {
        lastTap = null
        return true
      }
      // Touch pointerdown is prevented by the host, so don't depend on a
      // synthesized dblclick. Only two completed taps count, never two downs.
      if (lastTap && e.timeStamp - lastTap.time < 320 &&
          Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 20) {
        lastTap = null
        return selectWord(items, tap.hit)
      }
      lastTap = { x: e.clientX, y: e.clientY, time: e.timeStamp }
      return false
    }
    if (!dragging) return false
    dragging = false
    const pt = getLocalPt(e)
    if (pt) {
      const hit = hitTestSelectable(items, pt[0], pt[1], measureCtx, false)
      if (hit) focus = hit
    }
    paintSelection(true)
    return true
  }

  const onDblClick = e => {
    // Some mobile browsers synthesize this even after a completed hold.
    if (e.sourceCapabilities?.firesTouchEvents || e.pointerType === 'touch') return
    if (e.target === pill || pill.contains(e.target)) return
    const pt = getLocalPt(e)
    if (!pt) return
    const frame = getFrame()
    if (!canSelectInFrame(frame, pt[0], pt[1])) return
    const sw = surface.clientWidth || 1280
    const sh = surface.clientHeight || 820
    const candItems = buildSelectableRuns(frame, measureCtx, sw >= 780 ? 250 : 0, sh - 100)
    const hit = hitTestSelectable(candItems, pt[0], pt[1], measureCtx, true)
    if (!hit) return
    selectWord(candItems, hit)
  }

  function selectWord(candItems, hit) {
    const txt = candItems[hit.itemIdx].text
    let lo = hit.offset, hi = hit.offset
    while (lo > 0 && /\S/.test(txt[lo - 1])) lo--
    while (hi < txt.length && /\S/.test(txt[hi])) hi++
    if (hi <= lo) return false
    items = candItems
    anchor = { itemIdx: hit.itemIdx, offset: lo }
    focus = { itemIdx: hit.itemIdx, offset: hi }
    paintSelection(true)
    return true
  }

  const onKeyDown = e => {
    if (!activeSel) return false
    if (e.key === 'Escape') {
      clear()
      return true
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(activeSel.text).catch(() => {})
      }
      e.preventDefault()
      return true
    }
    return false
  }

  const destroy = () => {
    clear()
    hlLayer.remove()
    pill.remove()
  }

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onDblClick,
    onKeyDown,
    clear,
    isDragging: () => dragging,
    hasSelection: () => !!activeSel,
    destroy,
  }
}
