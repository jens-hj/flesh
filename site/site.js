import { createBloodFluid } from './blood_fluid.js?v=3'

const BAYER4 = [
   0,  8,  2, 10,
  12,  4, 14,  6,
   3, 11,  1,  9,
  15,  7, 13,  5,
]

const prefersReducedMotion =
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches

// ---------------------------------------------------------------------------
// 1. Live WebGL2 Blood Fluid Background + Mouse Wake + Click Swells
// ---------------------------------------------------------------------------
const fluidCanvas = document.getElementById('blood-fluid')
const logoAnchor = document.getElementById('flesh-logo-trigger')

function measureLogoEmitter() {
  if (!logoAnchor) return null
  const r = logoAnchor.getBoundingClientRect()
  if (r.width <= 0 || r.height <= 0) return null
  const vw = Math.max(1, window.innerWidth)
  const vh = Math.max(1, window.innerHeight)
  const cx = r.left + r.width * 0.5
  const cy = r.top + r.height * 0.5
  return {
    cx,
    cy,
    nx: cx / vw,
    ny: 1 - cy / vh,
  }
}

const initialLogoPos = measureLogoEmitter()
const blood = fluidCanvas
  ? createBloodFluid(
      fluidCanvas,
      initialLogoPos ? { emitterU: initialLogoPos.nx, emitterV: initialLogoPos.ny } : undefined,
    )
  : null
if (typeof window !== 'undefined') window.__fleshBlood = blood

function syncLogoSeepOrigin() {
  if (!blood?.setEmitter) return
  const pos = measureLogoEmitter()
  if (!pos) return
  blood.setEmitter(pos.nx, pos.ny)
}

let lastPtrX = NaN
let lastPtrY = NaN
window.addEventListener('pointermove', (e) => {
  if (!blood || prefersReducedMotion) return
  if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return
  if (!Number.isNaN(lastPtrX)) {
    blood.stir?.(e.clientX, e.clientY, e.clientX - lastPtrX, e.clientY - lastPtrY)
  }
  lastPtrX = e.clientX
  lastPtrY = e.clientY
}, { passive: true })

window.addEventListener('pointerleave', () => {
  lastPtrX = NaN
  lastPtrY = NaN
}, { passive: true })

window.addEventListener('blur', () => {
  lastPtrX = NaN
  lastPtrY = NaN
})

function triggerSwell(x, y, opts = {}) {
  if (!blood || prefersReducedMotion) return
  blood.swell(x, y, opts)
}

// Gentle swell on ambient clicks outside inputs/sliders so the canvas feels alive
document.addEventListener('pointerdown', (e) => {
  if (!blood || prefersReducedMotion || e.button !== 0) return
  const target = e.target
  if (target && target.closest && target.closest('input[type="range"]')) return
  const isButton = !!(target && target.closest && target.closest('button, a'))
  if (!isButton) {
    triggerSwell(e.clientX, e.clientY, { strength: 0.72, radius: 0.88 })
  }
}, { passive: true })

if (logoAnchor) {
  logoAnchor.addEventListener('click', () => {
    const pos = measureLogoEmitter()
    if (!pos) return
    blood?.setEmitter?.(pos.nx, pos.ny)
    triggerSwell(pos.cx, pos.cy, { strength: 1.4, radius: 1.18 })
  })
}

syncLogoSeepOrigin()
window.addEventListener('load', syncLogoSeepOrigin, { passive: true })
if (document.fonts && document.fonts.ready) {
  document.fonts.ready.then(syncLogoSeepOrigin).catch(() => {})
}

// ---------------------------------------------------------------------------
// 2. Exact 2-Row 4px-Aligned Bayer 4x4 Dither Dividers (matches pkg/ui/theme.blood)
// ---------------------------------------------------------------------------
function drawBayerDivider(canvas) {
  const rect = canvas.getBoundingClientRect()
  const w = Math.max(1, Math.floor(rect.width))
  const h = 8
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const pw = Math.round(w * dpr)
  const ph = Math.round(h * dpr)
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw
    canvas.height = ph
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w, h)

  const step = 4
  const maxCols = Math.max(2, Math.floor(w / step))
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < maxCols; c++) {
      const b = BAYER4[(r & 3) * 4 + (c & 3)]
      const frac = 1 - c / (maxCols - 1)
      const threshold = Math.floor(frac * 10.5 + 1.5)
      if (b < threshold) {
        const x = c * step + 1.0
        const y = r * step + 1.5
        const isBoneFleck = ((c + r) & 3) === 0 && frac > 0.25
        if (isBoneFleck) {
          const a = (0.22 * frac + 0.08).toFixed(3)
          ctx.fillStyle = `rgba(239, 232, 223, ${a})`
        } else {
          const a = (0.34 * frac + 0.09).toFixed(3)
          ctx.fillStyle = `rgba(196, 118, 130, ${a})`
        }
        ctx.fillRect(x, y - 0.8, 1.6, 1.6)
      }
    }
  }
}

