const root = document.documentElement
const business = root.dataset.style === 'business'
const themeButtons = document.querySelectorAll('[data-theme-btn]')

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

let blood = null
if (root.dataset.style === 'flesh' && fluidCanvas) {
  import('./blood_fluid.js?v=8').then(({ createBloodFluid }) => {
    const pos = measureLogoEmitter()
    blood = createBloodFluid(fluidCanvas, {
      lightMode: root.dataset.theme === 'light',
      emitterU: pos?.nx,
      emitterV: pos?.ny,
    })
    window.__fleshBlood = blood
    if (blood) bindFluidControls()
    if (blood?.setDyeTap) bindInkText()
  }).catch((error) => console.warn('Fluid background unavailable:', error))
}

// Exposed text turns bone over dark blood in Flesh Light
function bindInkText() {
  Promise.all([import('./ink_text.js?v=1'), document.fonts.ready])
    .then(([{ createInkText }]) => createInkText(root, blood))
    .catch((error) => console.warn('Blood-aware text unavailable:', error))
}

function syncLogoSeepOrigin() {
  if (!blood?.setEmitter) return
  const pos = measureLogoEmitter()
  if (!pos) return
  blood.setEmitter(pos.nx, pos.ny)
}

function triggerSwell(x, y, opts = {}) {
  if (!blood || prefersReducedMotion) return
  blood.swell(x, y, opts)
}

function bindFluidControls() {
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

  // Press-and-hold: blood keeps welling up at the live pointer for as long as the button is down
  const HOLD_CONTROL_DELAY_MS = 180
  let holdRaf = 0
  let holdPointerId = null
  let holdX = 0
  let holdY = 0
  let holdFromX = 0
  let holdFromY = 0
  let holdStart = 0
  let holdNextAt = 0

  const clampUnit = (n) => Math.max(-1, Math.min(1, n))

  function holdLoop(now) {
    holdRaf = 0
    if (holdPointerId === null) return
    if (now >= holdNextAt) {
      // Ease from a light trickle to a thick pool over ~2.2s of holding
      const ramp = Math.min(1, Math.max(0, now - holdStart) / 2200)
      const ease = ramp * (2 - ramp)
      triggerSwell(holdX, holdY, {
        strength: 0.4 + 0.34 * ease + Math.random() * 0.08,
        radius: 0.62 + 0.46 * ease + Math.random() * 0.1,
        dirX: clampUnit((holdX - holdFromX) / 48) * 0.85,
        dirY: clampUnit((holdY - holdFromY) / 48) * 0.85,
      })
      holdFromX = holdX
      holdFromY = holdY
      holdNextAt = now + 65 + Math.random() * 20
    }
    holdRaf = requestAnimationFrame(holdLoop)
  }

  function startHold(e, onControl) {
    if (!blood || prefersReducedMotion) return
    stopHold()
    holdPointerId = e.pointerId
    holdX = holdFromX = e.clientX
    holdY = holdFromY = e.clientY
    holdStart = performance.now()
    // Buttons and links swell on click already, so only a deliberate hold feeds them
    holdNextAt = holdStart + (onControl ? HOLD_CONTROL_DELAY_MS : 75)
    if (!onControl) triggerSwell(holdX, holdY, { strength: 0.72, radius: 0.88 })
    holdRaf = requestAnimationFrame(holdLoop)
  }

  function stopHold() {
    holdPointerId = null
    if (holdRaf) cancelAnimationFrame(holdRaf)
    holdRaf = 0
  }

  // Anything not inside one of these is empty space (page, column gaps, hero, footer wrapper, dividers)
  const CONTENT_SELECTOR = [
    'h1, h2, h3, h4, h5, h6, p, pre, code, span, li, a, button, summary, strong, em',
    'input, textarea, select, label, svg',
    '.card, .code-box, .inline-cmd, .pill-selector, .badge, .footer-note, .seep-control',
  ].join(', ')

  let draggingFromEmpty = false

  function isEmptySpace(target) {
    return target instanceof Element && !target.closest(CONTENT_SELECTOR)
  }

  function isOnScrollbar(e) {
    return e.clientX >= root.clientWidth || e.clientY >= root.clientHeight
  }

  function endPress() {
    stopHold()
    draggingFromEmpty = false
    document.body.classList.remove('is-blood-dragging')
  }

  document.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !e.isPrimary || isOnScrollbar(e)) return
    const target = e.target instanceof Element ? e.target : null
    if (isEmptySpace(target)) {
      e.preventDefault()
      draggingFromEmpty = true
      document.body.classList.add('is-blood-dragging')
      // preventDefault also skips the usual click-away deselect and blur, so do both here
      window.getSelection()?.removeAllRanges()
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    }
    if (target?.closest('input, textarea, select, label')) return
    startHold(e, !!target?.closest('button, a, summary'))
  }, { passive: false })

  // Native text selection starts from mousedown, not pointerdown
  document.addEventListener('mousedown', (e) => {
    if (e.button === 0 && !isOnScrollbar(e) && isEmptySpace(e.target)) e.preventDefault()
  }, { passive: false })

  document.addEventListener('selectstart', (e) => {
    if (draggingFromEmpty) e.preventDefault()
  })

  window.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'mouse' && (e.buttons & 1) === 0) {
      if (holdPointerId !== null || draggingFromEmpty) endPress()
      return
    }
    if (e.pointerId !== holdPointerId) return
    holdX = e.clientX
    holdY = e.clientY
  }, { passive: true })

  for (const type of ['pointerup', 'pointercancel']) {
    window.addEventListener(type, (e) => {
      if (e.isPrimary) endPress()
    }, { passive: true })
  }
  window.addEventListener('blur', endPress)
  window.addEventListener('contextmenu', endPress)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) endPress()
  })

  if (logoAnchor) {
    logoAnchor.disabled = false
    logoAnchor.removeAttribute('aria-hidden')
    logoAnchor.setAttribute('aria-label', 'FLESH — trigger arterial swell')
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

  let scrollRaf = 0
  function handleScroll() {
    if (scrollRaf) return
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0
      syncLogoSeepOrigin()
    })
  }

  window.addEventListener('scroll', handleScroll, { passive: true })
}

