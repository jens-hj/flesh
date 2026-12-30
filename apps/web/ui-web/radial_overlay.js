// High-refresh (120fps) HiDPI <canvas> radial pie context menu overlay for FLESH.
// - Zero DOM/SVG churn and zero WASM workspace redraws during pointer drag (<0.3ms/frame)
// - Exact equal-width parallel gaps (constant pixel width GAP_PX everywhere via asin(halfGap / r))
// - Magnetic edge-cushion shifting: smoothly slides the wheel inward when an expanding sub-ring
//   would cross any viewport edge, and auto-scales on narrow mobile screens so nothing ever clips.

const R_INNER = 34
const R_MID = 104
const GAP_PX = 5.0 // Uniform gap width in logical px for inner spokes, sub-spokes, AND ring separation!
const R_SUB_IN = R_MID + GAP_PX
const R_SUB_OUT = R_SUB_IN + 76 // 185px outer radius
const CANCEL_PAD = 18
const EDGE_PAD = 14
const MOVE_MIN = 8 // the pointer has to move this far before it picks anything

function sliceCenterAngle(idx) {
  if (idx === 0) return -Math.PI * 0.5 // North
  if (idx === 1) return 0 // East
  if (idx === 2) return Math.PI * 0.5 // South
  return Math.PI // West
}

function wrapPi(a) {
  let x = a
  while (x > Math.PI) x -= Math.PI * 2
  while (x < -Math.PI) x += Math.PI * 2
  return x
}

function subArcSpan(count) {
  if (count <= 1) return 0.96
  if (count === 2) return 1.48
  if (count === 3) return 1.92
  return 2.26
}

