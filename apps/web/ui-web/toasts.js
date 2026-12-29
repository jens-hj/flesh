// The notes in the top right corner. They lie above the page and nothing makes room for them.

/**
 * @param host    the element that holds them
 * @param extra   () => a node for the last line of a note, or null
 * @param onClose (id) => the user closed a note that the daemon knows, or it left by itself
 */
export function createToasts({ host, extra = () => null, onClose = () => {} }) {
  const open = new Map(), leaving = new Map()
  const make = (tag, name, parent) => {
    const el = document.createElement(tag)
    el.className = `flesh-toast-${name}`
    parent?.appendChild(el)
    return el
  }
  const button = (name, parent) => {
    const el = make('button', name, parent)
    el.type = 'button'
    // A click leaves the keyboard where it is, so that a phone does not fold it in
    el.addEventListener('mousedown', e => e.preventDefault())
    return el
  }

  function close(id, tell = true) {
    const t = open.get(id)
    if (t) {
      open.delete(id)
      clearTimeout(t.timer)
      t.card.classList.add('leaving')
      leaving.set(id, t.card)
      setTimeout(() => { t.card.remove(); if (leaving.get(id) === t.card) leaving.delete(id) }, 190)
    }
    if (tell && !t?.note.local) onClose(id)
  }

  /** Its time begins anew, or stands still while someone is at it or nobody can see it. */
  function rest(t) {
    clearTimeout(t.timer)
    const { level, ms = 9000 } = t.note
    if (level === 'warning' || level === 'error' || t.over || t.focused || document.hidden) return
    t.timer = setTimeout(() => close(t.note.id), ms)
  }
  document.addEventListener('visibilitychange', () => open.forEach(rest))

  function build(id) {
    const card = document.createElement('div'), t = { card, note: null, timer: 0, over: false, focused: false }
    card.className = 'flesh-toast'
    make('div', 'bar', card)
    t.body = make('div', 'body', card)
    t.title = make('div', 'title', t.body)
    const x = t.x = button('close', card)
    x.setAttribute('aria-label', 'Dismiss notification')
    x.textContent = '×'
    x.onclick = () => close(id)
    const set = (key, on) => () => { t[key] = on; if (open.has(id)) rest(t) }
    // A finger does not rest on anything, and a click is no visit of the keyboard
    card.addEventListener('pointerenter', e => { if (e.pointerType !== 'touch') set('over', true)() })
    card.addEventListener('pointerleave', set('over', false))
    card.addEventListener('focusin', e => { if (e.target.matches(':focus-visible')) set('focused', true)() })
    card.addEventListener('focusout', e => { if (!card.contains(e.relatedTarget)) set('focused', false)() })
    return t
  }

  /**
   * Shows a note, or changes the one with the same id in its place.
   * `action` is { label, run } for a button, `ms` how long it stays, `local` says that the daemon does not know it.
   */
  function show(note) {
    let t = open.get(note.id)
    const isNew = !t
    t ??= build(note.id)
    t.note = note
    t.card.dataset.level = note.level || 'info'
    t.title.textContent = note.title || 'FLESH'
    if (note.body) {
      if (!t.text) { t.text = make('div', 'text'); t.body.insertBefore(t.text, t.meta ?? null) }
      t.text.textContent = note.body
    } else { t.text?.remove(); t.text = null }
    if (!note.local && !t.meta) {
      t.meta = make('div', 'meta', t.body)
      const tag = document.createElement('span'), more = extra()
      tag.textContent = note.agent_handle ? `@${note.agent_handle}` : (note.project_name || 'FLESH')
      t.meta.append(tag, ...(more ? [more] : []))
    }
    if (note.action) {
      if (!t.action) { t.action = button('action'); t.card.insertBefore(t.action, t.x) }
      t.action.textContent = note.action.label
      t.action.onclick = () => t.note.action.run()
    } else { t.action?.remove(); t.action = null }
    if (isNew) { leaving.get(note.id)?.remove(); host.appendChild(t.card); open.set(note.id, t) }
    rest(t)
  }

  return { show, close, has: id => open.has(id) }
}

/** The note that offers undo after the workspace was replaced. Call the result whenever that may have changed. */
export function createUndoToast({ toasts, read, press }) {
  const id = 'workspace-undo'
  let said = ''
  return () => {
    const notice = read()
    if (!notice) { if (toasts.has(id)) toasts.close(id); return }
    if (notice.id === said) return
    said = notice.id
    // Longer than other notes: it wants to be read, decided and pressed
    toasts.show({ id, local: true, ms: 12000, title: notice.title, body: notice.body, action: { label: notice.action, run: press } })
  }
}
