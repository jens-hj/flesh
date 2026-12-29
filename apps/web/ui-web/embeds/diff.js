// Diff viewer: unified patch text or structured PatchRows, stacked or split, with hunk and line Cite.
import { h, icon, iconButton } from '../icons.js'
import { createHighlighter, langFor, serverSpans, codeCell } from './file.js'

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@[ \t]?(.*)$/
const LARGE = 1500 // rows; bigger files start folded
const SPLIT_MIN = 720 // window points

/** Git C-quotes paths holding special or non-ASCII bytes: "a/\303\245.txt". */
function unquote(label) {
  if (label[0] !== '"') return label.split('\t')[0]
  const bytes = []
  const esc = { n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 }
  const body = label.slice(1, label.lastIndexOf('"'))
  for (let i = 0; i < body.length; i++) {
    if (body[i] !== '\\') { bytes.push(...new TextEncoder().encode(body[i])); continue }
    const oct = /^[0-3][0-7]{2}/.exec(body.slice(i + 1))
    if (oct) { bytes.push(parseInt(oct[0], 8)); i += 3 } else bytes.push(esc[body[++i]] ?? 63)
  }
  return new TextDecoder().decode(new Uint8Array(bytes))
}
const cleanPath = label => {
  const p = unquote(label)
  return p === '/dev/null' ? '' : p.replace(/^[ab]\//, '')
}
const newFile = () => ({ path: '', oldPath: '', status: 'modified', binary: false, adds: 0, dels: 0, hunks: [] })
const push = (file, hunk, t, text, spans) => {
  const row = { t, text, o: t === '+' ? 0 : hunk.oldAt++, n: t === '-' ? 0 : hunk.newAt++ }
  if (spans) row.spans = spans
  if (t === '+') file.adds++
  if (t === '-') file.dels++
  hunk.rows.push(row)
}
const newHunk = (oldStart, oldCount, newStart, newCount, section) => ({
  oldStart, oldCount, newStart, newCount, section, rows: [], oldAt: oldStart, newAt: newStart,
})
const finish = files => files.filter(f => f.hunks.length || f.binary || f.path || f.oldPath).map(f => {
  if (!f.path) { f.path = f.oldPath; if (f.hunks.length) f.status = 'deleted' }
  else if (!f.oldPath && f.hunks.length && f.status === 'modified') f.status = 'added'
  else if (f.oldPath && f.oldPath !== f.path) f.status = 'renamed'
  return f
})

/** Parses `git diff` / `diff -u` text. Hunk counts decide what is body, so `--- x` inside a hunk is safe. */
export function parsePatch(text) {
  const files = []
  let file = null, hunk = null, oldLeft = 0, newLeft = 0
  const lines = String(text ?? '').split('\n')
  if (lines.at(-1) === '') lines.pop()
  for (let line of lines) {
    if (line.endsWith('\r')) line = line.slice(0, -1)
    if (hunk && (oldLeft > 0 || newLeft > 0)) {
      const t = line === '' ? ' ' : line[0]
      if (t === '\\') { if (hunk.rows.length) hunk.rows.at(-1).noEol = true; continue }
      if (t === ' ' || t === '+' || t === '-') {
        push(file, hunk, t, line.slice(1))
        if (t !== '+') oldLeft--
        if (t !== '-') newLeft--
        continue
      }
      oldLeft = newLeft = 0 // truncated hunk: fall through to header handling
    }
    if (line[0] === '\\') { if (hunk?.rows.length) hunk.rows.at(-1).noEol = true; continue }
    const m = HUNK.exec(line)
    if (m) {
      if (!file) files.push(file = newFile())
      hunk = newHunk(+m[1], +(m[2] ?? 1), +m[3], +(m[4] ?? 1), m[5])
      oldLeft = hunk.oldCount
      newLeft = hunk.newCount
      file.hunks.push(hunk)
    } else if (line.startsWith('diff --git ')) {
      files.push(file = newFile())
      hunk = null
      const names = /^diff --git ("?a\/.*?"?) ("?b\/.*"?)$/.exec(line)
      if (names) { file.oldPath = cleanPath(names[1]); file.path = cleanPath(names[2]) }
    } else if (/^--- /.test(line)) {
      if (!file || file.hunks.length) files.push(file = newFile())
      hunk = null
      file.oldPath = cleanPath(line.slice(4))
    } else if (/^\+\+\+ /.test(line) && file) file.path = cleanPath(line.slice(4))
    else if (!file) continue
    else if (line.startsWith('new file mode')) { file.status = 'added'; file.oldPath = '' }
    else if (line.startsWith('deleted file mode')) file.status = 'deleted'
    else if (line.startsWith('rename from ')) file.oldPath = unquote(line.slice(12))
    else if (line.startsWith('rename to ')) file.path = unquote(line.slice(10))
    else if (/^(Binary files |GIT binary patch)/.test(line)) file.binary = true
  }
  return finish(files)
}

/** Structured `diff.PatchRows` as JSON: one object per row, `kind` named after the Blood variant. */
export function fromPatchRows(rows) {
  const files = []
  let file = null, hunk = null
  for (const r of rows) {
    const kind = String(r.kind ?? r.type ?? r.t ?? '').toLowerCase().replaceAll('_', '')
    const text = r.text ?? ''
    if (kind === 'oldfile') { files.push(file = newFile()); hunk = null; file.oldPath = cleanPath(r.label ?? text) }
    else if (kind === 'newfile') { file ??= files[files.push(newFile()) - 1]; file.path = cleanPath(r.label ?? text) }
    else if (kind === 'hunkheader' || kind === 'hunk') {
      file ??= files[files.push(newFile()) - 1]
      const x = r.header ?? r
      file.hunks.push(hunk = newHunk(x.a_start, x.a_count ?? 1, x.b_start, x.b_count ?? 1, r.section ?? ''))
    } else if (kind === 'nonewline') { if (hunk?.rows.length) hunk.rows.at(-1).noEol = true }
    else if (kind === 'meta') { if (file && /^Binary files /.test(text)) file.binary = true }
    else if (hunk) {
      const t = kind === 'add' ? '+' : kind === 'delete' ? '-' : kind === 'context' ? ' ' : ''
      if (t) push(file, hunk, t, text, r.spans)
    }
  }
  return finish(files)
}

const squash = text => text.replace(/\s+/g, '')

/** Matches lines that differ only in whitespace. Returns `[delIndex, addIndex]` pairs in order. */
function whitespacePairs(dels, adds) {
  const a = dels.map(r => squash(r.text)), b = adds.map(r => squash(r.text))
  if (a.length * b.length > 40000) return a.length === b.length ? a.flatMap((x, i) => (x === b[i] ? [[i, i]] : [])) : []
  const w = b.length + 1
  const lcs = new Uint16Array((a.length + 1) * w)
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
    lcs[i * w + j] = a[i] === b[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1])
  }
  const out = []
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) out.push([i++, j++])
    else if (lcs[(i + 1) * w + j] >= lcs[i * w + j + 1]) i++
    else j++
  }
  return out
}