// Exact constant-pixel-width parallel-walled annular sector on a 2D canvas.
// Adjacent sectors share straight edges separated by EXACTLY `gapPx` perpendicular pixels
// from `rIn` all the way out to `rOut` (zero radial V-tapering!).
function drawRadialIcon(ctx, icon, cx, cy, size, color) {
  if (!icon) return false
  const r = size * 0.5
  ctx.save()
  ctx.translate(cx, cy)
  ctx.strokeStyle = color
  ctx.fillStyle = color
  ctx.lineWidth = Math.max(1.35, size * 0.115)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.beginPath()
  switch (icon) {
    case 'plus':
      ctx.moveTo(-r * 0.72, 0); ctx.lineTo(r * 0.72, 0)
      ctx.moveTo(0, -r * 0.72); ctx.lineTo(0, r * 0.72)
      ctx.stroke()
      break
    case 'chat':
      ctx.roundRect?.(-r * 0.82, -r * 0.68, r * 1.64, r * 1.15, r * 0.28)
      if (!ctx.roundRect) ctx.rect(-r * 0.82, -r * 0.68, r * 1.64, r * 1.15)
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(-r * 0.35, r * 0.47); ctx.lineTo(-r * 0.55, r * 0.82); ctx.lineTo(r * 0.05, r * 0.47)
      ctx.stroke()
      break
    case 'workspace': {
      const g = r * 0.16, b = r * 0.66
      ctx.rect(-b - g * 0.5, -b - g * 0.5, b, b)
      ctx.rect(g * 0.5, -b - g * 0.5, b, b)
      ctx.rect(-b - g * 0.5, g * 0.5, b, b)
      ctx.rect(g * 0.5, g * 0.5, b, b)
      ctx.stroke()
      break
    }
    case 'edit':
      ctx.moveTo(-r * 0.65, r * 0.68); ctx.lineTo(-r * 0.22, r * 0.58); ctx.lineTo(r * 0.68, -r * 0.32)
      ctx.lineTo(r * 0.32, -r * 0.68); ctx.lineTo(-r * 0.58, r * 0.22); ctx.closePath()
      ctx.stroke()
      break
    case 'reset': {
      // Crisp 270deg open counter-clockwise reset arc with sharp chevron arrow right at the tip
      const ar = r * 0.66
      const endA = -Math.PI * 0.72
      ctx.arc(0, 0, ar, Math.PI * 0.65, endA, true)
      ctx.stroke()
      const tx = Math.cos(endA) * ar
      const ty = Math.sin(endA) * ar
      ctx.beginPath()
      ctx.moveTo(tx - r * 0.04, ty - r * 0.42)
      ctx.lineTo(tx, ty)
      ctx.lineTo(tx + r * 0.42, ty + r * 0.04)
      ctx.stroke()
      break
    }
    case 'settings':
      ctx.moveTo(-r * 0.75, -r * 0.42); ctx.lineTo(r * 0.75, -r * 0.42)
      ctx.moveTo(-r * 0.75, 0); ctx.lineTo(r * 0.75, 0)
      ctx.moveTo(-r * 0.75, r * 0.42); ctx.lineTo(r * 0.75, r * 0.42)
      ctx.stroke()
      ctx.beginPath(); ctx.arc(-r * 0.28, -r * 0.42, r * 0.17, 0, Math.PI * 2); ctx.fill()
      ctx.beginPath(); ctx.arc(r * 0.28, 0, r * 0.17, 0, Math.PI * 2); ctx.fill()
      ctx.beginPath(); ctx.arc(-r * 0.12, r * 0.42, r * 0.17, 0, Math.PI * 2); ctx.fill()
      break
    case 'import':
      ctx.moveTo(0, -r * 0.8); ctx.lineTo(0, r * 0.24)
      ctx.moveTo(-r * 0.42, -r * 0.18); ctx.lineTo(0, r * 0.24); ctx.lineTo(r * 0.42, -r * 0.18)
      ctx.moveTo(-r * 0.76, r * 0.24); ctx.lineTo(-r * 0.76, r * 0.74); ctx.lineTo(r * 0.76, r * 0.74); ctx.lineTo(r * 0.76, r * 0.24)
      ctx.stroke()
      break
    case 'archive':
      ctx.rect(-r * 0.8, -r * 0.66, r * 1.6, r * 0.4)
      ctx.rect(-r * 0.68, -r * 0.26, r * 1.36, r * 0.94)
      ctx.moveTo(-r * 0.24, r * 0.18); ctx.lineTo(r * 0.24, r * 0.18)
      ctx.stroke()
      break
    case 'delete':
      ctx.moveTo(-r * 0.72, -r * 0.45); ctx.lineTo(r * 0.72, -r * 0.45)
      ctx.moveTo(-r * 0.28, -r * 0.72); ctx.lineTo(r * 0.28, -r * 0.72)
      ctx.moveTo(-r * 0.56, -r * 0.45); ctx.lineTo(-r * 0.46, r * 0.72); ctx.lineTo(r * 0.46, r * 0.72); ctx.lineTo(r * 0.56, -r * 0.45)
      ctx.moveTo(-r * 0.18, -r * 0.14); ctx.lineTo(-r * 0.14, r * 0.42)
      ctx.moveTo(r * 0.18, -r * 0.14); ctx.lineTo(r * 0.14, r * 0.42)
      ctx.stroke()
      break
    // The strokes of these three are those of `flesh_draw_icon`, around the middle of its 14 px box
    case 'fork':
    case 'pin':
    case 'check': {
      const at = (x, y) => [(x - 7) / 5 * r * 0.86, (y - 7) / 5 * r * 0.86]
      const lines = { pin: [[6.2, 2.2, 11.8, 7.8], [7.6, 3.6, 4.4, 6.8], [10.4, 6.4, 7.2, 9.6], [3.8, 6.2, 7.8, 10.2], [5.8, 8.2, 2.2, 11.8]], check: [[3.2, 7.4, 5.8, 10], [5.8, 10, 10.8, 4.2]], fork: [[7, 7.2, 7, 9.15]] }[icon]
      for (const [x0, y0, x1, y1] of lines) { ctx.moveTo(...at(x0, y0)); ctx.lineTo(...at(x1, y1)) }
      if (icon === 'fork') {
        for (const x of [4, 10]) { ctx.moveTo(...at(x, 4.85)); ctx.quadraticCurveTo(...at(x, 7.2), ...at(7, 7.2)) }
        for (const [x, y] of [[4, 3.5], [10, 3.5], [7, 10.5]]) { const [cx, cy] = at(x, y), q = 1.35 / 5 * r * 0.86; ctx.moveTo(cx + q, cy); ctx.arc(cx, cy, q, 0, Math.PI * 2) }
      }
      ctx.stroke()
      break
    }
    case 'goal':
      ctx.arc(0, 0, r * 0.74, 0, Math.PI * 2); ctx.stroke()
      ctx.beginPath(); ctx.arc(0, 0, r * 0.36, 0, Math.PI * 2); ctx.stroke()
      ctx.beginPath(); ctx.arc(0, 0, r * 0.11, 0, Math.PI * 2); ctx.fill()
      break
    case 'lock':
      ctx.rect(-r * 0.6, -r * 0.1, r * 1.2, r * 0.82)
      ctx.stroke()
      ctx.beginPath(); ctx.arc(0, -r * 0.1, r * 0.38, Math.PI, 0, false); ctx.stroke()
      break
    case 'unlock':
      ctx.rect(-r * 0.6, -r * 0.1, r * 1.2, r * 0.82)
      ctx.stroke()
      ctx.beginPath(); ctx.arc(r * 0.18, -r * 0.1, r * 0.38, Math.PI, -0.25, false); ctx.stroke()
      break
    case 'like':
      ctx.moveTo(0, r * 0.68)
      ctx.bezierCurveTo(-r * 0.95, r * 0.08, -r * 0.86, -r * 0.72, -r * 0.36, -r * 0.68)
      ctx.bezierCurveTo(-r * 0.1, -r * 0.66, 0, -r * 0.38, 0, -r * 0.32)
      ctx.bezierCurveTo(0, -r * 0.38, r * 0.1, -r * 0.66, r * 0.36, -r * 0.68)
      ctx.bezierCurveTo(r * 0.86, -r * 0.72, r * 0.95, r * 0.08, 0, r * 0.68)
      ctx.stroke()
      break
    case 'feedback':
      ctx.rect(-r * 0.76, -r * 0.62, r * 1.52, r * 1.06)
      ctx.moveTo(-r * 0.42, -r * 0.22); ctx.lineTo(r * 0.42, -r * 0.22)
      ctx.moveTo(-r * 0.42, r * 0.12); ctx.lineTo(r * 0.18, r * 0.12)
      ctx.stroke()
      break
    case 'collapse_sidebar':
    case 'expand_sidebar': {
      ctx.moveTo(-r * 0.56, -r * 0.62); ctx.lineTo(-r * 0.56, r * 0.62)
      const dir = icon === 'collapse_sidebar' ? -1 : 1
      ctx.moveTo(r * (0.28 - dir * 0.24), -r * 0.44)
      ctx.lineTo(r * (0.28 + dir * 0.24), 0)
      ctx.lineTo(r * (0.28 - dir * 0.24), r * 0.44)
      ctx.stroke()
      break
    }
    case 'go_to':
      ctx.arc(0, 0, r * 0.74, 0, Math.PI * 2)
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(-r * 0.26, r * 0.26); ctx.lineTo(r * 0.32, -r * 0.32)
      ctx.moveTo(-r * 0.04, -r * 0.32); ctx.lineTo(r * 0.32, -r * 0.32); ctx.lineTo(r * 0.32, r * 0.04)
      ctx.stroke()
      break
    case 'usage':
      ctx.moveTo(-r * 0.62, r * 0.66); ctx.lineTo(-r * 0.62, r * 0.05)
      ctx.moveTo(0, r * 0.66); ctx.lineTo(0, -r * 0.62)
      ctx.moveTo(r * 0.62, r * 0.66); ctx.lineTo(r * 0.62, -r * 0.24)
      ctx.stroke()
      break
    case 'machines':
      ctx.arc(-r * 0.52, -r * 0.42, r * 0.22, 0, Math.PI * 2); ctx.stroke()
      ctx.beginPath(); ctx.arc(r * 0.52, -r * 0.42, r * 0.22, 0, Math.PI * 2); ctx.stroke()
      ctx.beginPath(); ctx.arc(0, r * 0.52, r * 0.22, 0, Math.PI * 2); ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(-r * 0.3, -r * 0.42); ctx.lineTo(r * 0.3, -r * 0.42)
      ctx.moveTo(-r * 0.4, -r * 0.22); ctx.lineTo(-r * 0.12, r * 0.32)
      ctx.moveTo(r * 0.4, -r * 0.22); ctx.lineTo(r * 0.12, r * 0.32)
      ctx.stroke()
      break
    case 'adaptive':
    case 'minimal':
    case 'agent_first':
      ctx.rect(-r * 0.76, -r * 0.6, r * 1.52, r * 1.2)
      if (icon === 'adaptive') {
        ctx.moveTo(-r * 0.76, -r * 0.1); ctx.lineTo(r * 0.76, -r * 0.1)
        ctx.moveTo(0, -r * 0.1); ctx.lineTo(0, r * 0.6)
      } else if (icon === 'agent_first') {
        ctx.moveTo(-r * 0.18, -r * 0.6); ctx.lineTo(-r * 0.18, r * 0.6)
      }
      ctx.stroke()
      break
    case 'send':
      // Same proportions as "send" in `flesh_draw_icon`
      ctx.moveTo(0, r * 0.68); ctx.lineTo(0, -r * 0.66)
      ctx.moveTo(-r * 0.59, -r * 0.05); ctx.lineTo(0, -r * 0.66); ctx.lineTo(r * 0.59, -r * 0.05)
      ctx.stroke()
      break
    case 'select':
      ctx.moveTo(-r * 0.56, r * 0.04); ctx.lineTo(-r * 0.14, r * 0.48); ctx.lineTo(r * 0.62, -r * 0.44)
      ctx.stroke()
      break
    case 'cancel':
      ctx.moveTo(-r * 0.52, -r * 0.52); ctx.lineTo(r * 0.52, r * 0.52)
      ctx.moveTo(r * 0.52, -r * 0.52); ctx.lineTo(-r * 0.52, r * 0.52)
      ctx.stroke()
      break
    case 'scroll_end':
      ctx.moveTo(-r * 0.46, -r * 0.38); ctx.lineTo(0, r * 0.06); ctx.lineTo(r * 0.46, -r * 0.38)
      ctx.moveTo(-r * 0.46, r * 0.14); ctx.lineTo(0, r * 0.58); ctx.lineTo(r * 0.46, r * 0.14)
      ctx.stroke()
      break
    case 'inspect':
      ctx.moveTo(-r * 0.82, 0)
      ctx.quadraticCurveTo(0, -r * 0.74, r * 0.82, 0)
      ctx.quadraticCurveTo(0, r * 0.74, -r * 0.82, 0)
      ctx.stroke()
      ctx.beginPath(); ctx.arc(0, 0, r * 0.22, 0, Math.PI * 2); ctx.fill()
      break
    case 'stop':
      ctx.rect(-r * 0.54, -r * 0.54, r * 1.08, r * 1.08)
      ctx.fill()
      break
    case 'more':
      ctx.arc(-r * 0.52, 0, r * 0.14, 0, Math.PI * 2); ctx.fill()
      ctx.beginPath(); ctx.arc(0, 0, r * 0.14, 0, Math.PI * 2); ctx.fill()
      ctx.beginPath(); ctx.arc(r * 0.52, 0, r * 0.14, 0, Math.PI * 2); ctx.fill()
      break
    default:
      ctx.restore()
      return false
  }
  ctx.restore()
  return true
}