const bayerDividers = Array.from(document.querySelectorAll('canvas.bayer-divider'))
function redrawAllDividers() {
  for (const c of bayerDividers) drawBayerDivider(c)
}

// ---------------------------------------------------------------------------
// 3. Sleek Boney White Sliding Pill Selector ("For Humans" | "For Agents")
// ---------------------------------------------------------------------------
const modeToggle = document.getElementById('mode-toggle')
const modeButtons = Array.from(document.querySelectorAll('[data-mode-btn]'))
const modePanels = Array.from(document.querySelectorAll('[data-mode-panel]'))

let currentMode = 'humans'

function setMode(nextMode, opts = {}) {
  const normalized = nextMode === 'agents' ? 'agents' : 'humans'
  const changed = normalized !== currentMode
  currentMode = normalized

  if (modeToggle) {
    modeToggle.dataset.active = normalized
  }

  for (const btn of modeButtons) {
    const active = btn.dataset.modeBtn === normalized
    btn.classList.toggle('is-active', active)
    btn.setAttribute('aria-selected', active ? 'true' : 'false')
    btn.tabIndex = active ? 0 : -1
  }

  for (const panel of modePanels) {
    const active = panel.dataset.modePanel === normalized
    panel.hidden = !active
    if (active) {
      panel.classList.remove('panel-enter')
      void panel.offsetWidth
      panel.classList.add('panel-enter')
    }
  }

  if (changed && !opts.silent && modeToggle) {
    const r = modeToggle.getBoundingClientRect()
    const cx = Number.isFinite(opts.clientX) && opts.clientX > 0
      ? opts.clientX
      : r.left + r.width * (normalized === 'agents' ? 0.72 : 0.28)
    const cy = Number.isFinite(opts.clientY) && opts.clientY > 0
      ? opts.clientY
      : r.top + r.height * 0.5
    const dirX = normalized === 'agents' ? 1.05 : -1.05
    triggerSwell(cx, cy, { strength: 1.05, radius: 1.0, dirX })
  }

  if (opts.updateUrl !== false && typeof history !== 'undefined' && history.replaceState) {
    const url = new URL(window.location.href)
    if (normalized === 'agents') {
      url.hash = 'agents'
    } else if (url.hash === '#agents') {
      url.hash = ''
    }
    try {
      history.replaceState(null, '', url.toString())
    } catch {}
  }

  // Redraw any newly revealed Bayer dividers inside the active panel
  requestAnimationFrame(redrawAllDividers)
}

for (const btn of modeButtons) {
  btn.addEventListener('click', (e) => {
    setMode(btn.dataset.modeBtn, { clientX: e.clientX, clientY: e.clientY })
  })
  btn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      const next = currentMode === 'humans' ? 'agents' : 'humans'
      setMode(next)
      const nextBtn = modeButtons.find((b) => b.dataset.modeBtn === next)
      nextBtn?.focus()
    }
  })
}

// Respect #agents or ?mode=agents deep links
const initUrl = new URL(window.location.href)
const startAgents = initUrl.hash === '#agents' || initUrl.searchParams.get('mode') === 'agents'
setMode(startAgents ? 'agents' : 'humans', { instant: true, silent: true, updateUrl: false })

// ---------------------------------------------------------------------------
// 4. Install Mode Sliding Pill Selector (Native App & CLI | Zero-Build Peer | From Source)
// ---------------------------------------------------------------------------
const installToggle = document.getElementById('install-toggle')
const installTabs = Array.from(document.querySelectorAll('[data-install-tab]'))
const installPanels = Array.from(document.querySelectorAll('[data-install-panel]'))
const installOrder = installTabs.map((t) => t.dataset.installTab)
let currentInstallTab = installOrder[0] || 'native'

