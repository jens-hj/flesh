// FLESH Live-Markdown Multiline Composer Overlay
// Strictly metric-matched (<textarea> + highlight backdrop) for 0px caret drift,
// native selection/undo/IME/touch-scroll, live Markdown rendering, and smart list editing.

import { ROLE, CTRL_OVERLAY } from './abi.js'
import { applySurfaceStyle, surfaceStyle } from './embeds.js'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

// The composer is recognised by its placeholder, so a new one in `pkg/ui/app.blood` must be added here too
export const isPromptLabel = name => /^(Ask|Steer) |^The queued message\b/.test(name ?? '')
export const isPromptControl = c => typeof c?.name === 'string' && isPromptLabel(c.name)

function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function renderInlineMarkdown(raw) {
  let out = ''
  let i = 0
  const n = raw.length
  while (i < n) {
    // Inline code: `...`
    if (raw[i] === '`') {
      const end = raw.indexOf('`', i + 1)
      if (end > i + 1) {
        out += `<span class="fmd-code"><span class="fmd-dim">\`</span>${escapeHtml(raw.slice(i + 1, end))}<span class="fmd-dim">\`</span></span>`
        i = end + 1
        continue
      }
    }
    // Bold: **...** or __...__
    if ((raw[i] === '*' && raw[i + 1] === '*') || (raw[i] === '_' && raw[i + 1] === '_')) {
      const delim = raw.slice(i, i + 2)
      const end = raw.indexOf(delim, i + 2)
      if (end > i + 2) {
        const inner = renderInlineMarkdown(raw.slice(i + 2, end))
        out += `<span class="fmd-dim">${delim}</span><span class="fmd-bold">${inner}</span><span class="fmd-dim">${delim}</span>`
        i = end + 2
        continue
      }
    }
    // Strikethrough: ~~...~~
    if (raw[i] === '~' && raw[i + 1] === '~') {
      const end = raw.indexOf('~~', i + 2)
      if (end > i + 2) {
        const inner = renderInlineMarkdown(raw.slice(i + 2, end))
        out += `<span class="fmd-dim">~~</span><span class="fmd-strike">${inner}</span><span class="fmd-dim">~~</span>`
        i = end + 2
        continue
      }
    }
    // Italic: *...* or _..._ (avoid snake_case mid-word underscores)
    if (raw[i] === '*' || (raw[i] === '_' && (i === 0 || /\s|\(/.test(raw[i - 1])))) {
      const ch = raw[i]
      if (raw[i + 1] && raw[i + 1] !== ' ' && raw[i + 1] !== ch) {
        const end = raw.indexOf(ch, i + 1)
        if (end > i + 1 && raw[end - 1] !== ' ') {
          const inner = renderInlineMarkdown(raw.slice(i + 1, end))
          out += `<span class="fmd-dim">${ch}</span><span class="fmd-italic">${inner}</span><span class="fmd-dim">${ch}</span>`
          i = end + 1
          continue
        }
      }
    }
    // Inline reference: [IMG #1] / [FILE #2] / [QTE #3]. The brackets stay in the text (the overlay must line
    // up with it) but are not painted.
    if (raw[i] === '[') {
      const attMatch = raw.slice(i).match(/^\[((?:IMG|FILE|QTE) #[^\]\s]+)\]/)
      if (attMatch) {
        out += `<span class="fmd-tok-rose"><span class="fmd-hide">[</span>${escapeHtml(attMatch[1])}<span class="fmd-hide">]</span></span>`
        i += attMatch[0].length
        continue
      }
    }
    // Markdown link: [label](url)
    if (raw[i] === '[') {
      const closeB = raw.indexOf(']', i + 1)
      if (closeB > i + 1 && raw[closeB + 1] === '(') {
        const closeP = raw.indexOf(')', closeB + 2)
        if (closeP > closeB + 2) {
          const label = escapeHtml(raw.slice(i + 1, closeB))
          const url = escapeHtml(raw.slice(closeB + 2, closeP))
          out += `<span class="fmd-dim">[</span><span class="fmd-link">${label}</span><span class="fmd-dim">](${url})</span>`
          i = closeP + 1
          continue
        }
      }
    }
    // FLESH tokens at token boundary: @ui[...], @agent, $skill, /command
    if (i === 0 || /\s/.test(raw[i - 1])) {
      const rest = raw.slice(i)
      const uiMatch = rest.match(/^@ui\[[^\]]+\]/)
      if (uiMatch) {
        out += `<span class="fmd-tok">${escapeHtml(uiMatch[0])}</span>`
        i += uiMatch[0].length
        continue
      }
      const atMatch = rest.match(/^@[A-Za-z0-9._-]+/)
      if (atMatch) {
        out += `<span class="fmd-tok-rose">${escapeHtml(atMatch[0])}</span>`
        i += atMatch[0].length
        continue
      }
      const skMatch = rest.match(/^\$[A-Za-z0-9._:-]+/)
      if (skMatch) {
        out += `<span class="fmd-tok-rose">${escapeHtml(skMatch[0])}</span>`
        i += skMatch[0].length
        continue
      }
      if (i === 0) {
        const cmdMatch = rest.match(/^\/[A-Za-z0-9._:-]+/)
        if (cmdMatch) {
          out += `<span class="fmd-tok">${escapeHtml(cmdMatch[0])}</span>`
          i += cmdMatch[0].length
          continue
        }
      }
    }
    out += escapeHtml(raw[i])
    i += 1
  }
  return out
}

export function renderLiveMarkdown(text) {
  if (!text) return ''
  const lines = text.split('\n')
  const rendered = []
  let inFence = false

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]
    // Fenced code block delimiter ```
    const fenceM = line.match(/^(\s*)(```+)(.*)$/)
    if (fenceM) {
      inFence = !inFence
      rendered.push(
        `${escapeHtml(fenceM[1])}<span class="fmd-fence-line"><span class="fmd-dim">${escapeHtml(fenceM[2])}</span><span class="fmd-h-mark">${escapeHtml(fenceM[3])}</span></span>`
      )
      continue
    }
    if (inFence) {
      rendered.push(`<span class="fmd-fence-line">${escapeHtml(line)}</span>`)
      continue
    }
    // Horizontal rule (---, ***, ___)
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      rendered.push(`<span class="fmd-hr">${escapeHtml(line)}</span>`)
      continue
    }
    // Headings (# .. ######)
    const hM = line.match(/^(#{1,6})(\s+)(.*)$/)
    if (hM) {
      const cls = hM[1].length <= 2 ? 'fmd-h fmd-h-line' : 'fmd-h'
      rendered.push(`<span class="fmd-h-mark">${escapeHtml(hM[1])}</span>${escapeHtml(hM[2])}<span class="${cls}">${renderInlineMarkdown(hM[3])}</span>`)
      continue
    }
    // Task list (- [ ] or - [x])
    const taskM = line.match(/^(\s*)([-*+])(\s+)(\[[ xX]\])(\s+)(.*)$/)
    if (taskM) {
      const done = taskM[4][1] === 'x' || taskM[4][1] === 'X'
      const chkCls = done ? 'fmd-check fmd-check-on' : 'fmd-check'
      const bodyHtml = renderInlineMarkdown(taskM[6])
      const wrappedBody = done ? `<span class="fmd-done">${bodyHtml}</span>` : bodyHtml
      rendered.push(`${escapeHtml(taskM[1])}<span class="fmd-dim">${escapeHtml(taskM[2])}</span>${escapeHtml(taskM[3])}<span class="${chkCls}">${escapeHtml(taskM[4])}</span>${escapeHtml(taskM[5])}${wrappedBody}`)
      continue
    }
    // Unordered bullet list (- / * / +)
    const ulM = line.match(/^(\s*)([-*+])(\s+)(.*)$/)
    if (ulM) {
      rendered.push(`${escapeHtml(ulM[1])}<span class="fmd-bullet">${escapeHtml(ulM[2])}</span>${escapeHtml(ulM[3])}${renderInlineMarkdown(ulM[4])}`)
      continue
    }
    // Ordered list (1. / 2. / ...)
    const olM = line.match(/^(\s*)(\d+\.)(\s+)(.*)$/)
    if (olM) {
      rendered.push(`${escapeHtml(olM[1])}<span class="fmd-num">${escapeHtml(olM[2])}</span>${escapeHtml(olM[3])}${renderInlineMarkdown(olM[4])}`)
      continue
    }
    // Blockquote (> ...)
    const bqM = line.match(/^(\s*)(>)(\s?)(.*)$/)
    if (bqM) {
      rendered.push(`${escapeHtml(bqM[1])}<span class="fmd-quote-bar">${escapeHtml(bqM[2])}</span>${escapeHtml(bqM[3])}<span class="fmd-quote">${renderInlineMarkdown(bqM[4])}</span>`)
      continue
    }
    rendered.push(renderInlineMarkdown(line))
  }
  // Trailing sentinel space after final newline keeps scrollHeight identical to <textarea>
  let html = rendered.join('\n')
  if (text.endsWith('\n')) html += ' '
  return html
}

export function isInOpenCodeFence(text, caretPos) {
  const before = text.slice(0, caretPos)
  const lines = before.split('\n')
  let open = false
  for (const line of lines) {
    if (/^\s*```+/.test(line)) open = !open
  }
  return open
}

function replaceRangePreserveUndo(ta, start, end, text) {
  ta.focus({ preventScroll: true })
  ta.setSelectionRange(start, end)
  try {
    if (typeof document.execCommand === 'function' && (text ? document.execCommand('insertText', false, text) : document.execCommand('delete'))) {
      return
    }
  } catch {}
  ta.setRangeText(text, start, end, 'end')
  ta.dispatchEvent(new Event('input', { bubbles: true }))
}

// The tag of an attachment or a quote
const TAG = '\\[(?:IMG|FILE|QTE) #[^\\]\\s]+\\]'
const TAG_BEFORE = new RegExp(TAG + '$'), TAG_AFTER = new RegExp('^' + TAG)

/** Start and end of the tag that ends at `pos`, or that starts there when `forward`; null when there is none. */
export function tagAtEdge(text, pos, forward) {
  const m = forward ? TAG_AFTER.exec(text.slice(pos)) : TAG_BEFORE.exec(text.slice(0, pos))
  return m && (forward ? [pos, pos + m[0].length] : [pos - m[0].length, pos])
}

/** Makes Backspace and Delete at the edge of a tag take it as one piece. */
function deleteTagsWhole(ta) {
  const edge = forward => ta.selectionStart === ta.selectionEnd ? tagAtEdge(ta.value, ta.selectionStart, forward) : null
  // With a keyboard the browser deletes the selected tag itself, which makes it one step for undo
  ta.addEventListener('keydown', e => {
    if (e.isComposing || e.defaultPrevented || e.metaKey || (e.key !== 'Backspace' && (e.key !== 'Delete' || e.shiftKey))) return
    const tag = edge(e.key === 'Delete')
    if (tag) ta.setSelectionRange(...tag)
  })
  // Keyboards of phones tell only what they are about to do. Some do it whatever the page answers: then the rest goes after it
  let rest = null
  ta.addEventListener('beforeinput', e => {
    rest = null
    const forward = e.inputType === 'deleteContentForward'
    if (e.isComposing || (!forward && e.inputType !== 'deleteContentBackward')) return
    const tag = edge(forward)
    if (!tag) return
    const text = ta.value
    if (!e.cancelable) {
      rest = { tag, text, forward }
      return
    }
    e.preventDefault()
    setTimeout(() => { if (ta.value === text) replaceRangePreserveUndo(ta, tag[0], tag[1], '') })
  })
  ta.addEventListener('input', () => {
    const r = rest
    rest = null
    if (!r) return
    const [start, end] = r.tag
    const left = r.forward ? r.text.slice(0, start) + r.text.slice(start + 1) : r.text.slice(0, end - 1) + r.text.slice(end)
    if (ta.value === left) setTimeout(() => { if (ta.value === left) replaceRangePreserveUndo(ta, start, end - 1, '') })
  })
}

/** The part of `from` to replace, and with what, to get `to`. */
export function changedRange(from, to) {
  let start = 0, tail = 0
  const max = Math.min(from.length, to.length)
  while (start < max && from[start] === to[start]) start++
  while (tail < max - start && from[from.length - 1 - tail] === to[to.length - 1 - tail]) tail++
  return [start, from.length - tail, to.slice(start, to.length - tail)]
}

export function handleMarkdownNewline(ta) {
  const val = ta.value
  const pos = ta.selectionStart ?? val.length
  const end = ta.selectionEnd ?? pos
  if (pos !== end) {
    replaceRangePreserveUndo(ta, pos, end, '\n')
    return
  }
  const lineStart = val.lastIndexOf('\n', pos - 1) + 1
  const lineBefore = val.slice(lineStart, pos)

  // Empty list / quote marker on current line -> exit list cleanly
  if (/^\s*(?:[-*+](?:\s+\[[ xX]\])?|\d+\.|>)\s*$/.test(lineBefore)) {
    replaceRangePreserveUndo(ta, lineStart, pos, '')
    return
  }
  // Task list continuation
  const taskM = lineBefore.match(/^(\s*)([-*+])\s+\[[ xX]\]\s+/)
  if (taskM) {
    replaceRangePreserveUndo(ta, pos, pos, `\n${taskM[1]}${taskM[2]} [ ] `)
    return
  }
  // Unordered bullet list continuation
  const ulM = lineBefore.match(/^(\s*)([-*+])\s+/)
  if (ulM) {
    replaceRangePreserveUndo(ta, pos, pos, `\n${ulM[1]}${ulM[2]} `)
    return
  }
  // Ordered list auto-increment
  const olM = lineBefore.match(/^(\s*)(\d+)\.\s+/)
  if (olM) {
    replaceRangePreserveUndo(ta, pos, pos, `\n${olM[1]}${Number(olM[2]) + 1}. `)
    return
  }
  // Blockquote continuation
  const bqM = lineBefore.match(/^(\s*)>\s+/)
  if (bqM) {
    replaceRangePreserveUndo(ta, pos, pos, `\n${bqM[1]}> `)
    return
  }
  replaceRangePreserveUndo(ta, pos, pos, '\n')
}

export function handleMarkdownTab(ta, shiftKey) {
  const val = ta.value
  const pos = ta.selectionStart ?? 0
  const lineStart = val.lastIndexOf('\n', pos - 1) + 1
  const lineEndIdx = val.indexOf('\n', pos)
  const lineEnd = lineEndIdx === -1 ? val.length : lineEndIdx
  const line = val.slice(lineStart, lineEnd)
  if (!/^\s*(?:[-*+]|\d+\.|>)\s/.test(line)) return false

  if (shiftKey) {
    const spaces = line.match(/^ {1,2}/)
    if (!spaces) return true
    const rm = spaces[0].length
    replaceRangePreserveUndo(ta, lineStart, lineStart + rm, '')
    const nextPos = Math.max(lineStart, pos - rm)
    ta.setSelectionRange(nextPos, nextPos)
  } else {
    replaceRangePreserveUndo(ta, lineStart, lineStart, '  ')
    ta.setSelectionRange(pos + 2, pos + 2)
  }
  return true
}

export function createMarkdownPromptOverlay(surface, afterNode, onSyncToWasm, onFocusClosePicker) {
  const wrap = document.createElement('div')
  wrap.className = 'flesh-md-wrap'
  wrap.style.display = 'none'

  const backdrop = document.createElement('div')
  backdrop.className = 'flesh-md-backdrop'
  backdrop.setAttribute('aria-hidden', 'true')

  const ta = document.createElement('textarea')
  ta.className = 'flesh-md-area'
  ta.rows = 1
  ta.autocomplete = 'off'
  ta.spellcheck = true
  ta.setAttribute('aria-label', 'Ask anything')

  wrap.appendChild(backdrop)
  wrap.appendChild(ta)
  if (afterNode && afterNode.parentNode === surface) {
    surface.insertBefore(wrap, afterNode.nextSibling)
  } else {
    surface.appendChild(wrap)
  }

  let lastPromptRev = 0
  let lastSentHeight = 38
  let lastPlaceholder = ''
  let visible = false
  let scale = 1, width = 0
  const placed = {}

  /** Height the text needs, in window points. The field is laid out at its real size, so it is measured in that. */
  const measureHeight = () => {
    const prev = ta.style.height
    ta.style.height = '0px'
    const sh = ta.scrollHeight || 38
    ta.style.height = prev || '100%'
    // The field snaps to device pixels and may lose part of one; without the spare pixel it would scroll
    return Math.max(38, Math.min(220, Math.ceil(scale === 1 ? sh : (sh + 1) / scale)))
  }

  const updateBackdrop = () => {
    backdrop.innerHTML = renderLiveMarkdown(ta.value)
    backdrop.scrollTop = ta.scrollTop
    backdrop.scrollLeft = ta.scrollLeft
  }

  let completing = false, completed = false, lastPushedValue = ''
  const pushToWasm = () => {
    // execCommand fires input synchronously for the edit already made in Blood.
    if (completing) return
    completed = false
    updateBackdrop()
    const h = measureHeight()
    lastSentHeight = h
    const br = typeof window !== 'undefined' ? window.__fleshWasm : null
    if (!br || typeof br.exports?.flesh_set_prompt !== 'function') return
    const bytes = encoder.encode(ta.value)
    const allocLen = Math.max(1, bytes.length)
    const ptr = br.exports.blood_alloc(allocLen, 16) >>> 0
    if (!ptr) return
    try {
      if (bytes.length > 0) {
        new Uint8Array(br.exports.memory.buffer, ptr, bytes.length).set(bytes)
      }
      br.exports.flesh_set_prompt(br.handle, ptr, bytes.length, h, encoder.encode(ta.value.slice(ta.selectionStart)).length)
      lastPushedValue = ta.value
    } finally {
      br.exports.blood_free(ptr, allocLen)
    }
    onSyncToWasm?.()
  }
  const syncIfDirty = () => {
    if (!completing && ta.value !== lastPushedValue) pushToWasm()
  }

  ta.addEventListener('input', pushToWasm)
  deleteTagsWhole(ta)
  ta.addEventListener('scroll', () => {
    backdrop.scrollTop = ta.scrollTop
    backdrop.scrollLeft = ta.scrollLeft
  })
  ta.addEventListener('focus', () => {
    onFocusClosePicker?.()
  })
  ta.addEventListener('keydown', e => {
    if (e.isComposing) return
    // WebKitGTK exposes undo for insertText but does not always bind Ctrl+Z to it.
    if (completed && e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && e.key === 'z') {
      if (document.execCommand?.('undo')) e.preventDefault()
      return
    }
    if (e.key === 'Enter' && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault()
      handleMarkdownNewline(ta)
      return
    }
    // Plain Enter inside an open ``` fenced code block inserts a newline instead of prematurely sending
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (isInOpenCodeFence(ta.value, ta.selectionStart ?? ta.value.length)) {
        e.preventDefault()
        replaceRangePreserveUndo(ta, ta.selectionStart ?? ta.value.length, ta.selectionEnd ?? ta.value.length, '\n')
        return
      }
    }
    if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const br = typeof window !== 'undefined' ? window.__fleshWasm : null
      const acOpen = br && typeof br.exports?.flesh_has_autocomplete === 'function'
        && (br.exports.flesh_has_autocomplete(br.handle) >>> 0) === 1
      if (!acOpen && handleMarkdownTab(ta, e.shiftKey)) {
        e.preventDefault()
      }
    }
  })

  const pullProgrammaticFromWasm = () => {
    const br = typeof window !== 'undefined' ? window.__fleshWasm : null
    if (!br || typeof br.exports?.flesh_get_prompt_rev !== 'function') return
    const rev = br.exports.flesh_get_prompt_rev(br.handle) >>> 0
    if (rev === lastPromptRev) return
    lastPromptRev = rev
    let nextText = ''
    for (let cap = 65536; ; cap *= 4) {
      const ptr = br.exports.blood_alloc(cap, 16) >>> 0
      if (!ptr) return
      let len = 0
      try {
        len = br.exports.flesh_get_prompt(br.handle, ptr, cap) >>> 0
        if (len < cap) nextText = decoder.decode(new Uint8Array(br.exports.memory.buffer, ptr, len))
      } finally {
        br.exports.blood_free(ptr, cap)
      }
      if (len < cap) break // a full buffer may hold only the start
    }
    const how = br.exports.flesh_prompt_keeps_undo?.(br.handle)
    completed = false
    if (how === 3) {
      const tail = br.exports.flesh_completion_tail(br.handle)
      const bytes = encoder.encode(nextText)
      const caret = decoder.decode(bytes.subarray(0, bytes.length - tail)).length
      completing = true
      try {
        if (ta.value !== nextText) {
          // Replace the whole token so WebKit separates this undo step from typing.
          const [start, end, text] = changedRange(ta.value, nextText)
          const word = ta.value.slice(0, start).search(/\S*$/)
          replaceRangePreserveUndo(ta, word, end, ta.value.slice(word, start) + text)
          completed = true
        }
        ta.focus({ preventScroll: true })
        ta.setSelectionRange(caret, caret)
        updateBackdrop()
        lastPushedValue = ta.value
      } finally { completing = false }
    } else if (ta.value !== nextText && how === 1) {
      const [start, end, text] = changedRange(ta.value, nextText)
      replaceRangePreserveUndo(ta, start, end, text)
      pushToWasm()
    } else if (ta.value !== nextText) {
      ta.value = nextText
      lastPushedValue = nextText
      updateBackdrop()
      const h = visible ? measureHeight() : 38
      if (h !== lastSentHeight) {
        lastSentHeight = h
        const bytes = encoder.encode(nextText)
        const allocLen = Math.max(1, bytes.length)
        const p2 = br.exports.blood_alloc(allocLen, 16) >>> 0
        if (p2) {
          try {
            if (bytes.length > 0) new Uint8Array(br.exports.memory.buffer, p2, bytes.length).set(bytes)
            br.exports.flesh_set_prompt(br.handle, p2, bytes.length, h)
          } finally {
            br.exports.blood_free(p2, allocLen)
          }
          onSyncToWasm?.()
        }
      }
      // A draft that came with its chat or from another device does not ask for the keyboard
      if (nextText.length > 0 && visible && how !== 2) {
        ta.focus({ preventScroll: true })
        ta.setSelectionRange(nextText.length, nextText.length)
      }
    } else {
      lastPushedValue = nextText
    }
  }

  // Inserts queued attachment references at the caret (runs after prompt text is up to date)
  const pullInlineInsertFromWasm = () => {
    const br = typeof window !== 'undefined' ? window.__fleshWasm : null
    if (!br || typeof br.exports?.flesh_take_inline_insert !== 'function') return
    const cap = 8192
    const ptr = br.exports.blood_alloc(cap, 16) >>> 0
    if (!ptr) return
    let tok = ''
    try {
      const len = br.exports.flesh_take_inline_insert(br.handle, ptr, cap) >>> 0
      if (len > 0 && len <= cap) {
        tok = decoder.decode(new Uint8Array(br.exports.memory.buffer, ptr, len))
      }
    } finally {
      br.exports.blood_free(ptr, cap)
    }
    if (!tok.trim()) return
    const start = ta.selectionStart ?? ta.value.length
    const end = ta.selectionEnd ?? start
    const lead = start > 0 && !/\s/.test(ta.value[start - 1]) ? ' ' : ''
    const spaced = ta.value[end] === ' '
    const chunk = lead + tok.trim() + (spaced ? '' : ' ')
    if (visible) ta.focus({ preventScroll: true })
    // execCommand edits whatever is focused, so only use it when the composer really has focus
    if (document.activeElement === ta) replaceRangePreserveUndo(ta, start, end, chunk)
    else ta.setRangeText(chunk, start, end, 'end')
    const caret = start + chunk.length + (spaced ? 1 : 0)
    ta.setSelectionRange(caret, caret)
    pushToWasm()
  }

  const sync = (frame, uiScale = 1) => {
    pullProgrammaticFromWasm()
    pullInlineInsertFromWasm()
    syncIfDirty()
    const ctrl = frame?.controls?.find(c => c.role === ROLE.textField && !(c.flags & CTRL_OVERLAY) && isPromptControl(c))
      ?? frame?.controls?.find(c => c.role === ROLE.textField && isPromptControl(c))
    if (!ctrl || frame.modal) {
      if (visible) {
        visible = false
        wrap.style.display = 'none'
      }
      return null
    }
    const s = Number.isFinite(uiScale) && uiScale > 0 ? uiScale : 1
    // Never scale() a text field: WebKitGTK stretches its picture. The styles use `--ui-scale` instead.
    applySurfaceStyle(wrap, placed, surfaceStyle({ rect: ctrl.rect }, s, globalThis.devicePixelRatio || 1))
    if (!visible) {
      visible = true
      wrap.style.display = 'block'
    }
    if (ctrl.name !== lastPlaceholder) {
      lastPlaceholder = ctrl.name
      ta.placeholder = ctrl.name
      ta.setAttribute('aria-label', ctrl.name)
    }
    // Lines can break elsewhere at another size or width
    if (s !== scale || ctrl.rect[2] !== width) {
      scale = s
      width = ctrl.rect[2]
      if (ta.value && measureHeight() !== lastSentHeight) pushToWasm()
    }
    return ctrl.id
  }

  const destroy = () => {
    wrap.remove()
  }

  return { wrap, textarea: ta, sync, syncIfDirty, destroy }
}