function traceParallelSector(ctx, cx, cy, rIn, rOut, a0, a1, gapPx) {
  const half = gapPx * 0.5
  const dIn = rIn > half + 0.5 ? Math.asin(Math.min(0.95, half / rIn)) : 0.08
  const dOut = rOut > half + 0.5 ? Math.asin(Math.min(0.95, half / rOut)) : 0.04
  const o0 = a0 + dOut
  const o1 = a1 - dOut
  const i0 = a0 + dIn
  const i1 = a1 - dIn
  if (o1 <= o0 || i1 <= i0) return false
  ctx.beginPath()
  ctx.arc(cx, cy, rOut, o0, o1, false)
  ctx.arc(cx, cy, rIn, i1, i0, true)
  ctx.closePath()
  return true
}

// Computes the exact axis-aligned bounding box of a circular arc [a0, a1] of radius r around (cx, cy).
function arcBounds(cx, cy, r, a0, a1) {
  let minX = Math.min(cx + r * Math.cos(a0), cx + r * Math.cos(a1))
  let maxX = Math.max(cx + r * Math.cos(a0), cx + r * Math.cos(a1))
  let minY = Math.min(cy + r * Math.sin(a0), cy + r * Math.sin(a1))
  let maxY = Math.max(cy + r * Math.sin(a0), cy + r * Math.sin(a1))
  const cardinals = [0, Math.PI * 0.5, Math.PI, -Math.PI * 0.5, Math.PI * 1.5, -Math.PI]
  for (const ang of cardinals) {
    // Check if `ang` lies inside [a0, a1] modulo 2*pi
    const d = ((ang - a0) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2)
    if (d <= a1 - a0 + 1e-6) {
      const px = cx + r * Math.cos(ang)
      const py = cy + r * Math.sin(ang)
      if (px < minX) minX = px
      if (px > maxX) maxX = px
      if (py < minY) minY = py
      if (py > maxY) maxY = py
    }
  }
  return { minX, maxX, minY, maxY }
}

function clampBaseCenter(rawX, rawY, vw, vh, scale) {
  const pad = R_MID * scale + EDGE_PAD
  const cx = vw <= pad * 2 ? vw * 0.5 : Math.max(pad, Math.min(vw - pad, rawX))
  const cy = vh <= pad * 2 ? vh * 0.5 : Math.max(pad, Math.min(vh - pad, rawY))
  return { cx, cy }
}

// Computes the exact inward shift (dx, dy) needed so BOTH the primary ring AND an expanded
// sub-ring along `parentIdx` stay 100% inside the viewport with EDGE_PAD breathing room!
function computeEdgeShift(baseCx, baseCy, vw, vh, scale, parentIdx, slices) {
  if (parentIdx < 0 || parentIdx >= slices.length) return { dx: 0, dy: 0 }
  const subs = slices[parentIdx]?.subs
  if (!Array.isArray(subs) || subs.length === 0) return { dx: 0, dy: 0 }
  const cAng = sliceCenterAngle(parentIdx)
  const span = subArcSpan(subs.length)
  const b = arcBounds(baseCx, baseCy, R_SUB_OUT * scale, cAng - span * 0.5, cAng + span * 0.5)
  const rMid = R_MID * scale
  const minX = Math.min(b.minX, baseCx - rMid)
  const maxX = Math.max(b.maxX, baseCx + rMid)
  const minY = Math.min(b.minY, baseCy - rMid)
  const maxY = Math.max(b.maxY, baseCy + rMid)
  let dx = 0
  let dy = 0
  if (minX < EDGE_PAD) dx += EDGE_PAD - minX
  else if (maxX > vw - EDGE_PAD) dx -= maxX - (vw - EDGE_PAD)
  if (minY < EDGE_PAD) dy += EDGE_PAD - minY
  else if (maxY > vh - EDGE_PAD) dy -= maxY - (vh - EDGE_PAD)
  // Keep primary wheel opposite edge safely inside viewport too
  const minCx = rMid + EDGE_PAD
  const maxCx = vw - rMid - EDGE_PAD
  const minCy = rMid + EDGE_PAD
  const maxCy = vh - rMid - EDGE_PAD
  if (maxCx >= minCx) {
    const clampedX = Math.max(minCx, Math.min(maxCx, baseCx + dx))
    dx = clampedX - baseCx
  }
  if (maxCy >= minCy) {
    const clampedY = Math.max(minCy, Math.min(maxCy, baseCy + dy))
    dy = clampedY - baseCy
  }
  return { dx, dy }
}