function setInstallTab(name, opts = {}) {
  const prevIdx = installOrder.indexOf(currentInstallTab)
  const nextIdx = installOrder.indexOf(name)
  if (nextIdx === -1) return
  const changed = name !== currentInstallTab
  currentInstallTab = name

  if (installToggle) {
    installToggle.dataset.active = name
  }

  for (const t of installTabs) {
    const active = t.dataset.installTab === name
    t.classList.toggle('is-active', active)
    t.setAttribute('aria-selected', active ? 'true' : 'false')
    t.tabIndex = active ? 0 : -1
  }
  for (const p of installPanels) {
    p.hidden = p.dataset.installPanel !== name
  }

  if (changed && !opts.silent && installToggle) {
    const r = installToggle.getBoundingClientRect()
    const frac = (nextIdx + 0.5) / Math.max(1, installOrder.length)
    const cx = Number.isFinite(opts.clientX) && opts.clientX > 0
      ? opts.clientX
      : r.left + r.width * frac
    const cy = Number.isFinite(opts.clientY) && opts.clientY > 0
      ? opts.clientY
      : r.top + r.height * 0.5
    const dirX = nextIdx > prevIdx ? 0.85 : -0.85
    triggerSwell(cx, cy, { strength: 0.85, radius: 0.9, dirX })
  }
}

for (const t of installTabs) {
  t.addEventListener('click', (e) => {
    setInstallTab(t.dataset.installTab, { clientX: e.clientX, clientY: e.clientY })
  })
  t.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      const idx = installOrder.indexOf(currentInstallTab)
      const delta = e.key === 'ArrowRight' ? 1 : -1
      const next = installOrder[(idx + delta + installOrder.length) % installOrder.length]
      setInstallTab(next)
      const nextBtn = installTabs.find((b) => b.dataset.installTab === next)
      nextBtn?.focus()
    }
  })
}

// ---------------------------------------------------------------------------
// 5. 1-Click Copy Buttons with Vital Confirmation + Subtle Swell
// ---------------------------------------------------------------------------
async function copyString(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    await navigator.clipboard.writeText(text)
    return
  }
  const ta = document.createElement('textarea')
  ta.value = text
  ta.style.position = 'fixed'
  ta.style.opacity = '0'
  document.body.appendChild(ta)
  ta.select()
  document.execCommand('copy')
  document.body.removeChild(ta)
}

const copyTimers = new WeakMap()

for (const btn of document.querySelectorAll('[data-copy-target]')) {
  btn.addEventListener('click', async (e) => {
    const targetId = btn.getAttribute('data-copy-target')
    const el = targetId ? document.getElementById(targetId) : null
    if (!el) return
    const text = el.textContent ? el.textContent.trim() : ''
    if (!text) return
    try {
      await copyString(text)
      btn.classList.add('is-copied')
      const lbl = btn.querySelector('.copy-label')
      const orig = btn.dataset.origLabel || (lbl ? lbl.textContent : 'Copy')
      btn.dataset.origLabel = orig
      if (lbl) lbl.textContent = 'Copied'
      const prev = copyTimers.get(btn)
      if (prev) clearTimeout(prev)
      copyTimers.set(btn, setTimeout(() => {
        btn.classList.remove('is-copied')
        if (lbl) lbl.textContent = orig
      }, 1700))

      const r = btn.getBoundingClientRect()
      const cx = Number.isFinite(e.clientX) && e.clientX > 0 ? e.clientX : r.left + r.width * 0.5
      const cy = Number.isFinite(e.clientY) && e.clientY > 0 ? e.clientY : r.top + r.height * 0.5
      triggerSwell(cx, cy, { strength: 0.95, radius: 0.92 })
    } catch (err) {
      console.warn('Copy failed:', err)
    }
  })
}

// ---------------------------------------------------------------------------
// 6. Reactive Seep Speed Micro-Control (footer, default 5%)
// ---------------------------------------------------------------------------
const seepSlider = document.getElementById('seep-speed-slider')
const seepValueEl = document.getElementById('seep-speed-val')

function updateSeepUi(pct) {
  const clamped = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)))
  if (seepSlider) {
    seepSlider.value = String(clamped)
    seepSlider.style.setProperty('--pct', `${clamped}%`)
  }
  if (seepValueEl) {
    seepValueEl.textContent = `${clamped}%`
  }
  blood?.setConfig?.({ seepPct: clamped })
}

if (seepSlider) {
  updateSeepUi(5)
  seepSlider.addEventListener('input', () => {
    updateSeepUi(seepSlider.value)
  })
}

// ---------------------------------------------------------------------------
// 7. Resize & Scroll Handling for Sharp Canvases + Live Hero Seep Tracking
// ---------------------------------------------------------------------------
let resizeRaf = 0
function handleResize() {
  if (resizeRaf) return
  resizeRaf = requestAnimationFrame(() => {
    resizeRaf = 0
    redrawAllDividers()
    syncLogoSeepOrigin()
  })
}

let scrollRaf = 0
function handleScroll() {
  if (scrollRaf) return
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0
    syncLogoSeepOrigin()
  })
}

window.addEventListener('resize', handleResize, { passive: true })
window.addEventListener('scroll', handleScroll, { passive: true })
redrawAllDividers()
