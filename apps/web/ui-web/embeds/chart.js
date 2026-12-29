// Interactive SVG charts: line, area, bar, pie. No library, no network.
// Series colours are fixed slots (`--fch-1..6` in embeds.css, validated for colour-blind separation and
// contrast on every theme). They follow the series, never its rank; anything past six uses one neutral.
import { h, s, iconButton } from '../icons.js'
import { mount as mountTable } from './table.js'

const SLOTS = 6
const PAD = { top: 14, right: 14, bottom: 26, left: 44 }
const full = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })
const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 })
const textWidth = t => t.length * 6.4 // 11px body face; only used to thin labels, so an estimate is enough
const colour = i => `var(--fch-${i < SLOTS ? i + 1 : 'other'})`
const finite = v => (v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))

export function normalizeChart(props = {}) {
  const raw = Array.isArray(props.series) ? props.series : []
  const flat = raw.length && typeof raw[0] !== 'object'
  const series = (flat ? [{ name: props.title ?? 'Value', values: raw }] : raw)
    .map((x, i) => ({ name: String(x.name ?? `Series ${i + 1}`), values: (x.values ?? x.data ?? []).map(finite), slot: i }))
  const n = Math.max(0, ...series.map(x => x.values.length))
  const given = props.x ?? props.labels ?? []
  const labels = Array.from({ length: n }, (_, i) => String(given[i] ?? i + 1))
  const type = ['line', 'bar', 'area', 'pie'].includes(props.type) ? props.type : 'line'
  return { type, series, labels, unit: props.unit ? String(props.unit) : '', title: props.title ? String(props.title) : '' }
}

/** Round axis ticks covering `[lo, hi]`. */
export function niceTicks(lo, hi, want = 4) {
  if (!(hi > lo)) { hi = lo + Math.max(1, Math.abs(lo) * 0.1) }
  const raw = (hi - lo) / want
  const mag = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(v => v >= raw * 0.999)
  const first = Math.floor(lo / step + 1e-9), last = Math.ceil(hi / step - 1e-9)
  return Array.from({ length: last - first + 1 }, (_, i) => Number(((first + i) * step).toPrecision(12)))
}

/** Pie parts, largest first. Beyond the colour slots the smallest merge into `Other`. */
export function pieParts(chart) {
  const values = chart.series.length > 1
    ? chart.series.map(x => ({ name: x.name, value: x.values.reduce((a, v) => a + (v ?? 0), 0), slot: x.slot }))
    : (chart.series[0]?.values ?? []).map((v, i) => ({ name: chart.labels[i], value: v ?? 0, slot: i }))
  const parts = values.filter(p => p.value > 0).sort((a, b) => b.value - a.value)
  if (parts.length <= SLOTS) return parts
  const rest = parts.splice(SLOTS - 1)
  // Kept parts may own a slot past the palette once the tail is gone; give them the free ones.
  const free = Array.from({ length: SLOTS }, (_, i) => i).filter(i => !parts.some(p => p.slot === i))
  for (const p of parts) if (p.slot >= SLOTS) p.slot = free.shift()
  return [...parts, { name: `Other (${rest.length})`, value: rest.reduce((a, p) => a + p.value, 0), slot: SLOTS }]
}

const roundedBar = (x, y0, y1, w) => {
  const up = y1 <= y0, r = Math.min(4, w / 2, Math.abs(y1 - y0)), d = up ? r : -r
  return `M${x} ${y0}V${y1 + d}Q${x} ${y1} ${x + r} ${y1}H${x + w - r}Q${x + w} ${y1} ${x + w} ${y1 + d}V${y0}Z`
}
/** Path segments that break at missing values instead of drawing through them. */
const runs = points => points.reduce((out, p) => {
  if (!p) out.push([])
  else out.at(-1).push(p)
  return out
}, [[]]).filter(r => r.length)