// ---------------------------------------------------------------------------
// 2. Optically Balanced 2-Row 4px-Aligned Dither Dividers (unique across span)
// ---------------------------------------------------------------------------
function dividerHash(seed, r, c) {
  // Deterministic 32-bit avalanche hash -> [0, 1); non-periodic and non-mirrored
  let h = (Math.imul(c + 1, 374761393) ^ Math.imul(r + 1, 668265263) ^ Math.imul(seed + 1, 2147483647)) >>> 0
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

function drawBayerDivider(canvas, seed = 0) {
  const light = root.dataset.theme === 'light'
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
  if (root.dataset.style === 'business') {
    ctx.fillStyle = getComputedStyle(canvas).getPropertyValue('--border-soft').trim()
    ctx.fillRect(0, Math.round(3.5 * dpr) / dpr, w, 1)
    return
  }

  const step = 4
  const maxCols = Math.max(2, Math.floor(w / step))
  // Asymmetric phase per divider so every divider is unique while staying center-weighted
  const ph1 = 1.31 + seed * 2.17
  const ph2 = 0.67 + seed * 1.63
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < maxCols; c++) {
      const u = c / (maxCols - 1)
      // Smooth center-balanced density envelope (densest across middle, feathering at both ends)
      const dist = Math.abs(u - 0.5) * 2
      const baseEnv = Math.pow(Math.max(0, 1 - dist * dist), 0.78)
      // Gentle non-mirrored organic wave modulation damped toward the edges (preserves L/R balance)
      const drift = (Math.sin(u * 13.4 + ph1) * 0.085 + Math.sin(u * 27.1 + ph2) * 0.05) * (0.25 + 0.75 * baseEnv)
      const density = Math.max(0.06, Math.min(1, baseEnv + drift))

      // Combine Bayer 4x4 tactile cadence with non-repeating per-cell hash so nothing repeats or mirrors
      const bayer = (BAYER4[((r + seed) & 3) * 4 + ((c + seed * 3) & 3)] + 0.5) / 16
      const jitter = dividerHash(seed, r, c)
      const thresh = bayer * 0.55 + jitter * 0.45
      const cutoff = 0.08 + density * 0.64

      if (thresh < cutoff) {
        const x = c * step + 1.0
        const y = r * step + 1.5
        const fleckRoll = dividerHash(seed + 97, r + 11, c + 31)
        const isBoneFleck = fleckRoll < (0.14 + 0.16 * density) && density > 0.24
        const alphaJitter = 0.84 + dividerHash(seed + 41, r + 5, c + 17) * 0.32
        if (business) {
          ctx.globalAlpha = 0.18 + 0.26 * density
          ctx.fillStyle = isBoneFleck
            ? (light ? '#2563EB' : '#60A5FA')
            : (light ? '#64748B' : '#94A3B8')
          ctx.fillRect(x, r * step + 1, 2, 2)
          continue
        }
        if (light) {
          // Interleave bone with dark ink so the pattern survives a passing swell.
          ctx.globalAlpha = 0.52 + 0.20 * density
          ctx.fillStyle = isBoneFleck ? '#FAF6F0' : fleckRoll > 0.78 ? '#751223' : '#1A1214'
        } else if (isBoneFleck) {
          const a = Math.min(0.42, (0.24 * density + 0.08) * alphaJitter).toFixed(3)
          ctx.fillStyle = `rgba(239, 232, 223, ${a})`
        } else {
          const a = Math.min(0.52, (0.35 * density + 0.09) * alphaJitter).toFixed(3)
          ctx.fillStyle = `rgba(196, 118, 130, ${a})`
        }
        ctx.fillRect(x, y - 0.8, 1.6, 1.6)
      }
    }
  }
  ctx.globalAlpha = 1
}

