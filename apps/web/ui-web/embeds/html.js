// Agent-authored HTML in an opaque-origin iframe. Threat model: the document is untrusted.
//   * `sandbox="allow-scripts"` only: no same-origin, top navigation, forms, popups or modals.
//   * A strict CSP is the first node parsed, so nothing in the document can load before it applies.
//   * CSP cannot stop a frame from navigating itself, so a second `load` tears the frame down.
import { h, icon } from '../icons.js'

export const keepAlive = true
export const SANDBOX = 'allow-scripts'
export const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none';"
const MIN_H = 120, MAX_H = 1200

const TOKENS = ['--bg-app', '--fg', '--fg-bold', '--fg-muted', '--fg-subtle', '--fmd-accent', '--fmd-bar', '--ok', '--warn', '--danger', '--ctl-bg', '--ctl-bg-hover', '--ctl-border', '--cite-bg', '--cite-border', '--cite-shadow', '--focus-ring', '--flesh-font-display', '--flesh-font-body', '--flesh-font-mono']

/** Live theme tokens as CSS declarations. Anything that could close the block or the tag is dropped. */
export function themeCss(style = getComputedStyle(document.documentElement), light = document.documentElement.dataset.theme === 'light') {
  // The document keeps its own sizes, so shadows are passed on at 100%
  const vars = TOKENS.map(name => [name, style.getPropertyValue(name).trim().replace(/calc\((-?[\d.]+px) \* [\d.]+\)/g, '$1')])
    .filter(([, value]) => value && !/[<>{};]/.test(value))
    .map(([name, value]) => `${name}:${value}`)
  return `:root{color-scheme:${light ? 'light' : 'dark'};${vars.join(';')}}`
}

const BASE_CSS = 'html{background:transparent}body{margin:0;padding:12px;background:transparent;color:var(--fg);font:14px/1.5 var(--flesh-font-body)}h1,h2,h3{font-family:var(--flesh-font-display);color:var(--fg-bold)}code,pre{font-family:var(--flesh-font-mono)}a{color:var(--fmd-accent)}'

/** Runs inside the frame: reports height and accepts theme updates from the parent only. */
function preview(nonce) {
  function measure() {
    const height = Math.ceil(document.documentElement.getBoundingClientRect().height)
    parent.postMessage({ type: 'flesh:resize', nonce, height, viewport: innerHeight, width: innerWidth }, '*')
  }
  addEventListener('message', e => {
    if (e.source !== parent || e.data?.type !== 'flesh:theme') return
    const t = document.getElementById('flesh-theme')
    if (t) t.textContent = String(e.data.css)
  })
  new ResizeObserver(measure).observe(document.documentElement)
  addEventListener('resize', measure) // also confirms a new viewport when the document stayed the same
  addEventListener('load', measure)
}