export function mount(root, ctx) {
  const st = ctx.state
  // The drawing is in window points and grows through its viewBox
  let chart = null, width = (ctx.width || 480) / ctx.uiScale, height = 240, active = -1, hit = null, table = null, drawn = 0

  const title = h('span', { class: 'fe-path' })
  const toggle = iconButton('table', 'Show as table', () => { st.table = !st.table; paint() })
  const plot = h('div', { class: 'fch-plot' })
  const legend = h('div', { class: 'fch-legend' })
  const tip = h('div', { class: 'fch-tip', 'aria-hidden': 'true' })
  const live = h('div', { class: 'flesh-sr', 'aria-live': 'polite' })
  const tableBox = h('div', { class: 'fch-table' })
  root.append(h('div', { class: 'fe-head' }, title, h('span', { class: 'fe-gap' }), toggle), h('div', { class: 'fch' }, plot, tip), legend, tableBox, live)

  const value = v => (v == null ? '—' : `${full.format(v)}${chart.unit ? (/^[%°]/.test(chart.unit) ? chart.unit : ` ${chart.unit}`) : ''}`)

  function showTip(x, y, heading, items) {
    tip.replaceChildren(h('div', { class: 'fch-tip-head' }, heading), ...items.map(it => h('div', { class: 'fch-tip-row' },
      h('i', { style: { background: colour(it.slot) } }), h('b', null, it.text), h('span', null, it.name))))
    tip.classList.add('is-on')
    // Placed from known sizes, not measured: flips to the left half once the pointer passes the middle.
    const left = x > width / 2
    tip.style.setProperty('transform', `translate(${Math.round((left ? x - 12 : x + 12) * ctx.uiScale)}px, ${Math.round(y * ctx.uiScale)}px)${left ? ' translateX(-100%)' : ''}`)
    live.textContent = `${heading}: ${items.map(it => `${it.name} ${it.text}`).join(', ')}`
  }
  function clearTip() {
    active = -1
    tip.classList.remove('is-on')
    live.textContent = ''
    hit?.clear()
  }

  function paintXY() {
    const { type, series, labels } = chart
    const iw = Math.max(40, width - PAD.left - PAD.right), ih = height - PAD.top - PAD.bottom
    const all = series.flatMap(x => x.values).filter(v => v != null)
    let lo = Math.min(...all), hi = Math.max(...all)
    if (type !== 'line' || (lo >= 0 && lo < hi * 0.5)) lo = Math.min(0, lo)
    if (type !== 'line') hi = Math.max(0, hi)
    const ticks = niceTicks(lo, hi)
    lo = ticks[0]
    hi = ticks.at(-1)
    const y = v => PAD.top + ih - (v - lo) / (hi - lo) * ih
    const band = iw / labels.length
    const x = i => PAD.left + (type === 'bar' || labels.length === 1 ? band * (i + 0.5) : iw * i / (labels.length - 1))
    const zero = y(Math.max(lo, Math.min(hi, 0)))
    const svg = s('svg', { class: 'fch-svg', width: width * ctx.uiScale, height: height * ctx.uiScale, viewBox: `0 0 ${width} ${height}`, tabindex: '0', role: 'img', 'aria-label': `${chart.title || `${type} chart`}. ${series.length} series, ${labels.length} points. Arrow keys read values.` })
    for (const t of ticks) {
      svg.append(s('line', { class: t === 0 ? 'fch-axis' : 'fch-grid', x1: PAD.left, x2: width - PAD.right, y1: Math.round(y(t)) + 0.5, y2: Math.round(y(t)) + 0.5 }),
        s('text', { class: 'fch-label', x: PAD.left - 8, y: y(t) + 4, 'text-anchor': 'end' }, Math.abs(t) >= 10000 ? compact.format(t) : full.format(t)))
    }
    const step = Math.max(1, Math.ceil(Math.max(...labels.map(textWidth)) + 14) / (type === 'bar' ? band : iw / Math.max(1, labels.length - 1)))
    for (let i = 0; i < labels.length; i += Math.ceil(step)) {
      const edge = type !== 'bar' && labels.length > 1 ? (i === 0 ? 'start' : i === labels.length - 1 ? 'end' : 'middle') : 'middle'
      svg.append(s('text', { class: 'fch-label', x: x(i), y: height - 8, 'text-anchor': edge }, labels[i]))
    }
    const cross = s('line', { class: 'fch-cross', y1: PAD.top, y2: PAD.top + ih, x1: 0, x2: 0 })
    const dots = [], bars = []
    if (type === 'bar') {
      const gap = 2, bw = Math.max(1, Math.min(24, (band * 0.72 - gap * (series.length - 1)) / series.length))
      const group = bw * series.length + gap * (series.length - 1)
      series.forEach((ser, k) => ser.values.forEach((v, i) => {
        if (v == null) return
        const bar = s('path', { class: 'fch-bar', d: roundedBar(x(i) - group / 2 + k * (bw + gap), zero, y(v), bw), style: { fill: colour(ser.slot) } })
        ;(bars[i] ??= []).push(bar)
        svg.append(bar)
      }))
    } else {
      svg.append(cross)
      for (const ser of series) {
        const segments = runs(ser.values.map((v, i) => (v == null ? null : [x(i), y(v)])))
        for (const seg of segments) {
          const d = `M${seg.map(p => p.map(n => n.toFixed(2)).join(' ')).join('L')}`
          if (type === 'area') svg.append(s('path', { class: 'fch-area', d: `${d}L${seg.at(-1)[0].toFixed(2)} ${zero}L${seg[0][0].toFixed(2)} ${zero}Z`, style: { fill: colour(ser.slot) } }))
          if (seg.length > 1) svg.append(s('path', { class: 'fch-line', d, style: { stroke: colour(ser.slot) } }))
          else svg.append(s('circle', { class: 'fch-dot is-on', cx: seg[0][0], cy: seg[0][1], r: 4, style: { fill: colour(ser.slot) } }))
        }
      }
      for (const ser of series) {
        const dot = s('circle', { class: 'fch-dot', r: 4, cx: 0, cy: 0, style: { fill: colour(ser.slot) } })
        dots.push(dot)
        svg.append(dot)
      }
    }
    hit = {
      count: labels.length,
      at: px => Math.max(0, Math.min(labels.length - 1, type === 'bar' ? Math.floor((px - PAD.left) / band) : Math.round((px - PAD.left) / iw * (labels.length - 1)))),
      show(i) {
        cross.setAttribute('x1', x(i))
        cross.setAttribute('x2', x(i))
        cross.classList.add('is-on')
        bars.forEach((group, j) => group?.forEach(b => b.classList.toggle('is-dim', j !== i)))
        dots.forEach((dot, k) => {
          const v = series[k].values[i]
          dot.classList.toggle('is-on', v != null)
          if (v != null) { dot.setAttribute('cx', x(i)); dot.setAttribute('cy', y(v)) }
        })
        showTip(x(i), PAD.top, labels[i], series.map(ser => ({ slot: ser.slot, name: ser.name, text: value(ser.values[i]) })))
      },
      clear() {
        cross.classList.remove('is-on')
        for (const dot of dots) dot.classList.remove('is-on')
        for (const group of bars) group?.forEach(b => b.classList.remove('is-dim'))
      },
    }
    return svg
  }

  function paintPie(parts) {
    const total = parts.reduce((a, p) => a + p.value, 0)
    const r = Math.max(20, Math.min(width / 2 - 16, height / 2 - 14)), cx = width / 2, cy = height / 2 - 3
    const svg = s('svg', { class: 'fch-svg', width: width * ctx.uiScale, height: height * ctx.uiScale, viewBox: `0 0 ${width} ${height}`, tabindex: '0', role: 'img', 'aria-label': `${chart.title || 'Pie chart'}. ${parts.length} parts. Arrow keys read values.` })
    svg.append(s('circle', { class: 'fch-plate', cx, cy: cy + 4, r: r + 1 }))
    let angle = -Math.PI / 2
    const mid = []
    const slices = parts.map((p, i) => {
      const sweep = p.value / total * Math.PI * 2, from = angle, to = angle += sweep
      mid[i] = (from + to) / 2
      const at = a => `${(cx + r * Math.cos(a)).toFixed(2)} ${(cy + r * Math.sin(a)).toFixed(2)}`
      const props = { class: 'fch-slice', 'data-i': i, style: { fill: colour(p.slot) } }
      const node = parts.length === 1 ? s('circle', { ...props, cx, cy, r })
        : s('path', { ...props, d: `M${cx} ${cy}L${at(from)}A${r} ${r} 0 ${sweep > Math.PI ? 1 : 0} 1 ${at(to)}Z` })
      svg.append(node)
      return node
    })
    hit = {
      count: parts.length,
      at: (px, py) => {
        if (Math.hypot(px - cx, py - cy) > r) return -1
        let a = Math.atan2(py - cy, px - cx) + Math.PI / 2
        if (a < 0) a += Math.PI * 2
        let sum = 0
        return parts.findIndex(p => (sum += p.value / total * Math.PI * 2) >= a)
      },
      show(i) {
        slices.forEach((el, j) => el.classList.toggle('is-dim', j !== i))
        const p = parts[i]
        showTip(cx + r * 0.6 * Math.cos(mid[i]), Math.max(4, cy + r * 0.6 * Math.sin(mid[i]) - 20), p.name, [{ slot: p.slot, name: `${full.format(p.value / total * 100)}%`, text: value(p.value) }])
      },
      clear() { for (const el of slices) el.classList.remove('is-dim') },
    }
    return svg
  }

  const key = (slot, name, extra) => h('span', { class: 'fch-key' }, h('i', { class: chart.type === 'line' ? 'is-line' : '', style: { background: colour(slot) } }), name, extra ? h('b', null, extra) : null)

  function paint() {
    drawn = ctx.uiScale
    clearTip()
    title.textContent = chart.title
    toggle.setAttribute('aria-pressed', String(!!st.table))
    const parts = chart.type === 'pie' ? pieParts(chart) : null
    const empty = parts ? !parts.length : !chart.series.some(x => x.values.some(v => v != null))
    hit = null
    if (empty) plot.replaceChildren(h('div', { class: 'flesh-embed-note is-on' }, 'No data.'))
    else plot.replaceChildren(parts ? paintPie(parts) : paintXY())
    const total = parts?.reduce((a, p) => a + p.value, 0)
    // A pie always lists its parts with their share, so no value depends on hovering or on colour.
    legend.replaceChildren(...(empty ? [] : parts ? parts.map(p => key(p.slot, p.name, `${full.format(p.value / total * 100)}%`))
      : chart.series.length > 1 ? chart.series.map(x => key(x.slot, x.name)) : []))
    tableBox.style.setProperty('display', st.table ? 'block' : 'none')
    if (st.table) {
      const props = { columns: [{ key: 0, label: '' }, ...chart.series.map((x, i) => ({ key: i + 1, label: x.name, align: 'right' }))], rows: chart.labels.map((l, i) => [l, ...chart.series.map(x => x.values[i])]) }
      if (table) table.update({ props })
      else table = mountTable(tableBox, { state: {}, descriptor: { props } })
    }
  }
  const go = i => {
    if (i === active) return
    if (i < 0 || !hit) { clearTip(); return }
    active = i
    hit.show(i)
  }
  plot.addEventListener('pointermove', e => {
    if (!hit) return
    const box = plot.getBoundingClientRect()
    go(hit.at((e.clientX - box.left) / ctx.uiScale, (e.clientY - box.top) / ctx.uiScale))
  })
  plot.addEventListener('pointerleave', clearTip)
  plot.addEventListener('focusout', clearTip)
  plot.addEventListener('keydown', e => {
    if (!hit) return
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (step) { e.preventDefault(); go(((active < 0 && step < 0 ? 0 : active) + step + hit.count) % hit.count) }
    else if (e.key === 'Escape' && active >= 0) { e.preventDefault(); clearTip() }
  })

  function update(d) {
    chart = normalizeChart(d.props)
    height = Math.max(160, Math.min(560, Number(d.props?.height) || 240))
    paint()
  }
  update(ctx.descriptor)
  return {
    update,
    resize(w) {
      const next = w / ctx.uiScale
      if (Math.abs(next - width) < 1 && drawn === ctx.uiScale) return
      width = next
      paint()
    },
    destroy() { table?.destroy() },
  }
}
