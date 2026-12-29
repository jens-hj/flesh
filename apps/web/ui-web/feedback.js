// Feedback form in the sidebar (slot 0xF0002). It unfolds out of its button and the sidebar makes room for it.
// The user writes what is wrong; the daemon has an agent write it up; the user reviews the result and posts it.
// Nothing is published before that last step.
import { FEEDBACK_SLOT, surfaceStyle, applySurfaceStyle } from './embeds.js'

/** Lets the maintainer's FLESH recognise these issues. GitHub hides it. */
export const MARK = '<!-- flesh-feedback:1 -->'
/** GitHub rejects longer addresses. */
const URL_MAX = 7500

/** What FLESH runs in, for the system details of the issue. */
export function describeClient(win) {
  const ua = win.navigator?.userAgent ?? ''
  const app = win.webkit?.messageHandlers ? 'desktop app'
    : win.matchMedia?.('(display-mode: standalone)').matches ? 'installed web app' : 'browser'
  const hit = /(Firefox|Edg|Chrome)\/(\d+)/.exec(ua) ?? /(Version)\/(\d+).*Safari/.exec(ua)
  const name = hit && `${{ Edg: 'Edge', Version: 'Safari' }[hit[1]] ?? hit[1]} ${hit[2]}`
  const os = /Android|iPhone|iPad|Windows|Mac OS X|Linux/.exec(ua)?.[0].replace('Mac OS X', 'macOS')
  return [app, name, os && `on ${os}`, `${win.innerWidth}×${win.innerHeight}`].filter(Boolean).join(', ')
}

/** GitHub's own form with everything filled in, for users without a signed-in `gh`. */
export function issueUrl(issues, title, body) {
  const base = `${issues}/new?title=${encodeURIComponent(title)}&body=`
  const full = `${body}\n\n${MARK}`
  if (base.length + encodeURIComponent(full).length <= URL_MAX) return base + encodeURIComponent(full)
  // Whole characters only: half an emoji cannot be encoded
  const chars = [...body]
  const tail = `\n\n(shortened)\n\n${MARK}`
  let lo = 0
  let hi = chars.length
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (base.length + encodeURIComponent(chars.slice(0, mid).join('') + tail).length <= URL_MAX) lo = mid
    else hi = mid - 1
  }
  return base + encodeURIComponent(chars.slice(0, lo).join('') + tail)
}