function hitTestRadial(slices, cx, cy, px, py, scale, openParent) {
  const dx = px - cx
  const dy = py - cy
  const dist = Math.hypot(dx, dy)
  const rIn = R_INNER * scale
  const rMid = R_MID * scale
  const rSubOut = R_SUB_OUT * scale
  const cancelPad = CANCEL_PAD * scale

  if (dist < rIn) {
    return { slice: -1, sub: -1, inCenter: true, outside: false }
  }
  const ang = Math.atan2(dy, dx)
  let primary
  if (ang >= -Math.PI * 0.75 && ang < -Math.PI * 0.25) primary = 0
  else if (ang >= -Math.PI * 0.25 && ang < Math.PI * 0.25) primary = 1
  else if (ang >= Math.PI * 0.25 && ang < Math.PI * 0.75) primary = 2
  else primary = 3

  if (dist <= rMid) {
    return { slice: primary, sub: -1, inCenter: false, outside: false }
  }

  const parentIdx =
    openParent >= 0 && openParent < slices.length && slices[openParent]?.subs?.length > 0
      ? openParent
      : primary >= 0 && primary < slices.length && slices[primary]?.subs?.length > 0
        ? primary
        : -1

  if (parentIdx >= 0) {
    const subs = slices[parentIdx].subs
    const subN = subs.length
    if (subN > 0 && dist <= rSubOut + cancelPad) {
      const cAng = sliceCenterAngle(parentIdx)
      const span = subArcSpan(subN)
      const rel = wrapPi(ang - cAng)
      const half = span * 0.5
      if (rel >= -half && rel <= half) {
        const norm = (rel + half) / span
        const si = Math.min(subN - 1, Math.max(0, Math.floor(norm * subN)))
        return { slice: parentIdx, sub: si, inCenter: false, outside: false }
      }
    }
  }

  if (dist <= rMid + cancelPad && primary >= 0 && primary < slices.length && !(slices[primary]?.subs?.length > 0)) {
    return { slice: primary, sub: -1, inCenter: false, outside: false }
  }

  return { slice: -1, sub: -1, inCenter: false, outside: true }
}

// One palette per theme + style combination. Keyed off <html data-theme data-style>, which
// index.html keeps in sync with the live settings. Gradient pairs are [inner, outer].
const RADIAL_PALETTES = {
  'dark-flesh': {
    scrim: 'rgba(8, 6, 8, 0.34)',
    shadow: 'rgba(6, 4, 6, 0.42)',
    idle: ['rgba(24, 19, 22, 0.90)', 'rgba(15, 11, 14, 0.95)'],
    hot: ['rgba(78, 20, 34, 0.94)', 'rgba(130, 26, 48, 0.96)'],
    danger: ['rgba(98, 17, 33, 0.95)', 'rgba(176, 33, 58, 0.98)'],
    hub: ['rgba(26, 20, 24, 0.96)', 'rgba(13, 10, 12, 0.98)'],
    edge: 'rgba(239, 232, 223, 0.14)',
    edgeHot: 'rgba(239, 232, 223, 0.38)',
    edgeSub: 'rgba(196, 118, 130, 0.34)',
    edgeSubHot: 'rgba(239, 232, 223, 0.48)',
    edgeDanger: 'rgba(208, 60, 82, 0.45)',
    edgeDangerHot: 'rgba(232, 56, 84, 0.85)',
    rim: '#EFE8DF',
    rimDanger: '#E83854',
    rimParent: 'rgba(196, 118, 130, 0.55)',
    text: '#EFE8DF',
    textHot: '#FAF4EC',
    textDanger: '#F6A8B5',
    textDangerHot: '#F6A8B5',
    textMuted: '#9A8F8D',
    hubRim: 'rgba(208, 60, 82, 0.78)',
    hubRimIdle: 'rgba(162, 150, 146, 0.55)',
    tether: '#D42641',
    tetherTip: '#EFE8DF',
    tetherIdle: 'rgba(145, 135, 133, 0.45)',
    tetherTipIdle: '#918785',
  },
  'light-flesh': {
    scrim: 'rgba(23, 19, 20, 0.16)',
    shadow: 'rgba(60, 40, 36, 0.14)',
    idle: ['rgba(252, 249, 244, 0.95)', 'rgba(250, 247, 242, 0.94)'],
    hot: ['rgba(246, 230, 231, 0.97)', 'rgba(237, 211, 214, 0.97)'],
    danger: ['rgba(155, 27, 48, 0.96)', 'rgba(184, 35, 60, 0.98)'],
    hub: ['rgba(255, 253, 250, 0.98)', 'rgba(244, 237, 228, 0.98)'],
    edge: 'rgba(23, 19, 20, 0.16)',
    edgeHot: 'rgba(155, 27, 48, 0.45)',
    edgeSub: 'rgba(143, 36, 54, 0.30)',
    edgeSubHot: 'rgba(155, 27, 48, 0.55)',
    edgeDanger: 'rgba(155, 27, 48, 0.40)',
    edgeDangerHot: 'rgba(117, 18, 35, 0.85)',
    rim: '#9B1B30',
    rimDanger: '#751223',
    rimParent: 'rgba(143, 36, 54, 0.55)',
    text: '#171314',
    textHot: '#0C090A',
    textDanger: '#8F2436',
    textDangerHot: '#FFF5F2',
    textMuted: '#5C5351',
    hubRim: 'rgba(155, 27, 48, 0.75)',
    hubRimIdle: 'rgba(92, 83, 81, 0.50)',
    tether: '#9B1B30',
    tetherTip: '#171314',
    tetherIdle: 'rgba(92, 83, 81, 0.45)',
    tetherTipIdle: '#5C5351',
  },
  'dark-business': {
    scrim: 'rgba(5, 8, 12, 0.40)',
    shadow: 'rgba(2, 4, 8, 0.38)',
    idle: ['rgba(27, 34, 44, 0.94)', 'rgba(22, 27, 34, 0.94)'],
    hot: ['rgba(27, 48, 88, 0.97)', 'rgba(30, 58, 118, 0.97)'],
    danger: ['rgba(127, 29, 29, 0.96)', 'rgba(185, 28, 28, 0.98)'],
    hub: ['rgba(30, 37, 47, 0.98)', 'rgba(17, 21, 27, 0.98)'],
    edge: 'rgba(148, 163, 184, 0.22)',
    edgeHot: 'rgba(96, 165, 250, 0.55)',
    edgeSub: 'rgba(148, 163, 184, 0.28)',
    edgeSubHot: 'rgba(96, 165, 250, 0.65)',
    edgeDanger: 'rgba(248, 113, 113, 0.42)',
    edgeDangerHot: 'rgba(248, 113, 113, 0.85)',
    rim: '#3B82F6',
    rimDanger: '#EF4444',
    rimParent: 'rgba(96, 165, 250, 0.55)',
    text: '#F0F4F8',
    textHot: '#FFFFFF',
    textDanger: '#FCA5A5',
    textDangerHot: '#FFFFFF',
    textMuted: '#8B97A8',
    hubRim: 'rgba(59, 130, 246, 0.80)',
    hubRimIdle: 'rgba(148, 163, 184, 0.45)',
    tether: '#3B82F6',
    tetherTip: '#F0F4F8',
    tetherIdle: 'rgba(139, 151, 168, 0.45)',
    tetherTipIdle: '#8B97A8',
  },
  'light-business': {
    scrim: 'rgba(15, 23, 42, 0.14)',
    shadow: 'rgba(15, 23, 42, 0.12)',
    idle: ['rgba(255, 255, 255, 0.97)', 'rgba(255, 255, 255, 0.95)'],
    hot: ['rgba(235, 242, 254, 0.98)', 'rgba(215, 229, 253, 0.98)'],
    danger: ['rgba(185, 28, 28, 0.97)', 'rgba(220, 38, 38, 0.98)'],
    hub: ['rgba(255, 255, 255, 0.99)', 'rgba(243, 245, 248, 0.99)'],
    edge: 'rgba(17, 24, 39, 0.14)',
    edgeHot: 'rgba(37, 99, 235, 0.45)',
    edgeSub: 'rgba(17, 24, 39, 0.16)',
    edgeSubHot: 'rgba(37, 99, 235, 0.55)',
    edgeDanger: 'rgba(220, 38, 38, 0.38)',
    edgeDangerHot: 'rgba(153, 27, 27, 0.85)',
    rim: '#2563EB',
    rimDanger: '#991B1B',
    rimParent: 'rgba(37, 99, 235, 0.50)',
    text: '#111827',
    textHot: '#030712',
    textDanger: '#B91C1C',
    textDangerHot: '#FFFFFF',
    textMuted: '#4B5563',
    hubRim: 'rgba(37, 99, 235, 0.75)',
    hubRimIdle: 'rgba(75, 85, 99, 0.45)',
    tether: '#2563EB',
    tetherTip: '#111827',
    tetherIdle: 'rgba(75, 85, 99, 0.40)',
    tetherTipIdle: '#4B5563',
  },
}