/** Groups hunk rows into `{ same: [old, new] }` lines and `{ dels, adds }` change blocks. */
export function alignHunk(hunk, ignoreWhitespace = false) {
  const out = []
  const flush = (dels, adds) => { if (dels.length || adds.length) out.push({ dels, adds }) }
  for (let i = 0; i < hunk.rows.length;) {
    const row = hunk.rows[i]
    if (row.t === ' ') { out.push({ same: [row, row] }); i++; continue }
    const dels = [], adds = []
    while (i < hunk.rows.length && hunk.rows[i].t !== ' ') (hunk.rows[i].t === '-' ? dels : adds).push(hunk.rows[i++])
    if (!ignoreWhitespace) { flush(dels, adds); continue }
    let a = 0, b = 0
    for (const [x, y] of whitespacePairs(dels, adds)) {
      flush(dels.slice(a, x), adds.slice(b, y))
      out.push({ same: [dels[x], adds[y]] })
      a = x + 1
      b = y + 1
    }
    flush(dels.slice(a), adds.slice(b))
  }
  return out
}

/** Changed middle of two similar lines, or null when they share too little for a mark to help. */
export function changedRange(a, b) {
  const min = Math.min(a.length, b.length)
  let start = 0, end = 0
  while (start < min && a[start] === b[start]) start++
  while (end < min - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
  if ((start + end) * 10 < Math.max(a.length, b.length) * 3) return null
  return [[start, a.length - end], [start, b.length - end]]
}

export function hunkCite(file, hunk) {
  const side = hunk.newCount > 0 ? 'new' : 'old'
  const start = side === 'new' ? hunk.newStart : hunk.oldStart
  const count = side === 'new' ? hunk.newCount : hunk.oldCount
  return {
    type: 'cite', kind: 'hunk', path: side === 'new' ? file.path : file.oldPath || file.path,
    line_start: start, line_end: start + Math.max(1, count) - 1, side,
    text: hunk.rows.map(r => r.t + r.text).join('\n'),
  }
}

const fingerprint = file => {
  let x = 5381
  for (const hk of file.hunks) for (const r of hk.rows) for (const s of [r.t, r.text]) for (let i = 0; i < s.length; i++) x = (x * 33 ^ s.charCodeAt(i)) >>> 0
  return x
}

export function mount(root, ctx) {
  const st = ctx.state
  st.viewed ??= {}
  st.folded ??= {} // "path" or "path#hunk" -> bool
  let d = ctx.descriptor, files = [], abort = null, sel = null, rowsBySide = new Map()
  let width = ctx.width / ctx.uiScale
  // Two readable columns do not fit a narrow slot; the chosen layout returns when it widens.
  const wantSplit = () => width >= SPLIT_MIN && (st.split ?? d.props?.view === 'split')
  let split = wantSplit()

  const summary = h('span', { class: 'fe-path' })
  const seg = ['view_stacked', 'view_split'].map((kind, i) => iconButton(kind, i ? 'Split view' : 'Stacked view', () => setSplit(!!i)))
  const ws = iconButton('whitespace', 'Hide whitespace changes', () => { st.ws = !st.ws; paint() })
  const citeBtn = h('button', { type: 'button', class: 'fe-cite', disabled: true, onClick: citeLines }, icon('cite', 12), 'Cite')
  const segment = h('div', { class: 'fe-seg', role: 'group', 'aria-label': 'Diff layout' }, seg)
  const body = h('div', { class: 'fd' })
  const note = h('div', { class: 'flesh-embed-note' })
  root.append(h('div', { class: 'fe-head' }, icon('diff'), summary, h('span', { class: 'fe-gap' }), citeBtn, ws, segment), body, note)

  const fail = text => {
    note.textContent = text
    note.style.setProperty('display', text ? 'block' : 'none')
  }
  function setSplit(on) { st.split = on; split = wantSplit(); paint() }

  // --- line selection: one side of one file ---
  const sideKey = (file, side) => `${side}|${file.path}`
  function select(next) {
    if (sel) for (const r of rowsBySide.get(sel.key) ?? []) r.el.classList.remove('is-sel')
    sel = next
    citeBtn.disabled = !sel
    if (!sel) return
    for (const r of rowsBySide.get(sel.key) ?? []) if (r.line >= sel.from && r.line <= sel.to) r.el.classList.add('is-sel')
  }
  function citeLines() {
    if (!sel) return
    const picked = (rowsBySide.get(sel.key) ?? []).filter(r => r.line >= sel.from && r.line <= sel.to)
    ctx.emit({
      type: 'cite', kind: 'hunk', path: sel.side === 'old' ? sel.file.oldPath || sel.file.path : sel.file.path,
      line_start: sel.from, line_end: sel.to, side: sel.side, text: picked.map(r => r.text).join('\n'),
    })
  }
  let drag = null
  const pickAt = e => {
    const no = e.target.closest?.('.fc-no[data-side]')
    return no?.pick
  }
  body.addEventListener('pointerdown', e => {
    const p = e.button === 0 && pickAt(e)
    if (!p) return
    e.preventDefault()
    const key = sideKey(p.file, p.side)
    const anchor = e.shiftKey && sel?.key === key ? sel.anchor : p.line
    drag = { ...p, key, anchor }
    select({ ...drag, from: Math.min(anchor, p.line), to: Math.max(anchor, p.line) })
  })
  body.addEventListener('pointerover', e => {
    const p = drag && e.buttons & 1 && pickAt(e)
    if (p && sideKey(p.file, p.side) === drag.key) select({ ...drag, from: Math.min(drag.anchor, p.line), to: Math.max(drag.anchor, p.line) })
  })
  const endDrag = () => { drag = null }
  body.addEventListener('pointerup', endDrag)
  body.addEventListener('pointercancel', endDrag)
  root.addEventListener('keydown', onKey)
  function onKey(e) { if (e.key === 'Escape' && sel) { e.preventDefault(); select(null) } }

  // --- rendering ---
  function lineCells(file, lexers, row, side, mark) {
    const no = side === 'old' ? row?.o : row?.n
    const gutter = h('span', { class: 'fc-no', 'data-no': no || null, 'data-side': no ? side : null })
    if (!row) return [gutter, h('code', { class: 'fc-code is-void' })]
    if (no) gutter.pick = { file, side, line: no }
    const spans = row.spans ? serverSpans(row.text, row.spans) : lexers[side].next(row.text)
    const cell = codeCell(row.text, spans, mark)
    if (row.noEol) cell.appendChild(h('span', { class: 'fd-noeol' }, ' no newline'))
    return [gutter, cell]
  }
  const register = (file, side, line, el, text) => {
    if (!line) return
    const key = sideKey(file, side)
    if (!rowsBySide.has(key)) rowsBySide.set(key, [])
    rowsBySide.get(key).push({ line, el, text })
  }
  function stackedRow(file, lexers, row, tone, side, mark, other) {
    const [gutter, cell] = lineCells(file, lexers, row, side, mark)
    const extra = h('span', { class: 'fc-no', 'data-no': other || null, 'data-side': other ? 'old' : null })
    if (other) extra.pick = { file, side: 'old', line: other }
    const blank = h('span', { class: 'fc-no' })
    const el = h('div', { class: `fd-row ${tone}` }, tone === 'is-add' ? [blank, gutter] : tone === 'is-del' ? [gutter, blank] : [extra, gutter], cell)
    register(file, side, side === 'old' ? row.o : row.n, el, row.text)
    if (other) register(file, 'old', other, el, row.text)
    return el
  }
  function hunkRows(file, hunk) {
    const lang = langFor(file.path, d.props?.language)
    const lexers = { old: createHighlighter(lang), new: createHighlighter(lang) }
    const out = []
    for (const block of alignHunk(hunk, st.ws)) {
      if (block.same) {
        const [o, n] = block.same
        if (split) {
          const left = lineCells(file, lexers, o, 'old'), right = lineCells(file, lexers, n, 'new')
          const el = h('div', { class: 'fd-row is-split' }, left, right)
          register(file, 'old', o.o, el, o.text)
          register(file, 'new', n.n, el, n.text)
          out.push(el)
        } else {
          if (!o.spans) lexers.old.next(o.text)
          out.push(stackedRow(file, lexers, n, '', 'new', null, o.o))
        }
        continue
      }
      const { dels, adds } = block
      const marks = dels.map((r, i) => (adds[i] ? changedRange(r.text, adds[i].text) : null))
      if (split) {
        for (let i = 0; i < Math.max(dels.length, adds.length); i++) {
          const o = dels[i], n = adds[i]
          const el = h('div', { class: `fd-row is-split${o ? ' has-del' : ''}${n ? ' has-add' : ''}` },
            lineCells(file, lexers, o, 'old', marks[i]?.[0]), lineCells(file, lexers, n, 'new', marks[i]?.[1]))
          register(file, 'old', o?.o, el, o?.text)
          register(file, 'new', n?.n, el, n?.text)
          out.push(el)
        }
      } else {
        dels.forEach((r, i) => out.push(stackedRow(file, lexers, r, 'is-del', 'old', marks[i]?.[0])))
        adds.forEach((r, i) => out.push(stackedRow(file, lexers, r, 'is-add', 'new', marks[i]?.[1])))
      }
    }
    return out
  }
  function chevron(label, key, dflt, redraw) {
    const open = () => !(st.folded[key] ?? dflt)
    const btn = h('button', { type: 'button', class: 'fd-fold', 'aria-label': label, 'aria-expanded': String(open()), onClick: () => { st.folded[key] = open(); redraw() } }, icon('chevron_right', 12))
    return [btn, open()]
  }
  function hunkNode(file, hunk, i) {
    const box = h('div', { class: 'fd-hunk' })
    const draw = () => {
      const [fold, open] = chevron(`Hunk ${i + 1}`, `${file.path}#${hunk.oldStart},${hunk.newStart}`, false, () => { select(null); forget(file); drawFile(file) })
      fill(box, h('div', { class: 'fd-hunk-head' }, fold,
        h('span', { class: 'fd-at' }, `@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@`),
        h('span', { class: 'fd-section' }, hunk.section),
        h('button', { type: 'button', class: 'fe-cite', 'aria-label': `Cite hunk ${i + 1}`, onClick: () => ctx.emit(hunkCite(file, hunk)) }, icon('cite', 12), 'Cite')),
      open ? hunkRows(file, hunk) : [])
    }
    draw()
    return box
  }
  // `replaceChildren` takes nodes, not nested arrays
  const fill = (el, ...kids) => el.replaceChildren(...kids.flat(Infinity).filter(Boolean))
  const forget = file => { for (const side of ['old', 'new']) rowsBySide.delete(sideKey(file, side)) }

  function drawFile(file) {
    const mark = fingerprint(file)
    const viewed = st.viewed[file.path] === mark
    const count = file.hunks.reduce((n, x) => n + x.rows.length, 0)
    const [fold, open] = chevron(file.path, file.path, viewed || count > LARGE, () => { select(null); forget(file); drawFile(file) })
    const box = h('input', {
      type: 'checkbox', checked: viewed, onChange: () => {
        const on = !viewed
        if (on) st.viewed[file.path] = mark
        else delete st.viewed[file.path]
        delete st.folded[file.path]
        ctx.emit({ type: 'viewed', path: file.path, viewed: on })
        select(null)
        forget(file)
        drawFile(file)
      },
    })
    const moved = file.status === 'renamed' ? `${file.oldPath} → ` : ''
    fill(file.el,
      h('div', { class: 'fd-file-head' }, fold,
        h('span', { class: 'fe-path', title: moved + file.path }, moved, file.path || 'Patch'),
        file.status === 'modified' ? null : h('span', { class: 'fd-status' }, file.status),
        h('span', { class: 'fd-adds' }, `+${file.adds}`), h('span', { class: 'fd-dels' }, `−${file.dels}`),
        h('span', { class: 'fe-gap' }), h('label', { class: 'fd-viewed' }, box, 'Viewed')),
      open && (file.binary ? h('div', { class: 'flesh-embed-note is-on' }, 'Binary file changed.')
        : file.hunks.map((hk, i) => hunkNode(file, hk, i))))
  }

  function paint() {
    select(null)
    rowsBySide = new Map()
    segment.classList.toggle('is-off', width < SPLIT_MIN)
    seg.forEach((b, i) => b.setAttribute('aria-pressed', String(!!i === split)))
    ws.setAttribute('aria-pressed', String(!!st.ws))
    const adds = files.reduce((n, f) => n + f.adds, 0), dels = files.reduce((n, f) => n + f.dels, 0)
    summary.textContent = files.length ? `${files.length} ${files.length === 1 ? 'file' : 'files'}  +${adds} −${dels}` : 'Diff'
    for (const file of files) { file.el = h('section', { class: 'fd-file' }); drawFile(file) }
    body.replaceChildren(...files.map(f => f.el))
  }
  function setFiles(next) {
    files = next
    fail(files.length ? '' : 'No changes.')
    paint()
  }
  async function loadDiff() {
    abort?.abort()
    const p = d.props ?? {}
    if (Array.isArray(p.rows)) { setFiles(fromPatchRows(p.rows)); return }
    if (p.patch != null) { setFiles(parsePatch(p.patch)); return }
    const mine = abort = new AbortController()
    fail('Loading…')
    try {
      const q = new URLSearchParams({ scope: p.source === 'inline' ? 'worktree' : p.source || 'worktree' })
      if (d.thread_id) q.set('thread', d.thread_id)
      if (p.turnId) q.set('turn', p.turnId)
      if (p.path) q.set('path', p.path)
      const res = await ctx.apiFetch(`/api/git/diff?${q}`, { signal: mine.signal })
      if (!res.ok) throw new Error(`Could not load the diff (HTTP ${res.status}).`)
      const text = await res.text()
      if (mine.signal.aborted) return
      let data = null
      if (/^\s*[{[]/.test(text)) { try { data = JSON.parse(text) } catch {} }
      setFiles(Array.isArray(data) ? fromPatchRows(data) : Array.isArray(data?.rows) ? fromPatchRows(data.rows) : parsePatch(data ? data.patch ?? '' : text))
    } catch (err) {
      if (!mine.signal.aborted) fail(err.message)
    }
  }

  loadDiff()
  return {
    update(next) { d = next; loadDiff() },
    resize(w) {
      w /= ctx.uiScale
      const crossed = (w < SPLIT_MIN) !== (width < SPLIT_MIN)
      width = w
      if (crossed) { split = wantSplit(); paint() }
    },
    destroy() { abort?.abort() },
  }
}
