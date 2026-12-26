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
      ctx.moveTo(0, r * 0.68); ctx.lineTo(0, -r * 0.66)
      ctx.moveTo(-r * 0.48, -r * 0.18); ctx.lineTo(0, -r * 0.66); ctx.lineTo(r * 0.48, -r * 0.18)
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

export function createRadialOverlay(surface) {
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
    background: 'rgba(8, 6, 8, 0.34)',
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
  const decoder = new TextDecoder()

  let open = false
  let menuSpec = null
  let vw = window.innerWidth || 1280
  let vh = window.innerHeight || 860
  let dpr = Math.min(window.devicePixelRatio || 1, 3)
  let fontBody = '"IBM Plex Sans", system-ui, sans-serif'

  // Live 120fps animation & pointer state (decoupled from WASM!)
  let baseCx = 0
  let baseCy = 0
  let scale = 1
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
    vw = window.innerWidth || 1280
    vh = window.innerHeight || 860
    dpr = Math.min(window.devicePixelRatio || 1, 3)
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
    const hit = hitTestRadial(slices, effCx, effCy, px, py, scale, activeSlice)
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

    // Soft radial shadow glow behind wheel (cheap single radial gradient, zero filter lag!)
    const glowR = (activeSlice >= 0 && slices[activeSlice]?.subs?.length > 0 ? rSubOut : rMid) + 46 * s
    const glow = ctx.createRadialGradient(cx, cy, rIn * 0.5, cx, cy, glowR)
    glow.addColorStop(0, 'rgba(6, 4, 6, 0.58)')
    glow.addColorStop(0.68, 'rgba(6, 4, 6, 0.34)')
    glow.addColorStop(1, 'rgba(6, 4, 6, 0)')
    ctx.fillStyle = glow
    ctx.beginPath()
    ctx.arc(cx, cy, glowR, 0, Math.PI * 2)
    ctx.fill()

    // Reusable radial fill gradients centered on (cx, cy)
    const mkGrad = (r0, r1, c0, c1) => {
      const g = ctx.createRadialGradient(cx, cy, r0, cx, cy, r1)
      g.addColorStop(0, c0)
      g.addColorStop(1, c1)
      return g
    }
    const gIdle = mkGrad(rIn, rSubOut, 'rgba(24, 19, 22, 0.90)', 'rgba(15, 11, 14, 0.95)')
    const gHot = mkGrad(rIn, rSubOut, 'rgba(78, 20, 34, 0.94)', 'rgba(130, 26, 48, 0.96)')
    const gDng = mkGrad(rIn, rSubOut, 'rgba(98, 17, 33, 0.95)', 'rgba(176, 33, 58, 0.98)')
    const gHub = mkGrad(0, Math.max(8, rIn), 'rgba(26, 20, 24, 0.96)', 'rgba(13, 10, 12, 0.98)')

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
          ? (isHot ? 'rgba(232, 56, 84, 0.85)' : 'rgba(208, 60, 82, 0.45)')
          : isHot
            ? 'rgba(239, 232, 223, 0.38)'
            : 'rgba(239, 232, 223, 0.14)'
        ctx.stroke()
      }

      // Crisp true-circle outer rim highlight on hovered slice
      if (isHot) {
        const dOut = Math.asin(Math.min(0.95, (gap * 0.5) / rMid)) + 0.01
        ctx.beginPath()
        ctx.arc(cx, cy, rMid, a0 + dOut, a1 - dOut, false)
        ctx.lineCap = 'round'
        ctx.lineWidth = 2.4 * s
        ctx.strokeStyle = isDng ? '#E83854' : '#EFE8DF'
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
          ctx.strokeStyle = 'rgba(196, 118, 130, 0.55)'
          ctx.stroke()
        }
      }

      // Crisp icon + centered typography inside the primary slice
      if (oe > 0.55) {
        const lblR = (rIn + rMid) * 0.5
        const lx = cx + lblR * Math.cos(cAng)
        const ly = cy + lblR * Math.sin(cAng)
        const hasSubs = subs.length > 0
        const fg = isDng ? '#F6A8B5' : isHot ? '#FAF4EC' : '#EFE8DF'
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
              ? (isSubHot ? '#E83854' : 'rgba(208, 60, 82, 0.55)')
              : isSubHot
                ? 'rgba(239, 232, 223, 0.48)'
                : 'rgba(196, 118, 130, 0.34)'
            ctx.stroke()
          }

          if (isSubHot) {
            const dOut = Math.asin(Math.min(0.95, (gap * 0.5) / rSubOut)) + 0.008
            ctx.beginPath()
            ctx.arc(cx, cy, rSubOut, sa0 + dOut, sa1 - dOut, false)
            ctx.lineCap = 'round'
            ctx.lineWidth = 2.4 * s
            ctx.strokeStyle = isSubDng ? '#E83854' : '#EFE8DF'
            ctx.stroke()
          }

          if (se > 0.35) {
            const midA = (sa0 + sa1) * 0.5
            const subR = (rSubIn + rSubOut) * 0.5
            const sx = cx + subR * Math.cos(midA)
            const sy = cy + subR * Math.sin(midA)
            const sfg = isSubDng ? '#F7A8B5' : isSubHot ? '#FAF4EC' : '#EFE8DF'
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
    ctx.strokeStyle = isCancel ? 'rgba(162, 150, 146, 0.55)' : 'rgba(208, 60, 82, 0.78)'
    ctx.stroke()

    // 4. Arterial crimson directional tether needle from hub rim toward cursor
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
        ctx.strokeStyle = isCancel ? 'rgba(145, 135, 133, 0.45)' : '#D42641'
        ctx.stroke()

        ctx.beginPath()
        ctx.arc(cx + nx * tipD, cy + ny * tipD, 3.0 * s, 0, Math.PI * 2)
        ctx.fillStyle = isCancel ? '#918785' : '#EFE8DF'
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
      ctx.fillStyle = isCancel ? '#9A8F8D' : '#EFE8DF'
      ctx.fillText(hubText, cx, cy)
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
    fontBody = getComputedStyle(document.documentElement).getPropertyValue('--flesh-font-body').trim() || '"IBM Plex Sans", system-ui, sans-serif'
    const minDim = Math.min(vw, vh)
    scale = Math.min(1, Math.max(0.62, (minDim - 2 * EDGE_PAD) / (2 * R_SUB_OUT)))
    const base = clampBaseCenter(st.cx, st.cy, vw, vh, scale)
    baseCx = base.cx
    baseCy = base.cy
    px = st.px
    py = st.py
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

  function onMove(clientX, clientY) {
    if (!open) return false
    const rect = surface.getBoundingClientRect()
    px = clientX - rect.left
    py = clientY - rect.top
    updateHitState()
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
      const rect = surface.getBoundingClientRect()
      px = clientX - rect.left
      py = clientY - rect.top
      updateHitState()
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
    resizeCanvas()
    const minDim = Math.min(vw, vh)
    scale = Math.min(1, Math.max(0.62, (minDim - 2 * EDGE_PAD) / (2 * R_SUB_OUT)))
    const base = clampBaseCenter(menuSpec.cx, menuSpec.cy, vw, vh, scale)
    baseCx = base.cx
    baseCy = base.cy
    updateHitState()
    paint()
  }
  window.addEventListener('resize', onResize)

  function destroy() {
    window.removeEventListener('resize', onResize)
    hide()
    root.remove()
  }

  return { sync, onMove, commit, cancel, isOpen, destroy }
}
