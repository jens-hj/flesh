// Live Fleet: HARNESSES -> MODELS -> MACHINES & WORKLOADS, as DOM cards over SVG wires.
//
//   buildFleetGraph(snapshot, { expanded })  pure: FleetSnapshot -> nodes, rows, wires
//   layoutFleet(graph, width)                pure: every rect and wire path, no DOM reads
//   relatedKeys(graph, key)                  pure: what stays lit when `key` is hovered or pinned
//   createFleetView({ container, onEvent })  keyed DOM renderer for slot 0xF0001
//
// A model node is keyed by (harness, model), so each has one harness and each row has one wire.
// Card heights are fixed by the constants below and fleet.css; change them together. Both are in window points.
import { h, s, icon } from './icons.js'
import { FLEET_SLOT, surfaceStyle, applySurfaceStyle } from './embeds.js'

const ACTIVE = new Set(['running', 'waiting', 'agents_working', 'queued'])
const RANK = { running: 0, waiting: 1, agents_working: 2, queued: 3, failed: 4, idle: 5 }
const STATE = { online: 'ONLINE', warming: 'WARMING', stale: 'STALE', offline: 'OFFLINE', no_access: 'NO ACCESS', legacy: 'LEGACY' }
const HEADER_ONLY = new Set(['offline', 'no_access'])
const LANES = ['claude', 'antigravity', 'codex', 'opencode', 'acp']
const LANE_NAMES = { claude: 'Claude Code', antigravity: 'Antigravity', codex: 'Codex', opencode: 'OpenCode' }

export const laneFor = harness => {
  const id = String(harness).toLowerCase()
  if (/^claude/.test(id)) return 'claude'
  if (/^(antigravity|agy)/.test(id)) return 'antigravity'
  if (/^codex/.test(id)) return 'codex'
  if (/^opencode/.test(id)) return 'opencode'
  return 'acp'
}