/** Full `srcdoc`. The CSP comes before every byte of `html`; its doctype is dropped so ours keeps standards mode. */
export function buildSrcdoc(html, css, nonce) {
  const body = String(html ?? '').replace(/^\uFEFF?\s*(?:<!--[\s\S]*?-->\s*)*<!doctype[^>]*>/i, '')
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${CSP}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style id="flesh-theme">${css}</style><style>${BASE_CSS}</style><script>(${preview})(${JSON.stringify(nonce)})</script>${body}`
}

/** Height from a frame message, or 0 when it is not a valid report from our own frame. */
export function frameHeight(event, frameWindow, nonce) {
  const m = event.data
  if (!frameWindow || event.source !== frameWindow || m?.type !== 'flesh:resize' || m.nonce !== nonce) return 0
  return Number.isFinite(m.height) ? Math.min(MAX_H, Math.max(MIN_H, Math.round(m.height))) : 0
}

export function mount(root, ctx) {
  let d = ctx.descriptor, frame = null, nonce = '', abort = null, active = false

  let stable = 0, target = 0, rejected = null
  const shield = h('button', { type: 'button', class: 'fh-shield', 'aria-label': 'Activate this preview', onClick: () => setActive(true) },
    h('span', { class: 'fh-hint' }, icon('expand', 12), 'Click to interact'))
  const note = h('div', { class: 'flesh-embed-note' })
  const wrap = h('div', { class: 'fh' }, shield)
  root.append(wrap, note)

  function setActive(on) {
    active = on
    shield.classList.toggle('is-off', on)
    if (on) frame?.focus({ preventScroll: true })
  }
  const fail = text => {
    note.textContent = text
    note.style.setProperty('display', text ? 'block' : 'none')
  }
  function unload() {
    frame?.remove()
    frame = null
    wrap.style.removeProperty('height')
    rejected = null
  }
  function render(html) {
    unload()
    setActive(false)
    fail('')
    nonce = Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('')
    const fixed = Number(d.props?.height) || 360
    stable = target = Math.min(MAX_H, Math.max(MIN_H, Math.round(fixed)))
    wrap.style.setProperty('height', `${stable}px`)
    let loads = 0
    const mine = frame = h('iframe', {
      class: 'fh-frame', title: d.props?.title || 'Preview', sandbox: SANDBOX, referrerpolicy: 'no-referrer', loading: 'lazy',
      srcdoc: buildSrcdoc(html, themeCss(), nonce),
      style: { height: `${stable}px` },
      onLoad: () => {
        if (++loads < 2 || frame !== mine) return
        unload()
        fail('This preview tried to open another page and was stopped.')
      },
    })
    wrap.insertBefore(mine, shield)
  }
  async function loadHtml() {
    abort?.abort()
    const p = d.props ?? {}
    if (p.html != null) { render(p.html); return }
    const url = p.previewId ? `/api/previews/${encodeURIComponent(p.previewId)}`
      : p.path ? `/api/files/read?${new URLSearchParams({ ...(d.thread_id && { thread: d.thread_id }), path: p.path })}` : ''
    if (!url) { fail('Nothing to preview.'); return }
    const mine = abort = new AbortController()
    fail('Loading…')
    try {
      const res = await ctx.apiFetch(url, { signal: mine.signal })
      if (!res.ok) throw new Error(`Could not load the preview (HTTP ${res.status}).`)
      const body = await res.json()
      if (!mine.signal.aborted) render(body.html ?? body.text ?? '')
    } catch (err) {
      if (!mine.signal.aborted) fail(err.message)
    }
  }

  const onMessage = e => {
    const height = frameHeight(e, frame?.contentWindow, nonce)
    if (!height || e.data.viewport !== target) return
    // Try the reported size inside the old slot first. If the document resizes with
    // its viewport (e.g. 100vh plus padding), restore the viewport and scroll inside.
    if (height === target) {
      stable = target
      rejected = null
      wrap.style.setProperty('height', `${stable}px`)
    } else if (target !== stable) {
      rejected = { height: target, width: e.data.width }
      target = stable
    } else {
      if (height === rejected?.height && e.data.width === rejected.width) return
      target = height
    }
    frame.style.setProperty('height', `${target}px`)
  }
  // Leaving the preview by any route puts the shield back, so page scrolling is never trapped.
  const release = e => { if (active && !wrap.contains(e.target)) setActive(false) }
  const onLeave = () => { if (active) setActive(false) }
  addEventListener('message', onMessage)
  document.addEventListener('pointerdown', release, true)
  document.addEventListener('focusin', release, true)
  wrap.addEventListener('pointerleave', onLeave)

  loadHtml()
  return {
    update(next) { d = next; loadHtml() },
    themeChanged() { frame?.contentWindow?.postMessage({ type: 'flesh:theme', css: themeCss() }, '*') },
    destroy() {
      abort?.abort()
      removeEventListener('message', onMessage)
      document.removeEventListener('pointerdown', release, true)
      document.removeEventListener('focusin', release, true)
      unload()
    },
  }
}