const HTML = `
<form novalidate>
  <h2 id="feedback-h">Send feedback</h2>
  <section data-step="write">
    <label for="feedback-text">What went wrong, or what is missing?</label>
    <textarea id="feedback-text" rows="5" maxlength="8000" placeholder="In your own words. An agent adds the rest."></textarea>
  </section>
  <section data-step="review">
    <p class="fb-note"></p>
    <p class="fb-similar"></p>
    <label for="feedback-title">Title</label>
    <input id="feedback-title" type="text" maxlength="250" autocomplete="off" />
    <label for="feedback-body">Issue</label>
    <textarea id="feedback-body" rows="11" maxlength="60000"></textarea>
  </section>
  <section data-step="done"><p>Thanks, your feedback is posted. <a target="_blank" rel="noopener noreferrer">View it on GitHub</a></p></section>
  <output role="status"></output>
  <label class="fb-auto" hidden>
    <input type="checkbox" role="switch" />
    <span>Work on new feedback<small>Every new issue gets a plan. Yours are fixed too, up to a draft pull request. Others wait for you.</small></span>
  </label>
  <footer>
    <button type="button" class="fb-quiet"></button>
    <button type="submit" class="fb-main"></button>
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

  const auto = $('.fb-auto')
  const autoOn = $('.fb-auto input')

  let step = 'write'
  let busy = false
  let draft = null
  let posted = null
  let maintains = false // this machine has FLESH's repository and may push to it

  const show = (note = '', failed = false) => {
    for (const s of root.querySelectorAll('[data-step]')) s.hidden = s.dataset.step !== step
    status.textContent = note
    status.classList.toggle('fb-failed', failed)
    text.disabled = title.disabled = body.disabled = busy
    auto.hidden = !maintains || step !== 'write'
    quiet.hidden = step === 'done'
    quiet.disabled = busy && step === 'review'
    quiet.textContent = step === 'write' ? 'Close' : 'Back'
    main.disabled = busy
    main.textContent = step === 'write' ? (busy ? 'Writing it up…' : 'Continue')
      : step === 'done' ? 'Done'
        : draft.can_post ? (busy ? 'Posting…' : 'Post issue') : 'Open on GitHub'
  }

  const post = async (path, data, seconds) => {
    const res = await apiFetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(seconds * 1000),
    })
    if (res.status === 404) throw Error('This FLESH daemon is too old for feedback. Restart or update it.')
    if (!res.ok) throw Error('')
    return res.json()
  }

  const write = async () => {
    if (!text.value.trim()) {
      show('Write a few words first.', true)
      text.focus({ preventScroll: true })
      return
    }
    busy = true
    show('An agent is writing this up. It can take a minute, and you can close this meanwhile.')
    // The disabled text box dropped the focus
    quiet.focus({ preventScroll: true })
    try {
      draft = await post('/api/feedback/draft', { text: text.value.trim(), client: describeClient(win) }, 120)
    } catch (err) {
      busy = false
      show(err.message && err.name === 'Error' ? err.message : 'Could not prepare the issue. Try again.', true)
      return
    }
    busy = false
    step = 'review'
    title.value = draft.title
    body.value = draft.body
    $('.fb-note').textContent = `${draft.by_agent ? '' : 'The agent did not answer, so this only has your text and system details. '}`
      + `Everyone can read this on GitHub${draft.can_post ? ', under your account' : ''}. Remove anything private.`
    const similar = $('.fb-similar')
    similar.hidden = !draft.similar
    similar.textContent = ''
    if (draft.similar) {
      const link = doc.createElement('a')
      link.href = `${draft.issues_url}/${draft.similar.number}`
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      link.textContent = `#${draft.similar.number} ${draft.similar.title}`
      similar.append('This may already be reported: ', link)
    }
    show()
    main.focus({ preventScroll: true })
  }

  const publish = async () => {
    if (!title.value.trim() || !body.value.trim()) {
      show('The issue needs a title and a text.', true)
      return
    }
    if (!draft.can_post) {
      win.open(issueUrl(draft.issues_url, title.value.trim(), body.value.trim()), '_blank', 'noopener,noreferrer')
      show('Finish it in your browser. Your text stays here in case you need it again.')
      return
    }
    busy = true
    show()
    try {
      posted = await post('/api/feedback/post', { title: title.value.trim(), body: `${body.value.trim()}\n\n${MARK}` }, 40)
    } catch {
      busy = false
      // It may have been created even though no answer came back, so do not simply offer to post it again
      draft.can_post = false
      show('GitHub did not confirm it. Check the issue list first, then open it on GitHub yourself if it is missing.', true)
      return
    }
    busy = false
    step = 'done'
    text.value = ''
    $('[data-step=done] a').href = posted.url
    show()
    main.focus({ preventScroll: true })
  }

  /** Asks for the switch's state, or changes it. It stays hidden for everyone but the maintainer. */
  const syncAuto = async data => {
    autoOn.disabled = true
    try {
      const reply = await post('/api/feedback/auto', data, 30)
      maintains = reply.allowed
      autoOn.checked = reply.on
      auto.hidden = !maintains || step !== 'write'
    } catch {
      if ('on' in data) {
        autoOn.checked = !data.on
        show('Could not change this. Try again.', true)
      }
    }
    autoOn.disabled = false
  }
  autoOn.addEventListener('change', () => syncAuto({ on: autoOn.checked }))

  $('form').addEventListener('submit', e => {
    e.preventDefault()
    if (busy) return
    if (step === 'write') write()
    else if (step === 'review') publish()
    else onEvent(0)
  })
  quiet.addEventListener('click', () => {
    if (step === 'write') {
      onEvent(0)
      return
    }
    step = 'write'
    show()
    text.focus({ preventScroll: true })
  })
  root.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !e.isComposing) {
      e.preventDefault()
      e.stopPropagation()
      onEvent(0)
    }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) {
      e.preventDefault()
      $('form').requestSubmit()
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
        syncAuto({})
        ;(busy ? quiet : step === 'write' ? text : main).focus({ preventScroll: true })
      } else if (!open && wanted && root.contains(doc.activeElement)) doc.activeElement.blur()
      wanted = open
      const inert = !open || (!!frame.modal && !surface.overlay)
      if (root.inert !== inert) root.inert = inert
    },
    destroy() { measure.disconnect(); root.remove() },
  }
}