// --- formatting ---
export const fmtCpu = pm => (pm < 0 ? '—' : pm > 0 && pm < 10 ? `${(pm / 10).toFixed(1)}%` : `${Math.round(pm / 10)}%`)
export const fmtMem = mib => (mib < 0 ? '—' : mib < 1024 ? `${Math.round(mib)} MiB` : `${(mib / 1024).toFixed(1)} GiB`)
export function fmtTime(sec) {
  if (!(sec >= 0)) return ''
  if (sec < 60) return `${Math.floor(sec)}s`
  if (sec < 3600) return `${Math.floor(sec / 60)}m`
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ${String(Math.floor(sec / 60) % 60).padStart(2, '0')}m`
  return `${Math.floor(sec / 86400)}d`
}
const gib = mib => { const v = mib / 1024; return v < 10 ? v.toFixed(1).replace(/\.0$/, '') : String(Math.round(v)) }

/** The six telemetry meters. `pct` is -1 when the machine cannot report the value. */
export function meters(host = {}) {
  const get = k => { const v = Number(host[k] ?? -1); return Number.isFinite(v) ? v : -1 }
  const share = (used, total) => (used >= 0 && total > 0 ? used / total * 100 : -1)
  const tone = (pct, warn, danger) => (pct < 0 ? 'none' : pct >= danger ? 'danger' : pct >= warn ? 'warn' : 'vital')
  const sized = (label, used, total, warn = 75, danger = 90) => {
    const pct = share(get(used), get(total))
    return { label, pct, tone: tone(pct, warn, danger), text: pct < 0 ? '—' : `${gib(get(used))}/${gib(get(total))}G`, title: pct < 0 ? `${label}: not reported` : `${label}: ${Math.round(pct)}%` }
  }
  const rate = (label, key, extra = '') => {
    const pm = get(key), pct = pm < 0 ? -1 : pm / 10
    return { label, pct, tone: tone(pct, 75, 90), text: pct < 0 ? '—' : `${Math.round(pct)}%`, title: pct < 0 ? `${label}: not reported` : `${label}: ${pct.toFixed(1)}%${extra}` }
  }
  const gpuT = get('gpu_temp_c'), cpuT = get('cpu_temp_c'), watts = get('gpu_power_w')
  const heat = gpuT >= 0 ? gpuT : cpuT
  const vram = sized('VRAM', 'vram_used_mib', 'vram_total_mib')
  if (vram.pct < 0 && host.unified_memory) Object.assign(vram, { text: 'Shared', title: 'VRAM: shares system memory' })
  return [
    rate('CPU', 'cpu_pm'), sized('RAM', 'ram_used_mib', 'ram_total_mib'), sized('DISK', 'disk_used_mib', 'disk_total_mib', 85, 95),
    rate('GPU', 'gpu_pm', host.gpu_name ? ` · ${host.gpu_name}` : ''), vram,
    {
      label: 'HEAT', pct: heat < 0 ? -1 : Math.min(100, heat), tone: tone(heat, 80, 90), text: heat < 0 ? '—' : `${heat}°`,
      title: heat < 0 ? 'HEAT: not reported' : [gpuT >= 0 && `GPU ${gpuT} °C`, cpuT >= 0 && `CPU ${cpuT} °C`, watts >= 0 && `${watts} W`].filter(Boolean).join(' · '),
    },
  ]
}

// --- graph ---
const group = () => ({ rows: [], active: 0, total: 0, cpu: -1, ram: -1, status: 'idle' })
function tally(node, row) {
  const n = Math.max(1, Number(row.w.count) || 1)
  node.rows.push(row.key)
  node.total += n
  if (ACTIVE.has(row.status)) node.active += n
  if (row.w.cpu_pm >= 0) node.cpu = Math.max(0, node.cpu) + row.w.cpu_pm
  if (row.w.ram_mib >= 0) node.ram = Math.max(0, node.ram) + row.w.ram_mib
  if (RANK[row.status] < RANK[node.status]) node.status = row.status
}
const effortText = efforts => [...efforts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([e, n]) => (n > 1 ? `${e} ×${n}` : e)).join(' · ')

/**
 * `expanded` lists machine ids whose idle rows are open. Collapsed idle rows still count toward their
 * nodes, and each (model, machine) pair keeps one idle wire to the `+N idle` summary.
 */
export function buildFleetGraph(snapshot, { expanded = [] } = {}) {
  const open = new Set(expanded)
  const harnesses = new Map(), models = new Map(), rows = new Map(), wires = []
  const machines = (snapshot?.machines ?? []).map(m => {
    const id = m.machine_id, key = `x|${id}`
    const card = { key, id, m, rows: [], idle: null, headerOnly: HEADER_ONLY.has(m.state), ...{ active: 0, total: 0 } }
    // Older peers include idle threads that have never selected a provider.
    const list = card.headerOnly ? [] : (m.workloads ?? []).filter(w => w.status !== 'archived' && (w.harness_id || w.status !== 'idle')).map(w => {
      const status = w.status in RANK ? w.status : 'idle'
      const harness = String(w.harness_id || 'unknown'), model = String(w.model_id ?? '')
      const hKey = `h|${harness}`, mKey = `m|${harness}|${model}`
      const row = { key: `w|${id}|${w.id}`, w, status, machine: key, harness: hKey, model: mKey, lane: laneFor(harness) }
      if (!harnesses.has(hKey)) harnesses.set(hKey, { key: hKey, id: harness, lane: row.lane, name: w.harness_label || LANE_NAMES[row.lane] || harness, models: [], ...group() })
      if (!models.has(mKey)) {
        models.set(mKey, { key: mKey, id: model, harness: hKey, lane: row.lane, name: w.model_label || model || 'Default model', efforts: new Map(), ...group() })
        harnesses.get(hKey).models.push(mKey)
      }
      tally(harnesses.get(hKey), row)
      tally(models.get(mKey), row)
      if (w.effort) { const e = models.get(mKey).efforts; e.set(w.effort, (e.get(w.effort) ?? 0) + Math.max(1, Number(w.count) || 1)) }
      const n = Math.max(1, Number(w.count) || 1)
      card.total += n
      if (ACTIVE.has(status)) card.active += n
      return row
    })
    // Activity first, then identity, then age. Never by CPU, or rows would jump on every sample.
    list.sort((a, b) => (a.status === 'idle') - (b.status === 'idle')
      || LANES.indexOf(a.lane) - LANES.indexOf(b.lane) || a.harness.localeCompare(b.harness)
      || a.model.localeCompare(b.model) || (b.w.elapsed_s ?? -1) - (a.w.elapsed_s ?? -1) || a.key.localeCompare(b.key))
    const idle = list.filter(r => r.status === 'idle'), isOpen = open.has(id)
    const shown = isOpen ? list : list.filter(r => r.status !== 'idle')
    card.rows = shown.map(r => r.key)
    for (const r of shown) {
      rows.set(r.key, r)
      wires.push({ key: `${r.model}>${r.key}`, from: r.model, to: r.key, lane: r.lane, status: r.status })
    }
    if (idle.length || m.truncated) {
      card.idle = { key: `i|${id}`, count: idle.length, truncated: m.truncated || 0, open: isOpen, hidden: isOpen ? [] : idle.map(r => ({ key: r.key, model: r.model, harness: r.harness })) }
      const pairs = new Map(card.idle.hidden.map(r => [r.model, r]))
      for (const [model] of pairs) wires.push({ key: `${model}>${card.idle.key}`, from: model, to: card.idle.key, lane: models.get(model).lane, status: 'idle' })
    }
    return card
  })
  const order = [...harnesses.values()].sort((a, b) => LANES.indexOf(a.lane) - LANES.indexOf(b.lane) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  const stack = order.flatMap(hn => hn.models.sort((a, b) => models.get(a).name.localeCompare(models.get(b).name) || a.localeCompare(b)).map(k => models.get(k)))
  for (const m of stack) {
    m.effort = effortText(m.efforts)
    wires.unshift({ key: `${m.harness}>${m.key}`, from: m.harness, to: m.key, lane: m.lane, status: m.status })
  }
  return { harnesses: order, models: stack, machines, rows, wires }
}

/** Every key that belongs to the full Harness <-> Model <-> Workload path through `key`. */
export function relatedKeys(graph, key) {
  const on = new Set()
  const add = (harness, model, target, machine) => {
    for (const k of [harness, model, target, machine, `${harness}>${model}`, `${model}>${target}`]) on.add(k)
  }
  for (const r of graph.rows.values()) if ([r.harness, r.model, r.key, r.machine].includes(key)) add(r.harness, r.model, r.key, r.machine)
  for (const m of graph.machines) for (const r of m.idle?.hidden ?? []) if ([r.harness, r.model, m.idle.key, m.key].includes(key)) add(r.harness, r.model, m.idle.key, m.key)
  if (graph.machines.some(m => m.key === key)) on.add(key)
  return on
}

// --- layout ---
export const SIZE = Object.freeze({
  pad: 22, gap: 14, node: 80, nodeCompact: 62, port: 4.5,
  cardPad: 10, header: 34, progress: 20, meters: 40, row: 54, rowGap: 6, idle: 30, section: 8, cardGap: 20,
})
export function columnsFor(width) {
  if (width < 892) return null
  const [a, g1, b, g2] = width >= 1108 ? [208, 64, 216, 96] : [160, 48, 176, 64]
  const x1 = SIZE.pad, x2 = x1 + a + g1, x3 = x2 + b + g2
  return { compact: width < 1108, harness: { x: x1, w: a }, model: { x: x2, w: b }, machine: { x: x3, w: width - x3 - SIZE.pad } }
}

/** Order-preserving least-squares placement: each item as near its wanted top as the gaps allow. */
export function placeColumn(wanted, height, gap, top) {
  const step = height + gap
  const blocks = []
  wanted.forEach((y, i) => {
    let block = { sum: y - i * step, n: 1 }
    while (blocks.length && blocks.at(-1).sum / blocks.at(-1).n >= block.sum / block.n) {
      const prev = blocks.pop()
      block = { sum: prev.sum + block.sum, n: prev.n + block.n }
    }
    blocks.push(block)
  })
  let i = 0
  return blocks.flatMap(b => Array.from({ length: b.n }, () => Math.round(Math.max(top, b.sum / b.n) + i++ * step)))
}

/** Rects and wire paths for the three-column view, or null when `width` calls for the stacked view. */
export function layoutFleet(graph, width) {
  const cols = columnsFor(width)
  if (!cols) return null
  const S = SIZE, nodeH = cols.compact ? S.nodeCompact : S.node
  const rects = new Map(), inPort = new Map()
  let y = S.pad
  for (const m of graph.machines) {
    let at = S.cardPad + S.header + (m.m.update?.note ? S.progress : 0) + (m.headerOnly ? 0 : S.section + S.meters)
    if (m.rows.length || m.idle) at += S.section
    const local = []
    for (const key of m.rows) { local.push([key, at, S.row]); at += S.row + S.rowGap }
    if (m.idle) { local.push([m.idle.key, at, S.idle]); at += S.idle + S.rowGap }
    if (local.length) at -= S.rowGap
    const height = at + S.cardPad
    rects.set(m.key, { x: cols.machine.x, y, w: cols.machine.w, h: height })
    for (const [key, top, hh] of local) {
      rects.set(key, { x: S.cardPad, y: top, w: cols.machine.w - S.cardPad * 2, h: hh })
      inPort.set(key, { x: cols.machine.x, y: y + top + hh / 2 })
    }
    y += height + S.cardGap
  }
  const mean = list => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : S.pad + nodeH / 2)
  const targets = node => graph.wires.filter(w => w.from === node.key).map(w => (inPort.get(w.to) ?? centre.get(w.to)).y)
  const centre = new Map()
  const column = (nodes, col) => {
    const tops = placeColumn(nodes.map(n => mean(targets(n)) - nodeH / 2), nodeH, S.gap, S.pad)
    nodes.forEach((n, i) => {
      rects.set(n.key, { x: col.x, y: tops[i], w: col.w, h: nodeH })
      centre.set(n.key, { x: col.x, y: tops[i] + nodeH / 2 })
      y = Math.max(y, tops[i] + nodeH + S.cardGap)
    })
  }
  column(graph.models, cols.model)
  column(graph.harnesses, cols.harness)
  const wires = graph.wires.map(w => {
    const from = rects.get(w.from), to = inPort.get(w.to) ?? centre.get(w.to)
    const x0 = from.x + from.w + S.port, y0 = from.y + from.h / 2, x1 = to.x - S.port, y1 = to.y, half = (x1 - x0) / 2
    return { ...w, d: `M ${x0} ${y0} C ${x0 + half} ${y0}, ${x1 - half} ${y1}, ${x1} ${y1}` }
  })
  return { cols, rects, wires, width, height: y - S.cardGap + S.pad }
}

// --- view ---
const setText = (el, text) => { if (el.textContent !== text) el.textContent = text }
const setAttr = (el, k, v) => { if (el.getAttribute(k) !== v) el.setAttribute(k, v) }
const span = cls => h('span', { class: cls })
const port = side => h('i', { class: `ff-port is-${side}` })

function logo(lane) {
  if (lane === 'acp') return h('span', { class: 'ff-logo' }, icon('acp'))
  // OpenCode's mark is a single light ink, so it is masked to follow the text colour.
  return h('span', { class: `ff-logo is-${lane}` }, lane === 'opencode' ? h('i') : h('img', { src: `/logos/${lane}.svg`, alt: '', draggable: 'false' }))
}

/**
 * @param onEvent ({ type: 'jump', machine_id, project_id, agent_id, thread_id })
 *                ({ type: 'pin', key }) with '' when cleared; ({ type: 'expand', machine_id, expanded })
 */
export function createFleetView({ container, onEvent, marks, pinned = '', expanded = [] }) {
  const wireLayer = s('svg', { class: 'ff-wires', 'aria-hidden': 'true' })
  const lanes = { h: h('div', { class: 'ff-col', role: 'group', 'aria-label': 'Harnesses' }), m: h('div', { class: 'ff-col', role: 'group', 'aria-label': 'Models' }), x: h('div', { class: 'ff-col', role: 'group', 'aria-label': 'Machines and workloads' }) }
  const empty = h('div', { class: 'ff-empty' }, 'No machines reporting yet.')
  const stage = h('div', { class: 'ff-stage' }, wireLayer, lanes.h, lanes.m, lanes.x)
  const root = h('div', { class: 'flesh-fleet', role: 'region', 'aria-label': 'Live fleet', style: { display: 'none' } }, stage, empty)
  container.appendChild(root)

  const parts = new Map() // key -> { el, paint(node) }
  const paths = new Map()
  const open = new Set(expanded)
  const cache = {}
  let snapshot = null, graph = buildFleetGraph(null), layout = null, width = 0, scale = 1, hover = '', shown = false

  // --- element builders: structure once, then only changed text and attributes ---
  function nodeCard(kind) {
    const name = span('ff-name'), line2 = span('ff-line'), line3 = span('ff-line is-extra')
    const mark = span('ff-mark')
    const el = h('button', { type: 'button', class: `ff-node is-${kind}`, 'aria-pressed': 'false' },
      h('span', { class: 'ff-top' }, mark, name), line2, line3, kind === 'model' && port('in'), port('out'))
    let lane = ''
    return {
      el,
      paint(n) {
        if (lane !== n.lane) { lane = n.lane; setAttr(el, 'data-lane', lane); mark.replaceChildren(kind === 'model' ? h('i', { class: 'ff-dot' }) : logo(lane)) }
        setText(name, n.name)
        setAttr(name, 'title', n.name)
        const counts = `${n.active} active of ${n.total}`
        setText(line2, kind === 'model' ? counts : `${counts} · ${n.models.length} ${n.models.length === 1 ? 'model' : 'models'}`)
        setText(line3, kind === 'model' ? n.effort : `CPU ${fmtCpu(n.cpu)} · ${fmtMem(n.ram)}`)
        el.classList.toggle('is-quiet', !n.active)
      },
    }
  }
  function machineCard() {
    const mark = span('ff-mark'), name = span('ff-name'), version = span('ff-tag'), locks = span('ff-tag is-lock'), lockText = h('span'), state = span('ff-state')
    locks.append(icon('lock', 12), lockText)
    const head = h('button', { type: 'button', class: 'ff-pin', 'aria-pressed': 'false' }, mark, name)
    const update = h('button', { type: 'button', class: 'ff-update' })
    const note = h('div', { class: 'ff-line ff-progress' })
    let request
    update.addEventListener('click', e => {
      e.stopPropagation()
      if (request) onEvent?.(request)
    })
    const header = h('div', { class: 'ff-head' }, head, version, update, h('span', { class: 'fe-gap' }), locks, state)
    const cells = Array.from({ length: 6 }, () => {
      const label = span('ff-m-label'), value = span('ff-m-value'), bar = h('i')
      return { el: h('div', { class: 'ff-meter' }, label, value, h('span', { class: 'ff-m-track' }, bar)), label, value, bar }
    })
    const strip = h('div', { class: 'ff-meters' }, cells.map(c => c.el))
    const hint = h('div', { class: 'ff-hint' }, 'Link this machine in Environments to see its work.')
    const list = h('div', { class: 'ff-rows' })
    const el = h('section', { class: 'ff-machine' }, header, note, strip, hint, list)
    let form = ''
    return {
      el, head, list,
      paint({ m, headerOnly, active, total }) {
        const next = ['desktop', 'laptop', 'server'].includes(m.form) ? m.form : 'desktop'
        if (form !== next) { form = next; mark.replaceChildren(icon(`machine_${form}`, 16)) }
        const label = m.hostname || m.machine_id
        setText(name, label)
        setAttr(name, 'title', [label, m.projects_ready && 'Ready for any project', m.os_arch, m.is_local ? 'this machine' : m.latency_ms > 0 && `${m.latency_ms} ms`].filter(Boolean).join(' · '))
        const u = m.update ?? {}
        const cancel = ['queued', 'waiting'].includes(u.phase)
        const caption = cancel ? 'Cancel' : u.phase === 'failed' ? 'Try again' : ''
        const title = cancel ? `Cancel update on ${label}` : `Update ${label} to v${u.target}`
        setText(version, m.version ? `v${String(m.version).replace(/^v/, '')}${m.install === 'source' ? ' · own build' : ''}` : '')
        setText(note, u.note ?? '')
        update.hidden = !cancel && !u.available
        request = update.hidden ? null : { type: cancel ? 'cancel' : 'one', machine_id: m.machine_id }
        if (request) {
          setAttr(update, 'aria-label', title)
          setAttr(update, 'title', title)
          if (update.dataset.caption !== caption) {
            update.dataset.caption = caption
            update.replaceChildren(caption || icon('update', 16))
          }
        }
        const held = m.locks ?? []
        setText(lockText, held.length > 1 ? `${held.length} locks` : held[0]?.resource ?? '')
        locks.classList.toggle('is-on', held.length > 0)
        setAttr(state, 'data-state', m.state)
        setText(state, m.projects_ready ? 'READY' : `${STATE[m.state] ?? 'ONLINE'}${m.state === 'stale' && m.age_ms ? ` ${fmtTime(m.age_ms / 1000)}` : ''}`)
        setAttr(head, 'aria-label', `${label}, ${m.projects_ready ? 'Ready for any project' : STATE[m.state] ?? 'ONLINE'}, ${active} active of ${total}`)
        setAttr(el, 'data-state', m.state)
        el.classList.toggle('is-header-only', headerOnly)
        hint.classList.toggle('is-on', m.state === 'no_access')
        if (headerOnly) return
        meters(m.host).forEach((x, i) => {
          const c = cells[i]
          setText(c.label, x.label)
          setText(c.value, x.text)
          setAttr(c.el, 'title', x.title)
          setAttr(c.el, 'data-tone', x.tone)
          c.bar.style.setProperty('width', `${x.pct < 0 ? 0 : Math.max(2, Math.min(100, x.pct)).toFixed(1)}%`)
        })
      },
    }
  }
  function workloadRow() {
    const mark = marks?.mark(), count = span('ff-count'), title = span('ff-title'), model = span('ff-model'), use = span('ff-use'), project = span('ff-project')
    const branch = span('ff-branch'), branchText = h('span'), phase = span('ff-phase'), lane = span('ff-lane'), laneText = h('span')
    branch.append(icon('branch', 12), branchText)
    lane.append(h('i', { class: 'ff-dot' }), laneText)
    const el = h('button', { type: 'button', class: 'ff-row' }, port('in'),
      h('span', { class: 'ff-r1' }, mark?.el, title, count, model), h('span', { class: 'ff-r2' }, use, project, branch, phase), lane)
    return {
      el,
      paint(r) {
        const { w } = r
        setAttr(el, 'data-lane', r.lane)
        setAttr(el, 'data-status', r.status)
        mark?.set(r.status)
        setText(count, w.count > 1 ? `×${w.count}` : '')
        setText(title, w.title || w.agent_id || 'Untitled')
        setAttr(title, 'title', w.title || '')
        const name = graph.models.find(m => m.key === r.model).name
        const tail = [name, w.effort].filter(Boolean).join(' · ')
        setText(model, tail)
        setText(laneText, `${graph.harnesses.find(x => x.key === r.harness).name} › ${tail}`)
        setText(use, w.cpu_pm < 0 && w.ram_mib < 0 ? '' : `CPU ${fmtCpu(w.cpu_pm)} · ${fmtMem(w.ram_mib)}`)
        setText(project, w.project_name || w.project_id || '')
        setText(branchText, w.branch || (w.worktree ? 'worktree' : ''))
        branch.classList.toggle('is-on', !!(w.branch || w.worktree))
        setAttr(branch, 'title', w.worktree ? 'Separate worktree' : 'Shared checkout')
        setText(phase, [w.phase || (r.status === 'queued' && 'Queued') || (r.status === 'agents_working' && 'Agents working'), fmtTime(w.elapsed_s), w.approximate && 'approx.'].filter(Boolean).join(' · '))
      },
    }
  }
  function idleRow() {
    const text = h('span')
    const el = h('button', { type: 'button', class: 'ff-idle' }, port('in'), icon('chevron_right', 12), text)
    return {
      el,
      paint(x) {
        setAttr(el, 'aria-expanded', String(x.open))
        setText(text, [x.count && (x.open ? `Hide ${x.count} idle` : `+${x.count} idle`), x.truncated && `${x.truncated} more not sent`].filter(Boolean).join(' · '))
        el.classList.toggle('has-wire', x.hidden.length > 0)
      },
    }
  }

  // --- reconcile ---
  const used = new Set()
  function part(key, make, node) {
    let p = parts.get(key)
    if (!p) { p = make(); p.el.dataset.key = key; parts.set(key, p) }
    p.paint(node)
    used.add(key)
    return p
  }
  /** Puts `els` in order while leaving correctly placed nodes alone, so focus survives updates. */
  function arrange(parent, els) {
    els.forEach((el, i) => { if (parent.children[i] !== el) parent.insertBefore(el, parent.children[i] ?? null) })
    while (parent.children.length > els.length) parent.children[els.length].remove()
  }
  function render() {
    graph = buildFleetGraph(snapshot, { expanded: [...open] })
    used.clear()
    arrange(lanes.h, graph.harnesses.map(n => part(n.key, () => nodeCard('harness'), n).el))
    arrange(lanes.m, graph.models.map(n => part(n.key, () => nodeCard('model'), n).el))
    arrange(lanes.x, graph.machines.map(m => {
      const card = part(m.key, machineCard, m)
      arrange(card.list, [...m.rows.map(k => part(k, workloadRow, graph.rows.get(k)).el), ...(m.idle ? [part(m.idle.key, idleRow, m.idle).el] : [])])
      return card.el
    }))
    for (const key of parts.keys()) if (!used.has(key)) parts.delete(key)
    empty.classList.toggle('is-on', !graph.machines.length)
    if (hover && !parts.has(hover)) hover = ''
    place()
    light()
  }
  function place() {
    if (!width) return
    // Laid out in window points and put on whole pixels; the drawing of the wires grows through its viewBox
    const dpr = globalThis.devicePixelRatio || 1, px = v => `${Math.round(v * scale * dpr) / dpr}px`
    layout = layoutFleet(graph, width / scale)
    root.classList.toggle('is-stacked', !layout)
    root.classList.toggle('is-compact', !!layout?.cols.compact)
    for (const [key, p] of parts) {
      const r = layout?.rects.get(key)
      const box = r ? { left: px(r.x), top: px(r.y), width: px(r.w), height: px(r.h) } : { left: '', top: '', width: '', height: '' }
      for (const k in box) if (p[k] !== box[k]) { p[k] = box[k]; if (box[k]) p.el.style.setProperty(k, box[k]); else p.el.style.removeProperty(k) }
    }
    stage.style.setProperty('height', layout ? px(layout.height) : 'auto')
    const [w, hh] = layout ? [layout.width, layout.height] : [0, 0]
    setAttr(wireLayer, 'viewBox', `0 0 ${w} ${hh}`)
    setAttr(wireLayer, 'width', String(w * scale))
    setAttr(wireLayer, 'height', String(hh * scale))
    const live = new Set()
    for (const w of layout?.wires ?? []) {
      live.add(w.key)
      let el = paths.get(w.key)
      if (!el) { el = s('path', { class: 'ff-wire' }); paths.set(w.key, el); wireLayer.appendChild(el) }
      setAttr(el, 'd', w.d)
      setAttr(el, 'data-lane', w.lane)
      setAttr(el, 'data-status', w.status)
    }
    for (const [key, el] of paths) if (!live.has(key)) { el.remove(); paths.delete(key) }
  }
  function light() {
    const key = hover || (parts.has(pinned) ? pinned : '')
    const on = key ? relatedKeys(graph, key) : null
    stage.classList.toggle('has-focus', !!on)
    for (const [k, p] of parts) p.el.classList.toggle('is-on', !!on?.has(k))
    for (const [k, el] of paths) el.classList.toggle('is-on', !!on?.has(k))
    for (const [k, p] of parts) if (/^[hmx]/.test(k)) setAttr(p.head ?? p.el, 'aria-pressed', String(k === pinned))
  }

  // --- interaction ---
  const keyOf = node => {
    const el = node?.closest?.('.ff-node, .ff-row, .ff-idle, .ff-head')
    return el ? (el.dataset.key ?? el.parentNode.dataset.key) : ''
  }
  function setHover(key) { if (key !== hover) { hover = key; light() } }
  function pin(key) {
    pinned = key
    light()
    onEvent?.({ type: 'pin', key })
  }
  root.addEventListener('pointerover', e => { if (e.pointerType !== 'touch') setHover(keyOf(e.target)) })
  root.addEventListener('pointerleave', () => setHover(''))
  root.addEventListener('focusin', e => { if (e.target.matches?.(':focus-visible')) setHover(keyOf(e.target)) })
  root.addEventListener('focusout', () => setHover(''))
  root.addEventListener('click', e => {
    const key = keyOf(e.target)
    const row = graph.rows.get(key)
    if (row) {
      const { project_id = '', agent_id = '', thread_id = '' } = row.w
      onEvent?.({ type: 'jump', machine_id: graph.machines.find(m => m.key === row.machine).id, project_id, agent_id, thread_id })
    } else if (key.startsWith('i|')) {
      const id = key.slice(2), on = !open.has(id)
      if (on) open.add(id)
      else open.delete(id)
      render()
      onEvent?.({ type: 'expand', machine_id: id, expanded: on })
    } else if (key) pin(key === pinned ? '' : key)
    else if (pinned) pin('')
  })
  root.addEventListener('keydown', e => {
    if (e.key === 'Escape' && pinned) { e.preventDefault(); pin('') }
    // Enter, Space and arrows belong to these buttons and this scroller; other keys may be app shortcuts.
    if (e.defaultPrevented || !(e.metaKey || e.ctrlKey || e.altKey || e.key === 'Escape')) e.stopPropagation()
  })
  root.addEventListener('pointerdown', e => { if (e.button !== 2) e.stopPropagation() })
  root.addEventListener('wheel', e => { if (!e.ctrlKey && !e.metaKey) e.stopPropagation() }, { passive: true })

  let inert = false
  return {
    el: root,
    /** Applies a `FleetSnapshot`. Cheap to call on every poll: only changed text and geometry is written. */
    update(next) { snapshot = next; if (shown) render() },
    setExpanded(ids) { open.clear(); for (const id of ids) open.add(id); if (shown) render() },
    /** Same contract as the embed host: call in the paint task. Never reads layout. */
    sync(frame, uiScale = 1) {
      const surface = (frame.surfaces ?? []).find(x => x.slotId === FLEET_SLOT && x.visible)
      if (!surface) {
        if (shown) { shown = false; hover = ''; root.style.setProperty('display', 'none') }
        return
      }
      applySurfaceStyle(root, cache, surfaceStyle(surface, uiScale, globalThis.devicePixelRatio || 1))
      const nextInert = !!frame.modal && !surface.overlay
      if (nextInert !== inert) {
        inert = nextInert
        root.toggleAttribute('inert', inert)
        root.style.setProperty('pointer-events', inert ? 'none' : 'auto')
      }
      const opened = !shown
      if (opened) { shown = true; root.style.setProperty('display', 'block') }
      if (opened || width !== cache.w || scale !== uiScale) { width = cache.w; scale = uiScale; render() }
    },
    get graph() { return graph },
    get layout() { return layout },
    get pinned() { return pinned },
    destroy() { root.remove(); parts.clear(); paths.clear() },
  }
}
