// Sortable, filterable hairline table. Columns: strings or `{ key, label, align }`. Rows: arrays or objects.
import { h, icon } from '../icons.js'

const PAGE = 300
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const NUMERIC = /^[-+]?[$€£]?\s?[\d,]*\.?\d+(?:e[-+]?\d+)?\s?(?:%|[a-z]{1,3})?$/i

export const cellText = v => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v))
const toNumber = text => (NUMERIC.test(text) ? Number.parseFloat(text.replace(/[$€£,\s]/g, '')) : NaN)

export function normalizeTable(props = {}) {
  const rows = Array.isArray(props.rows) ? props.rows : []
  const cols = props.columns?.length ? props.columns
    : rows[0] && !Array.isArray(rows[0]) && typeof rows[0] === 'object' ? Object.keys(rows[0]) : (rows[0] ?? []).map((_, i) => `Column ${i + 1}`)
  const columns = cols.map((c, i) => (typeof c === 'object' ? { key: c.key ?? i, label: c.label ?? c.key ?? '', align: c.align } : { key: c, label: String(c) }))
  const data = rows.map(r => columns.map((c, i) => cellText(Array.isArray(r) ? r[i] : r?.[c.key])))
  columns.forEach((c, i) => {
    const filled = data.map(r => r[i]).filter(Boolean)
    c.align ??= filled.length && filled.every(t => !Number.isNaN(toNumber(t))) ? 'right' : 'left'
  })
  return { columns, data }
}

/** Blank cells always sort last. The sort is stable, so equal rows keep their given order. */
export function sortRows(data, col, dir) {
  if (col == null || !dir) return data
  return [...data].sort((a, b) => {
    const x = a[col], y = b[col]
    if (!x || !y) return x ? -1 : y ? 1 : 0
    const nx = toNumber(x), ny = toNumber(y)
    return dir * (Number.isNaN(nx) || Number.isNaN(ny) ? collator.compare(x, y) : nx - ny)
  })
}

export function mount(root, ctx) {
  const st = ctx.state
  let columns = [], data = [], limit = PAGE
  const count = h('span', { class: 'fe-range' })
  const filter = h('input', {
    type: 'search', class: 'ft-filter', placeholder: 'Filter rows', 'aria-label': 'Filter rows', spellcheck: 'false',
    onInput: () => { st.query = filter.value; limit = PAGE; paint() },
    onKeydown: e => { if (e.key === 'Escape' && filter.value) { e.preventDefault(); filter.value = st.query = ''; paint() } },
  })
  const title = h('span', { class: 'fe-path' })
  const head = h('tr'), body = h('tbody')
  const more = h('button', { type: 'button', class: 'fe-more', onClick: () => { limit += PAGE; paint() } })
  const note = h('div', { class: 'flesh-embed-note' })
  root.append(
    h('div', { class: 'fe-head' }, icon('table'), title, count, h('span', { class: 'fe-gap' }), h('label', { class: 'ft-search' }, icon('search', 12), filter)),
    h('div', { class: 'ft-scroll', tabindex: '0', role: 'group', 'aria-label': 'Table' }, h('table', { class: 'ft' }, h('thead', null, head), body)), more, note)

  function sortBy(i) {
    // ascending -> descending -> original order
    if (st.col !== i) { st.col = i; st.dir = 1 } else if (st.dir === 1) st.dir = -1
    else { st.col = null; st.dir = 0 }
    paint()
    head.children[i]?.querySelector('button')?.focus()
  }
  function paint() {
    const q = (st.query ?? '').trim().toLowerCase()
    const hits = q ? data.filter(r => r.some(t => t.toLowerCase().includes(q))) : data
    const rows = sortRows(hits, st.col, st.dir)
    head.replaceChildren(...columns.map((c, i) => {
      const on = st.col === i && st.dir
      return h('th', { scope: 'col', class: `is-${c.align}`, 'aria-sort': on ? (st.dir > 0 ? 'ascending' : 'descending') : 'none' },
        h('button', { type: 'button', class: `ft-sort${on ? ' is-on' : ''}${st.dir < 0 ? ' is-desc' : ''}`, onClick: () => sortBy(i) }, h('span', null, c.label), icon('chevron_down', 12)))
    }))
    body.replaceChildren(...rows.slice(0, limit).map(r => h('tr', null, r.map((t, i) => h('td', { class: `is-${columns[i].align}` }, t)))))
    count.textContent = q ? `${hits.length} of ${data.length}` : `${data.length} ${data.length === 1 ? 'row' : 'rows'}`
    const left = rows.length - limit
    more.style.setProperty('display', left > 0 ? 'block' : 'none')
    more.textContent = `Show ${Math.min(PAGE, left)} more of ${left} rows`
    note.textContent = data.length ? 'No rows match.' : 'No rows.'
    note.style.setProperty('display', rows.length ? 'none' : 'block')
  }
  function update(d) {
    const p = d.props ?? {}
    ;({ columns, data } = normalizeTable(p))
    if (st.col >= columns.length) { st.col = null; st.dir = 0 }
    title.textContent = p.title || ''
    filter.value = st.query ?? ''
    paint()
  }
  update(ctx.descriptor)
  return { update, destroy() {} }
}
