// Code viewer: line numbers, client highlighting (or server token spans), line selection and Cite.
// Also exports the shared code helpers used by diff.js.
import { h, icon, iconButton, copyText } from '../icons.js'

const words = text => new Set(text.split(' '))
const C_STRINGS = ['"', "'"]
const LANGS = {
  blood: {
    kw: words('namespace use pub priv fn let mut move return if else match for in while loop break continue struct enum linear service shareable layer provide needs fails fail catch try const type test assert defer fork is as true false self and or not import'),
    line: '//', strings: ['"'], raw: /^r#*"/,
  },
  rust: {
    kw: words('as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while'),
    line: '//', block: ['/*', '*/'], strings: ['"'], raw: /^r#*"/, chars: true,
  },
  js: {
    kw: words('abstract as async await break case catch class const continue debugger declare default delete do else enum export extends false finally for from function get if implements import in instanceof interface let new null of private protected public readonly return satisfies set static super switch this throw true try type typeof undefined var void while with yield'),
    line: '//', block: ['/*', '*/'], strings: C_STRINGS, multi: ['`'],
  },
  python: {
    kw: words('and as assert async await break case class continue def del elif else except False finally for from global if import in is lambda match None nonlocal not or pass raise return True try while with yield self'),
    line: '#', strings: C_STRINGS, multi: ['"""', "'''"],
  },
  c: {
    kw: words('auto bool break case char class const constexpr continue default delete do double else enum extern false float for goto if inline int long namespace new nullptr private protected public register return short signed sizeof static struct switch template this throw true try typedef typename union unsigned using virtual void volatile while #include #define #ifdef #ifndef #if #else #elif #endif #pragma #undef'),
    line: '//', block: ['/*', '*/'], strings: C_STRINGS,
  },
  shell: {
    kw: words('if then elif else fi for while until do done case esac function in select return exit break continue local export readonly declare unset shift source trap set eval exec cd echo printf test true false'),
    line: '#', spacedComment: true, strings: C_STRINGS, vars: true,
  },
  sql: {
    kw: words('add all alter and as asc autoincrement begin between by cascade case check collate column commit constraint create cross default delete desc distinct drop else end exists explain foreign from full group having if in index inner insert integer into is join key left like limit not null offset on or order outer pragma primary real references replace right rollback select set table text then transaction trigger union unique update values view when where with'),
    line: '--', block: ['/*', '*/'], strings: C_STRINGS, fold: true,
  },
  json: { kw: words('true false null'), strings: ['"'], keys: true },
  yaml: { kw: words('true false null yes no on off'), line: '#', spacedComment: true, strings: C_STRINGS, keys: true, bareKeys: true },
  diff: {}, markdown: {}, text: {},
}
const EXTENSIONS = {
  blood: 'blood', rs: 'rust', js: 'js', mjs: 'js', cjs: 'js', jsx: 'js', ts: 'js', tsx: 'js', mts: 'js', py: 'python', pyi: 'python',
  json: 'json', jsonl: 'json', webmanifest: 'json', sh: 'shell', bash: 'shell', zsh: 'shell', fish: 'shell', sql: 'sql',
  c: 'c', h: 'c', cc: 'c', cpp: 'c', hpp: 'c', m: 'c', wgsl: 'rust', yml: 'yaml', yaml: 'yaml', toml: 'yaml', lock: 'yaml',
  diff: 'diff', patch: 'diff', md: 'markdown', markdown: 'markdown',
}
const NAMES = { javascript: 'js', typescript: 'js', 'c++': 'c', bash: 'shell', python3: 'python', plain: 'text', toml: 'yaml' }

/** Resolves an explicit language name, then the file extension, else plain text. */
export function langFor(path = '', name = '') {
  const n = String(name).toLowerCase()
  if (n && (LANGS[n] || NAMES[n] || EXTENSIONS[n])) return LANGS[n] ? n : NAMES[n] ?? EXTENSIONS[n]
  return EXTENSIONS[/\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase()] ?? 'text'
}

