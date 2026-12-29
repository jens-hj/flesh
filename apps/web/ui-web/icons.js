// Single-ink 14x14 line glyphs for DOM embeds, mirroring `flesh_draw_icon` in pkg/ui/theme.blood.
// Same rules as the canvas set: 1.35px round-cap strokes, geometry inside [2..12], no fills.
// Also holds the tiny DOM builder every embed uses, so no embed ever needs innerHTML for data.

const SVG_NS = 'http://www.w3.org/2000/svg'
const ring = (x, y, r) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`

export const ICONS = Object.freeze({
  // Mirrored from pkg/ui/theme.blood
  terminal: 'M2.6 3.8L5.8 7L2.6 10.2M7.4 10.2H11.4', // `command`
  file: 'M3.4 2.2H7.8L10.6 5V11.8H3.4V2.2M5.6 8.2H8.4', // `read`
  search: `${ring(6.2, 6.2, 4)}M9.03 9.03L11.8 11.8`,
  close: 'M3 3L11 11M11 3L3 11',
  update: 'M7 2.4V8.6M4.2 5.8L7 8.6L9.8 5.8M2.8 11.4H11.2',
  lock: 'M3 6.4H11V11.8H3V6.4M4.6 6.4C4.6 .8 9.4 .8 9.4 6.4',
  check: 'M3.2 7.4L5.8 10L10.8 4.2',
  warning: 'M7 2.4L12 11.4H2L7 2.4M7 5.5V7.3M7 9.3H7.05', // `error`
  acp: 'M5 2V5M9 2V5M3 5H11M3.6 5Q3.6 10 7 10M10.4 5Q10.4 10 7 10M7 10V12',
  models: 'M7 2.2L12 4.9L7 7.6L2 4.9L7 2.2M2 9.1L7 11.8L12 9.1',
  runs: 'M4 2.6L11.2 7L4 11.4V2.6',
  refresh: 'M11.42 8.08A4.55 4.55 0 1 1 10.22 3.78L11.55 5.05M11.55 2.45V5.05H8.95',
  chevron_right: 'M5.4 3.8L8.6 7L5.4 10.2',
  chevron_down: 'M3.8 5.4L7 8.6L10.2 5.4',
  // New glyphs: add the same geometry to theme.blood when a Blood view needs them
  machine_desktop: 'M2.2 2.6H11.8V8.8H2.2V2.6M7 8.8V11.4M4.6 11.4H9.4',
  machine_laptop: 'M3.2 3H10.8V8.6H3.2V3M2 11H12',
  machine_server: 'M2.4 2.6H11.6V11.4H2.4V2.6M2.4 7H11.6M4.7 4.8H5.3M4.7 9.2H5.3',
  branch: `${ring(4, 3.5, 1.4)}${ring(4, 10.5, 1.4)}${ring(10, 3.5, 1.4)}M4 4.9V9.1M10 4.9C10 7.4 6.4 6.6 4.9 9.3`,
  copy: 'M5.2 5.2H11.8V11.8H5.2V5.2M8.8 5.2V2.2H2.2V8.8H5.2',
  cite: 'M5.8 7.2H2.8V4H5.8V7.2C5.8 8.9 5 9.9 3.6 10.2M11.2 7.2H8.2V4H11.2V7.2C11.2 8.9 10.4 9.9 9 10.2',
  expand: 'M8.4 2.2H11.8V5.6M11.8 2.2L8.2 5.8M5.6 11.8H2.2V8.4M2.2 11.8L5.8 8.2',
  diff: 'M7 2.4V7.6M4.4 5H9.6M4.4 10.8H9.6',
  view_split: 'M2.2 2.6H11.8V11.4H2.2V2.6M7 2.6V11.4',
  view_stacked: 'M2.2 2.6H11.8V11.4H2.2V2.6M2.2 7H11.8',
  whitespace: 'M2.6 6.2V9.4H11.4V6.2',
  table: 'M2.2 2.6H11.8V11.4H2.2V2.6M2.2 5.6H11.8M6 5.6V11.4',
})

/** Detached `<svg>` element. Unknown kinds draw the document glyph. */
export function icon(kind, size = 14) {
  const svg = document.createElementNS(SVG_NS, 'svg')
  for (const [k, v] of Object.entries({
    viewBox: '0 0 14 14', fill: 'none', stroke: 'currentColor',
    'stroke-width': size <= 12 ? 1.25 : 1.35, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    'aria-hidden': 'true', class: 'flesh-ico',
  })) svg.setAttribute(k, String(v))
  for (const k of ['width', 'height']) svg.style.setProperty(k, `calc(${size}px * var(--ui-scale, 1))`)
  const path = document.createElementNS(SVG_NS, 'path')
  path.setAttribute('d', ICONS[kind] ?? ICONS.file)
  svg.appendChild(path)
  return svg
}

function applyProps(node, props) {
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue
    if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v)
    else if (k === 'style' && typeof v === 'object') for (const [p, x] of Object.entries(v)) node.style.setProperty(p, String(x))
    else node.setAttribute(k, v === true ? '' : String(v))
  }
}
const addKids = (node, kids) => {
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue
    node.appendChild(typeof kid === 'object' ? kid : document.createTextNode(String(kid)))
  }
  return node
}

/** `h('div', { class, onClick, style: {} }, ...children)`; strings always become text nodes. */
export function h(tag, props = null, ...kids) {
  const node = document.createElement(tag)
  if (props) applyProps(node, props)
  return addKids(node, kids)
}

/** Same as `h`, in the SVG namespace. */
export function s(tag, props = null, ...kids) {
  const node = document.createElementNS(SVG_NS, tag)
  if (props) applyProps(node, props)
  return addKids(node, kids)
}

/** Icon-only button. The label is exposed to assistive tech and as a tooltip, never as body text. */
export function iconButton(kind, label, onClick, props = null) {
  return h('button', { type: 'button', class: 'flesh-ib', 'aria-label': label, title: label, onClick, ...props }, icon(kind))
}

/** Clipboard write that also works on plain-http LAN origins, where `navigator.clipboard` is missing. */
export async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true }
  } catch {}
  const area = h('textarea', { readonly: true, 'aria-hidden': 'true', style: { position: 'fixed', opacity: '0', top: '0' } })
  area.value = text
  document.body.appendChild(area)
  const prev = document.activeElement
  area.select()
  let ok = false
  try { ok = document.execCommand('copy') } catch {}
  area.remove()
  prev?.focus?.({ preventScroll: true })
  return ok
}
