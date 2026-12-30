// Feedback form in the sidebar (slot 0xF0002). It unfolds out of its button and the sidebar makes room for it.
// Keep the draft in the form until GitHub confirms the post.
// Nothing is published before that last step.
import { FEEDBACK_SLOT, surfaceStyle, applySurfaceStyle } from './embeds.js'

/** Lets the maintainer's FLESH recognise these issues. GitHub hides it. */
export const MARK = '<!-- flesh-feedback:1 -->'
/** GitHub rejects longer addresses. */
const URL_MAX = 7500

const ISSUES = 'https://github.com/jens-hj/flesh/issues'
const issueBody = body => `${body}\n\n${MARK}`

/** Keep the entire report here for pasting if it would not fit in the address. */
export function issueUrl(title, body) {
  const base = `${ISSUES}/new?title=${encodeURIComponent(title)}`
  const full = `${base}&body=${encodeURIComponent(issueBody(body))}`
  return full.length <= URL_MAX ? full : base
}

const HTML = `
<form novalidate>
  <h2 id="feedback-h">Feedback about FLESH</h2>
  <section data-step="write">
    <label for="feedback-text">What happened? What would you like to change?</label>
    <textarea id="feedback-text" rows="5" maxlength="8000"></textarea>
    <p>Feedback is public on GitHub. Leave out private details. Text only.</p>
  </section>
  <section data-step="review">
    <p class="fb-note"></p>
    <label for="feedback-title">Title</label>
    <input id="feedback-title" type="text" maxlength="250" autocomplete="off" />
    <label for="feedback-body">Issue</label>
    <textarea id="feedback-body" rows="6" maxlength="60000"></textarea>
    <p>GitHub hides this last line.<br>${MARK.replace('<', '&lt;')}</p>
    <p class="fb-check" hidden><a href="${ISSUES}" target="_blank" rel="noopener noreferrer">Check FLESH issues</a></p>
    <p class="fb-long" hidden>Only the title fits in the link. Copy the full text and paste it on GitHub.</p>
  </section>
  <section data-step="done"><p>Thanks, your feedback is posted. <a target="_blank" rel="noopener noreferrer">View it on GitHub</a></p></section>
  <output role="status"></output>
  <footer>
    <button type="button" class="fb-quiet"></button>
    <button type="button" class="fb-copy">Copy text</button>
    <button type="submit" class="fb-main" disabled></button>
  </footer>
</form>`

/**
 * @param container the `#embeds` layer
 * @param onEvent   (h16) natural height in 1/16 window points, or 0 to close
 */