function currentRadialPalette() {
  const d = document.documentElement.dataset
  const key = `${d.theme === 'light' ? 'light' : 'dark'}-${d.style === 'business' ? 'business' : 'flesh'}`
  return RADIAL_PALETTES[key]
}

export function createRadialOverlay(surface, getUiScale = () => 1) {
  if (typeof document === 'undefined' || !surface) return null

  const root = document.createElement('div')
  root.className = 'flesh-radial-root'
  root.setAttribute('aria-hidden', 'true')
  Object.assign(root.style, {
    position: 'fixed',
    inset: '0',
    zIndex: '60',
    pointerEvents: 'none',
    display: 'none',
    overflow: 'hidden',
  })

  // Lightweight static GPU-composited backdrop blur (set ONCE on open, NEVER mutated per-frame!)
  const scrim = document.createElement('div')
  Object.assign(scrim.style, {
    position: 'absolute',
    inset: '0',
    pointerEvents: 'none',
    background: currentRadialPalette().scrim,
    backdropFilter: 'blur(5px)',
    webkitBackdropFilter: 'blur(5px)',
    opacity: '0',
    transition: 'opacity 115ms cubic-bezier(0.22, 1, 0.36, 1)',
    willChange: 'opacity',
  })
  root.appendChild(scrim)

  // Dedicated HiDPI 2D canvas: razor-sharp mathematical circles at 120fps (<0.3ms/frame!)
  const canvas = document.createElement('canvas')
  Object.assign(canvas.style, {
    position: 'absolute',
    inset: '0',
    width: '100%',
    height: '100%',
    pointerEvents: 'none',
  })
  root.appendChild(canvas)
  document.body.appendChild(root)

  const ctx = canvas.getContext('2d')
  let pal = currentRadialPalette() // refreshed every time a menu opens
  const decoder = new TextDecoder()

  let open = false
  let menuSpec = null
  let uiScale = 1
  let vw = window.innerWidth || 1280
  let vh = window.innerHeight || 860
  let dpr = Math.min(window.devicePixelRatio || 1, 3)
  let fontBody = '"IBM Plex Sans", system-ui, sans-serif'

  // Live 120fps animation & pointer state (decoupled from WASM!)
  let baseCx = 0
  let baseCy = 0
  let scale = 1
  // Near an edge the menu opens beside the pointer, which then lies on an entry that nobody picked
  let moved = false
  let px = 0
  let py = 0
  let curShiftX = 0
  let curShiftY = 0
  let targetShiftX = 0
  let targetShiftY = 0
  let openT = 0
  let subT = 0
  let activeSlice = -1
  let activeSub = -1
  let inCenter = true
  let outside = false
  let rafId = 0
  let lastMs = 0
  let needsPaint = false

  function resizeCanvas() {
    // Keep layout, edge padding and hit tests in WASM units. The canvas
    // transform applies interface scale independently of the narrow-screen fit.
    uiScale = getUiScale()
    vw = (window.innerWidth || 1280) / uiScale
    vh = (window.innerHeight || 860) / uiScale
    dpr = Math.min(window.devicePixelRatio || 1, 3) * uiScale
    const cw = Math.max(1, Math.round(vw * dpr))
    const ch = Math.max(1, Math.round(vh * dpr))
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw
      canvas.height = ch
    }
  }

  function updateHitState() {
    if (!menuSpec) return
    const slices = menuSpec.slices || []
    const effCx = baseCx + curShiftX
    const effCy = baseCy + curShiftY
    const hit = moved ? hitTestRadial(slices, effCx, effCy, px, py, scale, activeSlice) : { slice: -1, sub: -1, inCenter: true, outside: false }
    const prevSlice = activeSlice
    activeSlice = hit.slice
    activeSub = hit.sub
    inCenter = hit.inCenter
    outside = hit.outside

    if (activeSlice !== prevSlice) {
      const hasSubs = activeSlice >= 0 && slices[activeSlice]?.subs?.length > 0
      subT = hasSubs ? 0.01 : 0
      const sh = computeEdgeShift(baseCx, baseCy, vw, vh, scale, activeSlice, slices)
      targetShiftX = sh.dx
      targetShiftY = sh.dy
    }
    needsPaint = true
  }

  function paint() {
    if (!ctx || !menuSpec || !open) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, vw, vh)

    const ot = Math.max(0, Math.min(1, openT))
    const oe = 0.28 + 0.72 * (1 - Math.pow(1 - ot, 3))
    const sr = Math.max(0, Math.min(1, subT))
    const se = 1 - Math.pow(1 - sr, 3)

    const cx = baseCx + curShiftX
    const cy = baseCy + curShiftY
    const s = scale
    const rIn = R_INNER * s * oe
    const rMid = R_MID * s * oe
    const gap = GAP_PX * s
    const rSubIn = rMid + gap * se
    const rSubOut = rMid + (R_SUB_OUT - R_MID) * s * se
    const slices = menuSpec.slices || []
    const isCancel = inCenter || outside

    // Cel-shaded shadow: flat, hard-edged plates offset below the wheel and open sub-ring (never blurred)
    const plateDy = 6 * s
    const plateGrow = 3 * s
    ctx.fillStyle = pal.shadow
    ctx.beginPath()
    ctx.arc(cx, cy + plateDy, rMid + plateGrow, 0, Math.PI * 2)
    const plateSubs = activeSlice >= 0 ? slices[activeSlice]?.subs?.length || 0 : 0
    if (plateSubs > 0 && se > 0.04 && rSubOut > rSubIn + 4) {
      // Same path as the disc so the two plates never double up; starts at the disc edge
      const mid = sliceCenterAngle(activeSlice)
      const half = subArcSpan(plateSubs) * 0.5
      const r0 = rMid + plateGrow
      ctx.moveTo(cx + r0 * Math.cos(mid - half), cy + plateDy + r0 * Math.sin(mid - half))
      ctx.arc(cx, cy + plateDy, rSubOut + plateGrow, mid - half, mid + half, false)
      ctx.arc(cx, cy + plateDy, r0, mid + half, mid - half, true)
      ctx.closePath()
    }
    ctx.fill()

    // Reusable radial fill gradients centered on (cx, cy)
    const mkGrad = (r0, r1, c0, c1) => {
      const g = ctx.createRadialGradient(cx, cy, r0, cx, cy, r1)
      g.addColorStop(0, c0)
      g.addColorStop(1, c1)
      return g
    }
    const gIdle = mkGrad(rIn, rSubOut, ...pal.idle)
    const gHot = mkGrad(rIn, rSubOut, ...pal.hot)
    const gDng = mkGrad(rIn, rSubOut, ...pal.danger)
    const gHub = mkGrad(0, Math.max(8, rIn), ...pal.hub)

    // 1. Primary 4 circular annular wedges with EXACT equal-width parallel gaps
    for (let si = 0; si < slices.length; si++) {
      const sl = slices[si]
      const cAng = sliceCenterAngle(si)
      const a0 = cAng - Math.PI * 0.25
      const a1 = cAng + Math.PI * 0.25
      const isHot = activeSlice === si
      const isDng = !!sl.danger

      if (traceParallelSector(ctx, cx, cy, rIn, rMid, a0, a1, gap)) {
        ctx.fillStyle = isDng && isHot ? gDng : isHot ? gHot : gIdle
        ctx.fill()
        ctx.lineWidth = isHot ? 1.2 : 1.0
        ctx.strokeStyle = isDng
          ? (isHot ? pal.edgeDangerHot : pal.edgeDanger)
          : isHot
            ? pal.edgeHot
            : pal.edge
        ctx.stroke()
      }

      // Crisp true-circle outer rim highlight on hovered slice
      if (isHot) {
        const dOut = Math.asin(Math.min(0.95, (gap * 0.5) / rMid)) + 0.01
        ctx.beginPath()
        ctx.arc(cx, cy, rMid, a0 + dOut, a1 - dOut, false)
        ctx.lineCap = 'round'
        ctx.lineWidth = 2.4 * s
        ctx.strokeStyle = isDng ? pal.rimDanger : pal.rim
        ctx.stroke()
      }

      // Subtle outer-rim arc accent on expandable parent slices (never collides with labels!)
      const subs = Array.isArray(sl.subs) ? sl.subs : []
      if (subs.length > 0 && oe > 0.6 && !isHot) {
        const dRim = Math.asin(Math.min(0.95, (gap * 0.5) / rMid)) + 0.14
        if (a1 - dRim > a0 + dRim) {
          ctx.beginPath()
          ctx.arc(cx, cy, rMid + 0.5 * s, a0 + dRim, a1 - dRim, false)
          ctx.lineCap = 'round'
          ctx.lineWidth = 1.6 * s
          ctx.strokeStyle = pal.rimParent
          ctx.stroke()
        }
      }

      // Crisp icon + centered typography inside the primary slice
      if (oe > 0.55) {
        const lblR = (rIn + rMid) * 0.5
        const lx = cx + lblR * Math.cos(cAng)
        const ly = cy + lblR * Math.sin(cAng)
        const hasSubs = subs.length > 0
        const fg = isDng ? (isHot ? pal.textDangerHot : pal.textDanger) : isHot ? pal.textHot : pal.text
        const hasIcon = !!sl.icon

        if (hasIcon) {
          const icoSize = (sl.icon === 'plus' ? 16 : 13.5) * s
          drawRadialIcon(ctx, sl.icon, lx, ly - 8.5 * s, icoSize, fg)
        }

        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.font = `${isHot ? 650 : 550} ${(11.5 * s).toFixed(1)}px ${fontBody}`
        ctx.fillStyle = fg
        ctx.fillText(sl.label || '', lx, hasIcon ? ly + 9.0 * s : (hasSubs ? ly - 4 * s : ly))
      }
    }

    // 2. Outward-expanding concentric sub-ring with EXACT equal-width parallel gaps
    if (activeSlice >= 0 && activeSlice < slices.length && se > 0.04) {
      const parent = slices[activeSlice]
      const subs = Array.isArray(parent.subs) ? parent.subs : []
      if (subs.length > 0 && rSubOut > rSubIn + 4) {
        const cAng = sliceCenterAngle(activeSlice)
        const span = subArcSpan(subs.length)
        const startA = cAng - span * 0.5
        const perA = span / subs.length

        ctx.save()
        ctx.globalAlpha = Math.min(1, se * 1.15)
        for (let sbi = 0; sbi < subs.length; sbi++) {
          const sb = subs[sbi]
          const sa0 = startA + perA * sbi
          const sa1 = startA + perA * (sbi + 1)
          const isSubHot = activeSub === sbi
          const isSubDng = !!sb.danger

          if (traceParallelSector(ctx, cx, cy, rSubIn, rSubOut, sa0, sa1, gap)) {
            ctx.fillStyle = isSubDng && isSubHot ? gDng : isSubHot ? gHot : gIdle
            ctx.fill()
            ctx.lineWidth = isSubHot ? 1.3 : 1.0
            ctx.strokeStyle = isSubDng
              ? (isSubHot ? pal.rimDanger : pal.edgeDanger)
              : isSubHot
                ? pal.edgeSubHot
                : pal.edgeSub
            ctx.stroke()
          }

          if (isSubHot) {
            const dOut = Math.asin(Math.min(0.95, (gap * 0.5) / rSubOut)) + 0.008
            ctx.beginPath()
            ctx.arc(cx, cy, rSubOut, sa0 + dOut, sa1 - dOut, false)
            ctx.lineCap = 'round'
            ctx.lineWidth = 2.4 * s
            ctx.strokeStyle = isSubDng ? pal.rimDanger : pal.rim
            ctx.stroke()
          }

          if (se > 0.35) {
            const midA = (sa0 + sa1) * 0.5
            const subR = (rSubIn + rSubOut) * 0.5
            const sx = cx + subR * Math.cos(midA)
            const sy = cy + subR * Math.sin(midA)
            const sfg = isSubDng ? (isSubHot ? pal.textDangerHot : pal.textDanger) : isSubHot ? pal.textHot : pal.text
            const hasSubIcon = !!sb.icon
            if (hasSubIcon) {
              const sIco = (sb.icon === 'plus' ? 16 : 13) * s
              drawRadialIcon(ctx, sb.icon, sx, sy - 8.0 * s, sIco, sfg)
            }
            ctx.textAlign = 'center'
            ctx.textBaseline = 'middle'
            ctx.font = `${isSubHot ? 650 : 550} ${(11.2 * s).toFixed(1)}px ${fontBody}`
            ctx.fillStyle = sfg
            ctx.fillText(sb.label || '', sx, hasSubIcon ? sy + 9.0 * s : sy)
          }
        }
        ctx.restore()
      }
    }

    // 3. Center frosted cancel hub (separated by exact GAP_PX from inner ring!)
    const hubR = Math.max(8, rIn - gap)
    ctx.beginPath()
    ctx.arc(cx, cy, hubR, 0, Math.PI * 2)
    ctx.fillStyle = gHub
    ctx.fill()
    ctx.lineWidth = 1.35
    ctx.strokeStyle = isCancel ? pal.hubRimIdle : pal.hubRim
    ctx.stroke()

    // 4. Accent-colored directional tether needle from hub rim toward cursor
    const dx = px - cx
    const dy = py - cy
    const dist = Math.hypot(dx, dy)
    if (dist > 6 && oe > 0.4) {
      const nx = dx / dist
      const ny = dy / dist
      const maxTip = activeSub >= 0 ? rSubOut - 4 * s : rMid - 4 * s
      const tipD = Math.min(dist, maxTip)
      if (tipD > hubR + 2) {
        ctx.beginPath()
        ctx.moveTo(cx + nx * (hubR + 1), cy + ny * (hubR + 1))
        ctx.lineTo(cx + nx * tipD, cy + ny * tipD)
        ctx.lineCap = 'round'
        ctx.lineWidth = 2.0 * s
        ctx.strokeStyle = isCancel ? pal.tetherIdle : pal.tether
        ctx.stroke()

        ctx.beginPath()
        ctx.arc(cx + nx * tipD, cy + ny * tipD, 3.0 * s, 0, Math.PI * 2)
        ctx.fillStyle = isCancel ? pal.tetherTipIdle : pal.tetherTip
        ctx.fill()
      }
    }

    // 5. Center hub label
    if (oe > 0.5) {
      const rawTitle = menuSpec.title || ''
      const shortTitle = rawTitle.length > 8 ? `${rawTitle.slice(0, 7)}…` : rawTitle
      const hubText = outside ? 'Cancel' : inCenter ? (shortTitle || 'Cancel') : '×'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.font = `600 ${((inCenter || outside ? 10.2 : 14) * s).toFixed(1)}px ${fontBody}`
      ctx.fillStyle = isCancel ? pal.textMuted : pal.text
      const note = inCenter && !outside ? menuSpec.note : ''
      ctx.fillText(hubText, cx, note ? cy - 5 * s : cy)
      if (note) {
        ctx.font = `400 ${(9 * s).toFixed(1)}px ${fontBody}`
        ctx.fillStyle = pal.textMuted
        ctx.fillText(note, cx, cy + 7 * s)
      }
    }
  }

  function tick(now) {
    rafId = 0
    if (!open) return
    const dt = lastMs ? Math.min(48, Math.max(2, now - lastMs)) : 16
    lastMs = now

    let anim = false
    if (openT < 0.998) {
      openT = Math.min(1, openT + dt / 120)
      anim = true
    }
    const hasSubs = activeSlice >= 0 && menuSpec?.slices?.[activeSlice]?.subs?.length > 0
    if (hasSubs && subT < 0.998) {
      subT = Math.min(1, subT + dt / 110)
      anim = true
    } else if (!hasSubs && subT > 0.002) {
      subT = Math.max(0, subT - dt / 90)
      anim = true
    }

    // Smooth magnetic edge-cushion glide (exponential smoothing ~180Hz feel)
    const k = 1 - Math.exp(-0.022 * dt)
    const dShiftX = targetShiftX - curShiftX
    const dShiftY = targetShiftY - curShiftY
    if (Math.abs(dShiftX) > 0.25 || Math.abs(dShiftY) > 0.25) {
      curShiftX += dShiftX * k
      curShiftY += dShiftY * k
      updateHitState()
      anim = true
    } else if (curShiftX !== targetShiftX || curShiftY !== targetShiftY) {
      curShiftX = targetShiftX
      curShiftY = targetShiftY
      updateHitState()
      needsPaint = true
    }

    if (anim || needsPaint) {
      needsPaint = false
      paint()
    }
    if (anim) {
      rafId = requestAnimationFrame(tick)
    } else {
      lastMs = 0
    }
  }

  function schedule() {
    if (!open || rafId) return
    rafId = requestAnimationFrame(tick)
  }

  function hide() {
    if (!open) return
    open = false
    menuSpec = null
    if (rafId) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
    lastMs = 0
    scrim.style.opacity = '0'
    root.style.display = 'none'
    if (ctx) ctx.clearRect(0, 0, vw, vh)
  }

  function openWithSpec(st) {
    resizeCanvas()
    pal = currentRadialPalette()
    scrim.style.background = pal.scrim
    fontBody = getComputedStyle(document.documentElement).getPropertyValue('--flesh-font-body').trim() || '"IBM Plex Sans", system-ui, sans-serif'
    const minDim = Math.min(vw, vh)
    scale = Math.min(1, Math.max(0.62, (minDim - 2 * EDGE_PAD) / (2 * R_SUB_OUT)))
    const base = clampBaseCenter(st.cx, st.cy, vw, vh, scale)
    baseCx = base.cx
    baseCy = base.cy
    px = st.px
    py = st.py
    moved = false
    curShiftX = 0
    curShiftY = 0
    targetShiftX = 0
    targetShiftY = 0
    openT = 0.02
    subT = 0
    activeSlice = -1
    activeSub = -1
    inCenter = true
    outside = false
    menuSpec = st
    open = true
    root.style.display = 'block'
    // Trigger static GPU opacity fade on scrim once
    requestAnimationFrame(() => {
      if (open) scrim.style.opacity = '1'
    })
    updateHitState()
    paint()
    lastMs = 0
    schedule()
  }

  function sync() {
    const br = typeof window !== 'undefined' ? window.__fleshWasm : null
    if (!br || typeof br.exports?.flesh_get_radial_state !== 'function') {
      hide()
      return
    }
    // Fast-path: if already open and WASM still says open, JS owns the 120fps drag loop!
    if (open && typeof br.exports.flesh_is_radial_open === 'function') {
      if ((br.exports.flesh_is_radial_open(br.handle) >>> 0) === 1) {
        if (getUiScale() !== uiScale) onResize()
        return
      }
      hide()
      return
    }
    const cap = 16384
    const ptr = br.exports.blood_alloc(cap, 16) >>> 0
    if (!ptr) return
    let raw = ''
    try {
      const len = br.exports.flesh_get_radial_state(br.handle, ptr, cap) >>> 0
      if (len > 0 && len <= cap) {
        raw = decoder.decode(new Uint8Array(br.exports.memory.buffer, ptr, len))
      }
    } finally {
      br.exports.blood_free(ptr, cap)
    }
    if (!raw) {
      hide()
      return
    }
    try {
      const st = JSON.parse(raw)
      if (!st || !st.open) {
        hide()
        return
      }
      openWithSpec(st)
    } catch {
      hide()
    }
  }

  function updatePointer(clientX, clientY) {
    const rect = surface.getBoundingClientRect()
    px = (clientX - rect.left) / uiScale
    py = (clientY - rect.top) / uiScale
    if (menuSpec && Math.hypot(px - menuSpec.px, py - menuSpec.py) > MOVE_MIN) moved = true
    updateHitState()
  }

  function onMove(clientX, clientY) {
    if (!open) return false
    updatePointer(clientX, clientY)
    schedule()
    return true
  }

  function resolveItem() {
    if (!open || !menuSpec) return null
    const slices = menuSpec.slices || []
    if (inCenter || outside || activeSlice < 0 || activeSlice >= slices.length) return null
    const sl = slices[activeSlice]
    if (Array.isArray(sl.subs) && sl.subs.length > 0) {
      if (activeSub >= 0 && activeSub < sl.subs.length) {
        return sl.subs[activeSub]
      }
      return null
    }
    return sl
  }

  function resolveAction() {
    const it = resolveItem()
    return it ? (it.action || '') : ''
  }

  function commit(clientX, clientY) {
    if (!open) return ''
    if (Number.isFinite(clientX) && Number.isFinite(clientY)) {
      updatePointer(clientX, clientY)
    }
    const it = resolveItem()
    if (!it || !it.action) {
      hide()
      return ''
    }
    // Double confirmation on destructive workspace changes (Reset UI, Template switch, Remove, Delete)
    if (it.confirm) {
      const act = it.action
      const lbl = it.label || 'Confirm'
      menuSpec = {
        open: true,
        title: `${lbl}?`,
        cx: baseCx + curShiftX,
        cy: baseCy + curShiftY,
        px,
        py,
        slices: [
          { label: `Confirm`, action: act, danger: true, icon: it.icon || 'reset', confirm: false, subs: [] },
          { label: 'Cancel', action: '', danger: false, icon: 'cancel', confirm: false, subs: [] },
          { label: 'Cancel', action: '', danger: false, icon: 'cancel', confirm: false, subs: [] },
          { label: 'Cancel', action: '', danger: false, icon: 'cancel', confirm: false, subs: [] },
        ],
      }
      baseCx = menuSpec.cx
      baseCy = menuSpec.cy
      curShiftX = 0
      curShiftY = 0
      targetShiftX = 0
      targetShiftY = 0
      openT = 0.25
      subT = 0
      activeSlice = -1
      activeSub = -1
      inCenter = true
      outside = false
      updateHitState()
      paint()
      schedule()
      return ''
    }
    const act = it.action
    hide()
    return act
  }

  function cancel() {
    hide()
  }

  function isOpen() {
    return open
  }

  function onResize() {
    if (!open || !menuSpec) return
    const previousScale = uiScale
    resizeCanvas()
    px *= previousScale / uiScale
    py *= previousScale / uiScale
    const minDim = Math.min(vw, vh)
    scale = Math.min(1, Math.max(0.62, (minDim - 2 * EDGE_PAD) / (2 * R_SUB_OUT)))
    const base = clampBaseCenter(menuSpec.cx, menuSpec.cy, vw, vh, scale)
    baseCx = base.cx
    baseCy = base.cy
    const shift = computeEdgeShift(baseCx, baseCy, vw, vh, scale, activeSlice, menuSpec.slices || [])
    curShiftX = targetShiftX = shift.dx
    curShiftY = targetShiftY = shift.dy
    updateHitState()
    paint()
    schedule()
  }
  window.addEventListener('resize', onResize)

  function destroy() {
    window.removeEventListener('resize', onResize)
    hide()
    root.remove()
  }

  return { sync, onMove, commit, cancel, isOpen, destroy }
}
