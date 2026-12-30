// Text that was typed but not sent, on all of the user's devices. The machine that runs a chat keeps its draft and
// decides which text wins (pkg/agents/drafts.blood). This file saves when the user pauses, brings in what other
// devices wrote while nobody types here, and keeps a copy in the browser until the machine has it.
//
// A "line" names one text while one page writes it. A page starts a new line for each message, and when it goes on with
// a text from elsewhere, so that a late or repeated save can be told from a new one.

const PAUSE = 1000 // after the last edit
const KEEP = 'flesh.draft:'
const IDLE = 30000 // a field where nothing happened for so long is not being typed in
const LEAVING = 400 // a press on a button takes the focus away before it counts
const EMPTY = { text: '', attachments: [], citations: [] }
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const isEmpty = d => !d.text.trim() && !d.attachments.length && !d.citations.length

const defaultEnv = () => ({
  now: () => Date.now(),
  setTimeout: (f, ms) => setTimeout(f, ms),
  clearTimeout: id => clearTimeout(id),
  store: (() => { try { return localStorage } catch { return null } })(),
  locks: globalThis.navigator?.locks,
  id: () => globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
})

/**
 * @param apiFetch the page's fetch
 * @param selected whether the relay confirmed this machine
 * @param read     (exportName, ...args) => string from WASM
 * @param push     (exportName, json) => void to WASM
 * @param settled  (id, ok) => 0 | 1 | 2, see flesh_draft_settled
 * @param field    () => the composer's text field, or null
 */