export function createFeedbackView({ container, apiFetch, onEvent, win = window }) {
  const doc = win.document
  const root = doc.createElement('div')
  root.className = 'flesh-feedback'
  root.setAttribute('role', 'region')
  root.setAttribute('aria-labelledby', 'feedback-h')
  root.style.display = 'none'
  root.innerHTML = HTML
  container.appendChild(root)
  const $ = sel => root.querySelector(sel)
  const text = $('#feedback-text')
  const title = $('#feedback-title')
  const body = $('#feedback-body')
  const status = $('output')
  const quiet = $('.fb-quiet')
  const main = $('.fb-main')
  const copy = $('.fb-copy')

  let step = 'write'
  let busy = false
  let login = ''
  let posted = null

  const ready = () => !busy && (step === 'write' ? !!text.value.trim()
    : step === 'done' || !!(title.value.trim() && body.value.trim()))
  const syncSubmit = () => {
    main.disabled = !ready()
    copy.hidden = step === 'done'
    copy.disabled = busy || !(step === 'write' ? text : body).value.trim()
    $('.fb-long').hidden = step !== 'review' || !!login || issueUrl(title.value.trim(), body.value).includes('&body=')
  }
  copy.addEventListener('click', async () => {
    const field = step === 'write' ? text : body
    try {
      await win.navigator.clipboard.writeText(step === 'write' ? text.value : issueBody(body.value))
      show('Text copied.')
    } catch {
      field.focus()
      field.select()
      show('Use Copy on the selected text.')
    }
  })
  root.addEventListener('input', syncSubmit)

  const show = (note = '', failed = false) => {
    for (const s of root.querySelectorAll('[data-step]')) s.hidden = s.dataset.step !== step
    status.textContent = note
    status.classList.toggle('fb-failed', failed)
    text.disabled = title.disabled = body.disabled = busy
    quiet.hidden = step === 'done'
    quiet.disabled = busy && step === 'review'
    quiet.textContent = 'Close'
    $('.fb-note').textContent = login
      ? `This will be public on GitHub as @${login}. Check the title and text before sending.`
      : 'Review and submit on GitHub. It will be public under the account you use in your browser.'
    syncSubmit()
    main.textContent = step === 'write' ? (busy ? 'Checking GitHub…' : 'Preview')
      : step === 'done' ? 'Done'
        : login ? (busy ? 'Sending…' : 'Send to GitHub') : 'Open on GitHub'
  }

  const post = async (path, data, seconds) => {
    const res = await apiFetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(seconds * 1000),
    })
    if (!res.ok) throw Error('')
    return res.json()
  }

  const write = async () => {
    busy = true
    show()
    quiet.focus({ preventScroll: true })
    login = ''
    try {
      const draft = await post('/api/feedback/draft', { text: text.value }, 28)
      if (draft.can_post && draft.login) login = draft.login
    } catch { /* The browser route works even when the daemon is offline. */ }
    busy = false
    step = 'review'
    $('.fb-check').hidden = true
    // Keep exactly what was typed, including when talking to an older daemon.
    title.value = [...text.value.trim().split('\n')[0]].slice(0, 60).join('')
    body.value = text.value
    show()
    root.scrollTop = 0
    title.focus({ preventScroll: true })
  }

  const publish = async () => {
    if (!login) {
      try {
        win.open(issueUrl(title.value.trim(), body.value), '_blank', 'noopener,noreferrer')
      } catch { /* Some desktop hosts block new tabs. */ }
      show('If GitHub didn’t open, copy the text to github.com/jens-hj/flesh/issues.')
      return
    }
    busy = true
    show()
    try {
      posted = await post('/api/feedback/post', { title: title.value.trim(), body: issueBody(body.value), login }, 55)
      if (!posted.url?.startsWith(`${ISSUES}/`)) throw Error()
    } catch {
      busy = false
      // It may have been created even though no answer came back, so do not simply offer to post it again
      login = ''
      $('.fb-check').hidden = false
      show('GitHub didn’t confirm. Check the issue list before submitting again. Your text is still here.', true)
      return
    }
    busy = false
    step = 'done'
    text.value = ''
    $('[data-step=done] a').href = posted.url
    show()
    main.focus({ preventScroll: true })
  }

  $('form').addEventListener('submit', e => {
    e.preventDefault()
    if (!ready()) return
    if (step === 'write') write()
    else if (step === 'review') publish()
    else onEvent(0)
  })
  quiet.addEventListener('click', () => onEvent(0))
  root.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !e.isComposing) {
      e.preventDefault()
      e.stopPropagation()
      onEvent(0)
    }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) {
      e.preventDefault()
      if (ready()) $('form').requestSubmit()
    }
  })
  // Pasted and dropped files belong to the composer, never to a public issue
  for (const type of ['paste', 'dragenter', 'dragover', 'drop', 'wheel']) root.addEventListener(type, e => e.stopPropagation())

  const form = $('form')
  const cache = {}
  let scale = 1
  let shown = false
  let wanted = false
  let originX = 0
  let natural = 0
  const measure = new ResizeObserver(entries => {
    const h = entries[0].borderBoxSize?.[0]?.blockSize ?? form.offsetHeight
    if (h > 0 && Math.abs(h - natural) >= 1) onEvent(Math.max(1, Math.round((natural = h) / scale * 16)))
  })
  measure.observe(form)

  return {
    el: root,
    /** Call in the paint task. `progress` comes from `flesh_feedback_progress`, `clickX` is where the button was pressed. */
    sync(frame, uiScale, progress, clickX) {
      const surface = (frame.surfaces ?? []).find(x => x.slotId === FEEDBACK_SLOT && x.visible)
      const open = progress >= 65536 && !!surface
      if (!surface) {
        if (shown) root.style.display = 'none'
        shown = wanted = false
        return
      }
      if (scale !== uiScale) { // the same pixels are now another height in window points
        scale = uiScale
        natural = 0
        measure.unobserve(form)
        measure.observe(form)
      }
      root.classList.toggle('is-phone', win.innerWidth / uiScale < 780)
      const still = applySurfaceStyle(root, cache, surfaceStyle(surface, uiScale, win.devicePixelRatio || 1)) === false
      if (!shown) {
        shown = true
        root.style.display = 'block'
        originX = Math.min(cache.w, Math.max(0, clickX - surface.rect[0] * uiScale))
      }
      // The visible part widens from the button to both sides while the sidebar makes room upwards
      const e = (progress % 65536) / 1000
      const inset = v => `${Math.round(v * (1 - e))}px`
      form.style.clipPath = e < 1 ? `inset(0 ${inset(cache.w - originX)} 0 ${inset(originX)})` : 'none'
      form.style.opacity = e < 1 ? String(e) : ''
      root.classList.toggle('is-tall', e >= 1 && still && natural > cache.h + 2)
      if (open && !wanted) {
        if (step === 'done') step = 'write'
        if (!busy) show()
        ;(busy ? quiet : step === 'write' ? text : main).focus({ preventScroll: true })
      } else if (!open && wanted && root.contains(doc.activeElement)) doc.activeElement.blur()
      wanted = open
      const inert = !open || (!!frame.modal && !surface.overlay)
      if (root.inert !== inert) root.inert = inert
    },
    destroy() { measure.disconnect(); root.remove() },
  }
}