const IDENT = /[A-Za-z_$#@][\w$]*/y
const NUMBER = /(?:0[xXbBoO][\da-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)\w*/y
const CHAR_LIT = /'(?:\\(?:u\{[^}]*\}|x..|.)|[^'\\])'/y

/**
 * Stateful line lexer. `next(line)` returns non-overlapping `[start, end, tone]` spans and carries
 * block comments and multi-line strings into the following line. It is a display aid, not a parser.
 */
export function createHighlighter(lang) {
  const L = LANGS[lang] ?? LANGS.text
  let open = null // { end, tone } while inside a multi-line construct
  let fence = false
  const markdown = line => {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; return [[0, line.length, 'comment']] }
    if (fence) return [[0, line.length, 'string']]
    if (/^#{1,6}\s/.test(line)) return [[0, line.length, 'keyword']]
    if (/^\s*>/.test(line)) return [[0, line.length, 'comment']]
    const out = []
    for (const m of line.matchAll(/`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)/g)) {
      out.push([m.index, m.index + m[0].length, m[0][0] === '`' ? 'string' : m[0][0] === '[' ? 'function' : 'type'])
    }
    return out
  }
  const quoted = (line, from, quote) => {
    for (let i = from; i < line.length; i++) {
      if (line[i] === '\\') i++
      else if (line.startsWith(quote, i)) return i + quote.length
    }
    return -1
  }
  return {
    next(line) {
      if (lang === 'markdown') return markdown(line)
      if (lang === 'diff') {
        const tone = /^(\+\+\+|---|diff |index )/.test(line) ? 'comment'
          : line[0] === '+' ? 'addition' : line[0] === '-' ? 'deletion' : line.startsWith('@@') ? 'info' : ''
        return tone && line ? [[0, line.length, tone]] : []
      }
      const out = []
      let i = 0
      if (open) {
        const end = open.escapes ? quoted(line, 0, open.end) : line.indexOf(open.end) + 1 && line.indexOf(open.end) + open.end.length
        if (!(end > 0)) return line ? [[0, line.length, open.tone]] : []
        out.push([0, end, open.tone])
        i = end
        open = null
      }
      scan: while (i < line.length) {
        const c = line[i]
        if (c === ' ' || c === '\t') { i++; continue }
        if (L.line && line.startsWith(L.line, i) && (!L.spacedComment || i === 0 || /\s/.test(line[i - 1]))) {
          out.push([i, line.length, 'comment'])
          break
        }
        if (L.block && line.startsWith(L.block[0], i)) {
          const at = line.indexOf(L.block[1], i + 2)
          if (at < 0) { open = { end: L.block[1], tone: 'comment' }; out.push([i, line.length, 'comment']); break }
          out.push([i, at + 2, 'comment'])
          i = at + 2
          continue
        }
        for (const q of L.multi ?? []) {
          if (!line.startsWith(q, i)) continue
          const end = quoted(line, i + q.length, q)
          if (end < 0) { open = { end: q, tone: 'string', escapes: true }; out.push([i, line.length, 'string']); break scan }
          out.push([i, end, 'string'])
          i = end
          continue scan
        }
        const raw = L.raw?.exec(line.slice(i))
        if (raw) {
          const close = `"${'#'.repeat(raw[0].length - 2)}`
          const at = line.indexOf(close, i + raw[0].length)
          if (at < 0) { open = { end: close, tone: 'string' }; out.push([i, line.length, 'string']); break }
          out.push([i, at + close.length, 'string'])
          i = at + close.length
          continue
        }
        if (L.chars && c === "'") { // lifetimes are not strings
          CHAR_LIT.lastIndex = i
          const m = CHAR_LIT.exec(line)
          if (m) { out.push([i, i + m[0].length, 'string']); i += m[0].length } else i++
          continue
        }
        if (L.strings?.includes(c)) {
          const end = quoted(line, i + 1, c)
          const stop = end < 0 ? line.length : end
          out.push([i, stop, L.keys && /^\s*:/.test(line.slice(stop)) ? 'property' : 'string'])
          i = stop
          continue
        }
        if (L.vars && c === '$') {
          const m = /^\$(?:\{[^}]*\}|\w+|[?#@*!$-])/.exec(line.slice(i))
          if (m) { out.push([i, i + m[0].length, 'variable']); i += m[0].length; continue }
        }
        if (c >= '0' && c <= '9') {
          NUMBER.lastIndex = i
          const n = NUMBER.exec(line)[0].length
          if (L.kw) out.push([i, i + n, 'number'])
          i += n
          continue
        }
        IDENT.lastIndex = i
        const m = IDENT.exec(line)
        if (!m) { i++; continue }
        const word = m[0], end = i + word.length
        if (L.kw) {
          const after = line.slice(end)
          if (L.bareKeys && /^[\w.-]*\s*[:=](\s|$)/.test(after) && !line.slice(0, i).replace(/^[\s-]*/, '')) {
            const stop = end + /^[\w.-]*/.exec(after)[0].length
            out.push([i, stop, 'property'])
            i = stop
            continue
          }
          const tone = L.kw.has(L.fold ? word.toLowerCase() : word) ? 'keyword'
            : /^\s*!?\(/.test(after) ? 'function'
              : /^[A-Z]/.test(word) && !L.fold ? (/^[A-Z][A-Z\d_]+$/.test(word) ? 'constant' : 'type') : ''
          if (tone) out.push([i, end, tone])
        }
        i = end
      }
      return out
    },
  }
}

const SERVER_TONES = ['', '', 'keyword', 'string', 'comment', 'number', 'type', 'function', 'property', 'parameter', 'variable', 'constant', 'operator', 'punctuation', 'addition', 'deletion', 'info']
const utf8 = c => (c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4)

/** `syntax.Span` rows from the daemon: UTF-8 byte offsets, tone as an enum index or name. */
export function serverSpans(line, spans) {
  const at = new Map([[0, 0]])
  let bytes = 0, i = 0
  for (const ch of line) { bytes += utf8(ch.codePointAt(0)); i += ch.length; at.set(bytes, i) }
  return spans.flatMap(sp => {
    const [start, end, tone] = Array.isArray(sp) ? sp : [sp.start, sp.end, sp.tone]
    const name = typeof tone === 'number' ? SERVER_TONES[tone] : String(tone).toLowerCase().replace('stringlit', 'string')
    return name && name !== 'plain' && name !== 'space' && at.has(start) && at.has(end) ? [[at.get(start), at.get(end), name]] : []
  })
}

/** Code cell from spans. `mark` is an optional `[start, end]` intra-line change highlight. */
export function codeCell(line, spans, mark) {
  const cell = h('code', { class: 'fc-code' })
  const put = (text, tone, marked) => {
    if (!text) return
    cell.appendChild(tone || marked
      ? h('span', { class: `${tone ? `tk-${tone}` : ''}${marked ? ' is-mark' : ''}`.trim() }, text)
      : document.createTextNode(text))
  }
  const emit = (start, end, tone) => {
    if (!mark || mark[1] <= start || mark[0] >= end) { put(line.slice(start, end), tone, false); return }
    put(line.slice(start, Math.max(start, mark[0])), tone, false)
    put(line.slice(Math.max(start, mark[0]), Math.min(end, mark[1])), tone, true)
    put(line.slice(Math.min(end, mark[1]), end), tone, false)
  }
  let at = 0
  for (const [start, end, tone] of spans) {
    if (start < at) continue
    emit(at, start, '')
    emit(start, end, tone)
    at = end
  }
  emit(at, line.length, '')
  if (!line) cell.appendChild(document.createTextNode('\n'))
  return cell
}

export const splitLines = text => {
  const lines = String(text ?? '').split(/\r\n|\n|\r/)
  if (lines.length > 1 && lines.at(-1) === '') lines.pop()
  return lines
}

/** Lines covered by the browser's own text selection inside `root`, for "select text, then Cite". */
export function selectedRows(root) {
  const sel = globalThis.getSelection?.()
  if (!sel || sel.isCollapsed || !root.contains(sel.anchorNode) || !root.contains(sel.focusNode)) return null
  const rowOf = n => (n.nodeType === 1 ? n : n.parentElement)?.closest('[data-line]')
  const a = rowOf(sel.anchorNode), b = rowOf(sel.focusNode)
  return a && b ? [a, b] : null
}

const PAGE = 2000

export function mount(root, ctx) {
  let d = ctx.descriptor, file = null, abort = null, sel = null, shown = 0, rows = [], lexer = null, hiLines = []

  const title = h('span', { class: 'fe-path' })
  const range = h('span', { class: 'fe-range' })
  const citeBtn = h('button', { type: 'button', class: 'fe-cite', disabled: true, onClick: cite }, icon('cite', 12), 'Cite')
  const copyBtn = iconButton('copy', 'Copy file', async () => {
    if (!file) return
    const ok = await copyText(sel ? hiLines.slice(sel[0] - 1, sel[1]).join('\n') : file.text)
    copyBtn.replaceChildren(icon(ok ? 'check' : 'warning'))
    setTimeout(() => copyBtn.replaceChildren(icon('copy')), 1200)
  })
  const code = h('div', { class: 'fc', tabindex: '0', role: 'group', 'aria-label': 'File contents. Arrow keys select lines, Shift extends, Enter cites.' })
  const more = h('button', { type: 'button', class: 'fe-more', onClick: () => paint(shown + PAGE) })
  const note = h('div', { class: 'flesh-embed-note' })
  root.append(h('div', { class: 'fe-head' }, icon('file'), title, range, h('span', { class: 'fe-gap' }), citeBtn, copyBtn), code, more, note)

  function select(a, b = a) {
    sel = a == null ? null : [Math.max(1, Math.min(a, b)), Math.min(hiLines.length, Math.max(a, b))]
    rows.forEach((row, i) => row.classList.toggle('is-sel', !!sel && i + 1 >= sel[0] && i + 1 <= sel[1]))
    citeBtn.disabled = !sel
    range.textContent = sel ? `:${sel[0]}${sel[1] > sel[0] ? `-${sel[1]}` : ''}` : ''
  }
  function cite() {
    if (!sel) return
    ctx.emit({
      type: 'cite', kind: 'file', path: file.path, line_start: sel[0], line_end: sel[1],
      text: hiLines.slice(sel[0] - 1, sel[1]).join('\n'),
    })
  }
  function paint(limit) {
    const spans = file.spans
    const frag = document.createDocumentFragment()
    for (const end = Math.min(limit, hiLines.length); shown < end; shown++) {
      const line = hiLines[shown]
      const tones = spans ? serverSpans(line, spans[shown] ?? []) : lexer.next(line)
      const row = h('div', { class: 'fc-row', 'data-line': shown + 1 }, h('span', { class: 'fc-no', 'data-no': shown + 1 }), codeCell(line, tones))
      rows.push(row)
      frag.appendChild(row)
    }
    code.appendChild(frag)
    const left = hiLines.length - shown
    more.style.setProperty('display', left > 0 ? 'block' : 'none')
    more.textContent = `Show ${Math.min(PAGE, left)} more of ${left} lines`
  }
  function fail(text) {
    note.textContent = text
    note.style.setProperty('display', text ? 'block' : 'none')
  }
  function render(next) {
    file = next
    title.textContent = file.path || 'File'
    title.title = file.path || ''
    code.replaceChildren()
    rows = []
    shown = 0
    sel = null
    if (file.encoding === 'base64') { hiLines = []; more.style.setProperty('display', 'none'); fail('Binary file. No preview.'); return }
    hiLines = splitLines(file.text)
    lexer = createHighlighter(langFor(file.path, file.language))
    code.style.setProperty('--fc-digits', String(String(hiLines.length).length))
    const { lineStart, lineEnd } = d.props ?? {}
    paint(Math.max(PAGE, (lineEnd || lineStart || 0) + 40))
    fail(file.truncated ? 'File is truncated. Only the first part is shown.' : '')
    select(...(lineStart ? [lineStart, lineEnd || lineStart] : [null]))
    if (lineStart) jump(lineStart)
  }
  function jump(line) {
    if (line > shown) paint(line + 40)
    rows[line - 1]?.scrollIntoView?.({ block: 'center' })
  }
  async function loadFile() {
    abort?.abort()
    const p = d.props ?? {}
    if (p.text != null && p.source !== 'path') { render({ path: p.path ?? '', text: String(p.text), language: p.language, spans: p.spans, truncated: p.truncated }); return }
    if (!p.path) { fail('No file selected.'); return }
    const mine = abort = new AbortController()
    fail('Loading…')
    try {
      const q = new URLSearchParams({ path: p.path })
      if (d.thread_id) q.set('thread', d.thread_id)
      const res = await ctx.apiFetch(`/api/files/read?${q}`, { signal: mine.signal })
      if (!res.ok) throw new Error(res.status === 404 ? 'File not found.' : res.status === 403 ? 'No access to this file.' : `Could not read file (HTTP ${res.status}).`)
      const body = await res.json()
      if (!mine.signal.aborted) render({ language: p.language, ...body, path: body.path ?? p.path })
    } catch (err) {
      if (!mine.signal.aborted) fail(err.message)
    }
  }

  let drag = null
  const lineAt = e => Number(e.target.closest?.('[data-line]')?.dataset.line) || 0
  code.addEventListener('pointerdown', e => {
    if (e.button !== 0 || !e.target.closest?.('.fc-no')) return
    e.preventDefault()
    code.focus({ preventScroll: true })
    const line = lineAt(e)
    drag = e.shiftKey && sel ? sel[0] : line
    select(drag, line)
  })
  code.addEventListener('pointerover', e => { if (drag != null && e.buttons & 1 && lineAt(e)) select(drag, lineAt(e)) })
  code.addEventListener('pointerup', () => {
    if (drag != null) { drag = null; return }
    const picked = selectedRows(code)
    if (picked) select(Number(picked[0].dataset.line), Number(picked[1].dataset.line))
  })
  code.addEventListener('keydown', e => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (step && !e.metaKey && !e.ctrlKey && !e.altKey && hiLines.length) {
      e.preventDefault()
      const from = sel ?? [0, 0]
      if (e.shiftKey && sel) select(from[0], Math.max(from[0], from[1] + step))
      else { const at = Math.min(hiLines.length, Math.max(1, (step > 0 ? from[1] : from[0]) + step)); select(at) }
      if (sel[1] > shown) paint(sel[1] + 40)
      rows[(step > 0 ? sel[1] : sel[0]) - 1]?.scrollIntoView?.({ block: 'nearest' })
    } else if (e.key === 'Enter' && sel && e.target === code) { e.preventDefault(); cite() }
    else if (e.key === 'Escape' && sel) { e.preventDefault(); select(null) }
  })

  loadFile()
  return {
    update(next) {
      const p = d.props ?? {}, q = next.props ?? {}
      const same = p.path === q.path && p.text === q.text && next.rev === d.rev
      d = next
      if (same && q.lineStart) { jump(q.lineStart); select(q.lineStart, q.lineEnd || q.lineStart) } else loadFile()
    },
    destroy() { abort?.abort() },
  }
}
