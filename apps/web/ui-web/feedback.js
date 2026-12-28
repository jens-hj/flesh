// Feedback dialog. The user writes what is wrong; the daemon has an agent write it up; the user reviews the result
// and posts it. Nothing is published before that last step.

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
<form method="dialog" novalidate>
  <h2 id="feedback-h">Send feedback</h2>
  <section data-step="write">
    <label for="feedback-text">What went wrong, or what is missing?</label>
    <textarea id="feedback-text" rows="6" maxlength="8000" placeholder="Just describe it in your own words. An agent adds the rest."></textarea>
  </section>
  <section data-step="review">
    <p class="fb-note"></p>
    <p class="fb-similar"></p>
    <label for="feedback-title">Title</label>
    <input id="feedback-title" type="text" maxlength="250" autocomplete="off" />
    <label for="feedback-body">Issue</label>
    <textarea id="feedback-body" rows="13" maxlength="60000"></textarea>
  </section>
  <section data-step="done"><p>Thanks, your feedback is posted. <a target="_blank" rel="noopener noreferrer">View it on GitHub</a></p></section>
  <output role="status"></output>
  <footer>
    <button type="button" class="fb-quiet"></button>
    <button type="submit" class="fb-main"></button>
  </footer>
</form>`

export function createFeedback(apiFetch, win = window) {
  const doc = win.document
  const dialog = doc.createElement('dialog')
  dialog.id = 'feedback'
  dialog.setAttribute('aria-labelledby', 'feedback-h')
  dialog.innerHTML = HTML
  doc.body.appendChild(dialog)
  const $ = sel => dialog.querySelector(sel)
  const text = $('#feedback-text')
  const title = $('#feedback-title')
  const body = $('#feedback-body')
  const status = $('output')
  const quiet = $('.fb-quiet')
  const main = $('.fb-main')

  let step = 'write'
  let busy = false
  let draft = null
  let posted = null

  const show = (note = '', failed = false) => {
    for (const s of dialog.querySelectorAll('[data-step]')) s.hidden = s.dataset.step !== step
    status.textContent = note
    status.classList.toggle('fb-failed', failed)
    text.disabled = title.disabled = body.disabled = busy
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
      text.focus()
      return
    }
    busy = true
    show('An agent is writing this up. It can take a minute, and you can close this meanwhile.')
    // The disabled text box dropped the focus
    quiet.focus()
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
    main.focus()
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
    main.focus()
  }

  $('form').addEventListener('submit', e => {
    e.preventDefault()
    if (busy) return
    if (step === 'write') write()
    else if (step === 'review') publish()
    else dialog.close()
  })
  quiet.addEventListener('click', () => {
    if (step === 'write') {
      dialog.close()
      return
    }
    step = 'write'
    show()
    text.focus()
  })
  dialog.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) {
      e.preventDefault()
      $('form').requestSubmit()
    }
  })
  // Pasted and dropped files belong to the composer behind this dialog, never to a public issue
  for (const type of ['paste', 'dragenter', 'dragover', 'drop']) dialog.addEventListener(type, e => e.stopPropagation())

  return {
    dialog,
    open() {
      if (dialog.open) return
      if (step === 'done') step = 'write'
      if (!busy) show()
      dialog.showModal()
      ;(busy ? quiet : step === 'write' ? text : main).focus()
    },
  }
}