export function createDrafts({ apiFetch, selected = () => true, read, push, settled, field, env: envIn }) {
  const env = { ...defaultEnv(), ...envIn }
  const chats = new Map() // key -> what this page knows about the chat's draft
  const locks = new Map() // line -> release
  let open = '', local = '', active = '', pauseTimer = 0, copyTimer = 0, tickTimer = 0, marks = [], shownMarks = '[]', loaded = false, dead = false
  let composing = false, typed = false, lastTouch = -Infinity, left = -Infinity

  // ---- Is someone typing in the field? Then nothing from outside may change it.
  const inUse = key => {
    if (key !== open) return false
    if (composing) return true
    const ta = field()
    return !!ta && typed && ((document.activeElement === ta && document.hasFocus()) || env.now() - left < LEAVING) && env.now() - lastTouch < IDLE
  }
  const inField = e => { const ta = field(); return !!ta && e.target === ta }

  // ---- Copies in the browser. A lock tells whether the page that writes a line is still there.
  const copyName = (key, line) => `${KEEP}${key}:${line}`
  const keep = (key, line, value) => { try { env.store?.setItem(copyName(key, line), JSON.stringify(value)) } catch { /* full or blocked: the machine still gets it */ } }
  const forget = (key, line) => { try { env.store?.removeItem(copyName(key, line)) } catch { /* same */ } locks.get(line)?.(); locks.delete(line) }
  const claim = line => new Promise(got => {
    if (!env.locks?.request) return got(true)
    env.locks.request(KEEP + line, { ifAvailable: true }, lock => {
      if (dead) return got(false)
      got(!!lock)
      return lock ? new Promise(done => locks.set(line, done)) : undefined
    }).catch(() => got(true))
  })

  const chat = key => {
    let c = chats.get(key)
    if (!c) chats.set(key, c = { key, line: '', n: 0, base: 0, draft: EMPTY, dirty: false, at: 0, view: null, extras: [], sending: 0, busy: false, again: false, retry: 0, fails: 0, gone: false })
    return c
  }
  const machineOf = key => key.slice(0, key.indexOf('|'))
  const draftMachine = c => machineOf(c.key) || local
  const threadOf = key => key.slice(key.indexOf('|') + 1)
  const copyOf = c => ({ n: c.n, base: c.base, at: c.at, draft: c.draft })

  function newLine(c) { c.line = env.id(); c.n = 0; claim(c.line) }

  function edit(c, draft) {
    if (!c.line) {
      if (isEmpty(draft) && isEmpty(c.draft)) return
      newLine(c)
    }
    Object.assign(c, { draft, n: c.n + 1, at: env.now(), dirty: true, gone: false, retry: 0 })
    keep(c.key, c.line, copyOf(c))
  }

  /** Reads what was typed since the last time, and whether the user pressed "Other draft". */
  function collect() {
    if (dead) return
    const text = read('flesh_drafts_changed')
    if (!text) return
    const r = JSON.parse(text)
    local = r.local
    for (const { key, draft } of r.changed) edit(chat(key), draft)
    if (r.active !== active) { active = r.active; marks = [] }
    if (r.open !== open) {
      open = r.open
      typed = false
      for (const c of chats.values()) if (c.dirty) flush(c)
      load(chat(open))
    }
    showMarks()
    if (r.swap) env.setTimeout(swap, 0)
  }

  function showMarks() {
    if (dead) return
    const all = new Set(marks)
    for (const c of chats.values()) {
      if (machineOf(c.key) !== active) continue
      if (!isEmpty(c.draft) && (c.dirty || c.key === open)) all.add(threadOf(c.key))
      else if (isEmpty(c.draft) && c.dirty) all.delete(threadOf(c.key))
    }
    const next = JSON.stringify([...all].sort())
    if (next !== shownMarks) push('flesh_draft_marks', shownMarks = next)
  }

  // ---- What the machine says
  const arrive = (c, more) => push('flesh_draft_arrived', JSON.stringify({ key: c.key, missing: c.view?.missing ?? [], ...more }))
  /** The texts behind the button: those that lost, and the one on top when it is not what this page shows. */
  function hidden(c) {
    const v = c.view
    if (!v) return []
    const lost = v.others.filter(e => e.line !== c.line && !same(e.draft, c.draft))
    const behind = !isEmpty(v.shown.draft) && v.rev !== c.base && !same(v.shown.draft, c.draft)
      && (isEmpty(c.draft) || v.others.some(e => e.line === c.line))
    return behind ? [v.shown, ...lost] : lost
  }
  const showOthers = c => arrive(c, { keep: true, others: hidden(c).map(e => e.draft) })

  function settle(c, force = false) {
    const v = c.view
    if (dead || !v || c.sending || (!force && (c.dirty || c.extras.length))) return
    const mine = same(v.shown.draft, c.draft)
    if (v.rev !== c.base && (force || mine || !inUse(c.key))) {
      if (c.line && v.shown.line !== c.line) { forget(c.key, c.line); c.line = '' }
      Object.assign(c, { base: v.rev, draft: v.shown.draft, dirty: false })
      if (c.key === open && !mine) typed = false
      arrive(c, { draft: c.draft, others: hidden(c).map(e => e.draft) })
      // Tags without a file were taken out, which is a change of its own
      if (v.missing?.length) touch()
    } else showOthers(c)
  }

  async function ask(path, options) {
    const ctl = new AbortController(), timer = env.setTimeout(() => ctl.abort(), 15000)
    try {
      const res = await apiFetch(path, { ...options, signal: ctl.signal })
      if (res.ok) return await res.json()
      const err = Error(`HTTP ${res.status}`)
      err.gone = res.status === 404 && (await res.json().catch(() => null))?.error === 'unknown thread'
      // A machine without drafts, or one that does not let this one write: the text stays here
      err.wait = res.status >= 400 && res.status < 500 && res.status !== 409 && res.status !== 401
      throw err
    } finally { env.clearTimeout(timer) }
  }
  // Use changes the open key immediately, before the relay confirms the selection.
  const reachable = c => c.key && machineOf(c.key) === active && draftMachine(c) && selected(draftMachine(c))
  const failed = (c, err) => {
    if (dead) return
    c.fails++
    c.retry = env.now() + (err.wait ? 60000 : Math.min(60000, 2000 * 2 ** Math.min(c.fails, 5)))
    if (err.gone) {
      c.gone = true
      c.dirty = false
      for (const e of c.extras.splice(0)) forget(c.key, e.line)
      if (c.line) forget(c.key, c.line)
      c.line = ''
    }
  }

  async function load(c) {
    if (!loaded || !reachable(c) || c.gone || env.now() < c.retry) return
    if (c.busy) { c.again = true; return }
    c.busy = true
    try {
      const machine = draftMachine(c)
      const v = await ask(`/api/drafts?${new URLSearchParams({ thread: threadOf(c.key), machine })}`, { machine })
      c.fails = c.retry = 0
      if (reachable(c)) marks = v.marks
      // A save or a message that began meanwhile brings a newer answer
      if (!c.view || v.rev >= c.view.rev) c.view = v
      if (c.key === open) collect()
      settle(c)
      showMarks()
    } catch (err) { failed(c, err) } finally { c.busy = false }
    if (!dead && (c.dirty || c.extras.length)) plan()
    again(c)
  }

  /** The chat changed while a request was on its way. */
  const again = c => { if (c.again && !c.busy) { c.again = false; load(c) } }

  const save = (c, more, last) => {
    const machine = draftMachine(c)
    const body = JSON.stringify({ thread_id: threadOf(c.key), machine, ...more })
    // A page that closes may only send 64 KB. A longer text stays in the browser until the next visit
    return ask('/api/drafts/save', { machine, method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: last && body.length < 20000, body })
  }
  const asSave = e => ({ line: e.line, n: e.n, base: e.base, age: Math.max(0, env.now() - e.at), draft: e.draft })

  /** Sends what the machine does not have yet, one request at a time. */
  async function flush(c, last = false) {
    if (!loaded || c.gone || !reachable(c) || (c.busy && !last) || (!last && env.now() < c.retry)) return
    if (!c.dirty && !c.extras.length) return
    c.busy = true
    try {
      // Each reply can outlive a machine switch. Leave the next edit in browser storage until we return.
      while (reachable(c) && (c.extras.length || c.dirty)) {
        const extra = c.extras[0], e = extra ?? { ...copyOf(c), line: c.line }
        const v = await save(c, asSave(e), last)
        if (dead) return
        c.fails = c.retry = 0
        c.view = v
        if (extra) {
          c.extras = c.extras.filter(x => x !== extra)
          forget(c.key, extra.line)
          continue
        }
        if (c.line !== e.line) continue // sent or replaced in the meantime
        if (v.late) { forget(c.key, c.line); c.line = '' } // its message had arrived after all
        else if (v.shown.line === c.line || (isEmpty(e.draft) && isEmpty(v.shown.draft)) || same(v.shown.draft, e.draft)) c.base = v.rev
        if (c.n === e.n) {
          c.dirty = false
          if (c.line) forgetCopy(c)
        } else if (!c.line) { newLine(c); c.n = 1; c.base = v.rev; keep(c.key, c.line, copyOf(c)) }
        else keep(c.key, c.line, copyOf(c))
      }
      collect() // what was typed while the machine answered
      settle(c)
    } catch (err) { failed(c, err) } finally { c.busy = false }
    marksFrom(c)
    again(c)
  }
  const forgetCopy = c => { try { env.store?.removeItem(copyName(c.key, c.line)) } catch { /* nothing was kept */ } }
  function marksFrom(c) {
    if (c.view && machineOf(c.key) === active) {
      const id = threadOf(c.key), has = !isEmpty(c.view.shown.draft)
      marks = marks.filter(m => m !== id)
      if (has) marks.push(id)
    }
    showMarks()
  }

  /** The button: the other text comes into the composer, this one goes behind the button. */
  async function swap() {
    if (dead) return
    collect()
    const c = chat(open)
    let other
    const want = c.extras[0]?.draft ?? hidden(c)[0]?.draft // what the button showed
    // Saving can start another request, so wait until both are done
    for (let i = 0; !dead && i < 40 && (c.busy || c.dirty || c.extras.length); i++) {
      if (!c.busy) await flush(c)
      if (c.busy || c.dirty || c.extras.length) await new Promise(r => env.setTimeout(r, 50))
    }
    if (dead) return
    if (want && same(c.draft, want)) return // it came by itself in the meantime
    other = hidden(c).find(e => same(e.draft, want)) ?? hidden(c)[0]
    if (!other || !c.view || c.busy || c.dirty || !reachable(c)) return
    c.busy = true
    const n = c.n
    try {
      if (c.view.shown.line !== other.line) c.view = await save(c, { show: other.line })
      collect()
      if (c.n === n && !c.dirty) settle(c, true)
      else c.base = 0
    } catch (err) { failed(c, err) } finally { c.busy = false }
    marksFrom(c)
  }

  // ---- When to save
  const flushAll = last => { for (const c of chats.values()) flush(c, last) }
  function pause() {
    env.clearTimeout(pauseTimer); env.clearTimeout(copyTimer)
    pauseTimer = copyTimer = 0
    collect()
    flushAll(false)
  }
  const plan = () => { env.clearTimeout(pauseTimer); pauseTimer = env.setTimeout(pause, PAUSE) }
  /** Something may have been typed, attached or quoted. */
  function touch() {
    if (dead) return
    plan()
    // Someone who types without a pause would lose more than a second in a crash
    if (!copyTimer) copyTimer = env.setTimeout(() => { copyTimer = 0; collect() }, PAUSE)
  }
  const look = () => env.setTimeout(collect, 30)

  function listen() {
    const on = (type, f) => addEventListener(type, f, { capture: true, passive: true })
    on('input', e => { if (inField(e)) { typed = true; lastTouch = env.now(); touch() } })
    on('compositionstart', e => { if (inField(e)) { composing = true; typed = true } })
    on('compositionend', e => { if (inField(e)) { composing = false; lastTouch = env.now() } })
    on('keydown', e => { if (inField(e)) lastTouch = env.now() })
    on('focusin', e => { if (inField(e)) typed = false })
    on('focusout', e => { if (inField(e)) { composing = false; left = env.now() } })
    on('pointerdown', e => { if (inField(e)) lastTouch = env.now() })
    // A click can open another chat, or take out a quote or an attachment
    on('pointerup', () => { look(); touch() })
    on('keyup', e => { if (!inField(e)) look() })
    on('online', () => { for (const c of chats.values()) c.retry = 0; pause(); load(chat(open)) })
    on('pagehide', () => { collect(); flushAll(true) })
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { collect(); flushAll(true) } else { for (const c of chats.values()) c.retry = 0; load(chat(open)) }
    })
  }

  /** Every second: chats that changed without a click, texts that waited for the field, and machines that did not answer. */
  function tick() {
    collect()
    for (const c of chats.values()) {
      if ((c.dirty && !pauseTimer) || c.extras.length) flush(c)
      else if (c.key === open && c.view && !c.busy && c.view.rev !== c.base && !inUse(c.key)) settle(c)
    }
    const c = chat(open)
    if (open && !c.view) load(c)
  }

  /** Copies that an earlier page left behind. */
  async function restore(again = true) {
    if (dead) return
    const found = []
    let refused = false
    for (let i = 0; i < (env.store?.length ?? 0); i++) {
      const name = env.store.key(i)
      if (!name?.startsWith(KEEP)) continue
      const at = name.lastIndexOf(':'), key = name.slice(KEEP.length, at), line = name.slice(at + 1)
      try { found.push({ key, line, ...JSON.parse(env.store.getItem(name)) }) } catch { env.store.removeItem(name) }
    }
    found.sort((a, b) => b.at - a.at)
    for (const e of found) {
      if (!e.draft) continue
      if (!await claim(e.line)) { refused = true; continue } // another page is still writing it
      if (dead) return
      const c = chat(e.key)
      if (!c.line && !c.dirty && isEmpty(c.draft)) {
        Object.assign(c, { line: e.line, n: e.n, base: e.base, at: e.at, draft: e.draft, dirty: true })
        arrive(c, { draft: e.draft })
      } else c.extras.push(e)
    }
    // The page that was closed a moment ago can still hold its lock
    if (refused && again) env.setTimeout(() => restore(false), 5000)
  }

  return {
    async start() {
      listen()
      collect()
      await restore()
      if (dead) return
      loaded = true
      collect()
      flushAll(false)
      if (open) load(chat(open))
      tickTimer = setInterval(tick, 1000)
    },
    touch,
    /** The chat that is open, for an upload that ends later. */
    openKey: () => open,
    /** A draft changed somewhere. The event says in which chat, not what. */
    changed(thread, d) {
      if (active) return // events come from this page's own machine
      marks = marks.filter(m => m !== thread)
      if (d?.has) marks.push(thread)
      const c = chats.get('|' + thread)
      if (c && d?.rev !== c.base && d?.rev !== c.view?.rev) load(c)
      showMarks()
    },
    /** After the connection was away, and regularly while there are no events. */
    refresh() { collect(); if (open) load(chat(open)) },
    // The field could belong to a different machine or a queue edit. Only
    // restore copies collected with their chat keys while WASM was healthy.
    preserve() {
      dead = true
      loaded = false
      env.clearTimeout(pauseTimer); env.clearTimeout(copyTimer); clearInterval(tickTimer)
      pauseTimer = copyTimer = tickTimer = 0
      for (const release of locks.values()) release()
      locks.clear()
    },
    /** Adds to a message which draft it is, so that the machine clears it. Returns the new body and what to call with the outcome. */
    sending(id, body) {
      if (dead) return { body, done() {} }
      const got = JSON.parse(read('flesh_draft_sent', id) || 'null')
      if (!got) return { body, done() {} }
      const c = chat(got.key), after = hidden(c)[0]
      if (!c.line) newLine(c)
      if (!same(c.draft, got.draft)) { c.n++; c.at = env.now() }
      const e = { line: c.line, n: c.n, base: c.base, at: c.at || env.now(), draft: got.draft }
      keep(c.key, e.line, e)
      // The composer is empty now, or holds the text that waited behind the button
      Object.assign(c, { line: '', draft: after?.draft ?? EMPTY, dirty: false })
      c.sending++
      if (c.key === open) typed = false
      const ref = { thread_id: threadOf(c.key), machine: draftMachine(c), line: e.line, n: e.n, base: e.base }
      return {
        body: JSON.stringify({ ...JSON.parse(body), draft: ref }),
        done(ok) {
          if (dead) return
          c.sending--
          const where = settled(id, ok)
          if (ok) forget(c.key, e.line)
          else {
            collect()
            const back = { ...e, n: e.n + 1, at: env.now() }
            if (where === 1 && !c.line) { Object.assign(c, back, { dirty: true }); keep(c.key, c.line, copyOf(c)) }
            else {
              back.at = e.at // older than what was typed since, which stays on top
              c.extras.push(back); keep(c.key, back.line, back); c.base = 0; if (c.line) c.dirty = true
            }
          }
          touch()
          load(c)
        },
      }
    },
  }
}