const bayerDividers = Array.from(document.querySelectorAll('canvas.bayer-divider'))
function redrawAllDividers() {
  for (let i = 0; i < bayerDividers.length; i++) drawBayerDivider(bayerDividers[i], i)
}

// The synchronous bootstrap owns the theme, including cross-tab changes.
function syncTheme() {
  const theme = root.dataset.theme
  for (const button of themeButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.themeBtn === theme))
  }
  blood?.setLightMode(theme === 'light')
  redrawAllDividers()
}

document.addEventListener('flesh-theme-change', syncTheme)
syncTheme()

// ---------------------------------------------------------------------------
// Sliding cards (<details>) and the agent brief preview
// ---------------------------------------------------------------------------
const slides = new WeakMap()

// Animate from wherever `clip` is now, so a click mid-slide reverses smoothly.
function slide(clip, from, to, onDone) {
  slides.get(clip)?.cancel()
  const animation = clip.animate({ height: [`${from}px`, `${to}px`] }, {
    duration: prefersReducedMotion ? 0 : 320,
    easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
  })
  slides.set(clip, animation)
  animation.onfinish = onDone
}

for (const card of document.querySelectorAll('details.card-steps')) {
  const clip = card.querySelector('.steps-clip')
  card.querySelector('summary').addEventListener('click', (e) => {
    e.preventDefault()
    const opening = !card.open || card.classList.contains('is-closing')
    const from = card.open ? clip.offsetHeight : 0
    card.open = true
    card.classList.toggle('is-closing', !opening)
    slide(clip, from, opening ? clip.scrollHeight : 0, () => {
      if (opening) return
      card.open = false
      card.classList.remove('is-closing')
    })
  })
}

for (const toggle of document.querySelectorAll('.peek-toggle')) {
  const box = toggle.closest('.peek')
  const clip = box.querySelector('.peek-clip')
  toggle.addEventListener('click', () => {
    const from = clip.offsetHeight
    slides.get(clip)?.cancel()
    const open = box.classList.toggle('is-open')
    toggle.setAttribute('aria-expanded', String(open))
    toggle.setAttribute('aria-label', open ? 'Collapse agent brief' : 'Show full agent brief')
    slide(clip, from, clip.offsetHeight) // resting height of the new state
  })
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
// 4. Install target selector, preset to the visitor's OS
// ---------------------------------------------------------------------------
const osSwitch = document.getElementById('os-switch')
const osButtons = Array.from(document.querySelectorAll('[data-os]'))
const installPanels = document.querySelectorAll('[data-install-panel]')
const unixPanel = document.getElementById('install-unix')
const unixLabel = document.getElementById('unix-label')

function selectOs(os) {
  const unix = os === 'macos' || os === 'linux'
  osSwitch.dataset.active = os
  for (const btn of osButtons) {
    const active = btn.dataset.os === os
    btn.classList.toggle('is-active', active)
    btn.setAttribute('aria-selected', String(active))
    btn.tabIndex = active ? 0 : -1
  }
  for (const panel of installPanels) {
    panel.hidden = panel.dataset.installPanel !== (unix ? 'unix' : os)
  }
  // macOS and Linux share one command, so only its label changes.
  if (unix) {
    unixPanel.setAttribute('aria-labelledby', `tab-os-${os}`)
    unixLabel.textContent = `${os === 'linux' ? 'Linux' : 'macOS'} · Terminal`
  }
}

function detectOs() {
  const platform = navigator.userAgentData?.platform || navigator.platform || navigator.userAgent
  if (/mac|iphone|ipad|darwin/i.test(platform)) return 'macos'
  if (/win/i.test(platform)) return 'windows'
  if (/linux|android|x11|cros|chrome ?os/i.test(platform)) return 'linux'
  return 'macos'
}

selectOs(detectOs())

osButtons.forEach((btn, i) => {
  btn.addEventListener('click', () => selectOs(btn.dataset.os))
  btn.addEventListener('keydown', (e) => {
    const last = osButtons.length - 1
    const next = {
      ArrowLeft: i === 0 ? last : i - 1,
      ArrowRight: i === last ? 0 : i + 1,
      Home: 0,
      End: last,
    }[e.key]
    if (next === undefined) return
    e.preventDefault()
    selectOs(osButtons[next].dataset.os)
    osButtons[next].focus()
  })
})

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
// 6. Resize handling for dividers and the optional fluid canvas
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

window.addEventListener('resize', handleResize, { passive: true })
