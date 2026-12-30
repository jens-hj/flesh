// Authenticated Server-Sent Events over `fetch` (Event Delta Protocol v1).
//
// Native `EventSource` cannot send `Authorization`, so this reads `response.body` directly.
//   createSseParser      incremental text/event-stream parser
//   createSseConnection  one resilient stream: backoff, visibility, watchdog (also used by terminal.js)
//   createEventStream    gap-free workspace events: bootstrap -> hello -> replay -> live
//   createRefresher      refetches state that events announce but do not carry, such as the queue
//   createTurnWatch      asks for a refetch when a running turn goes quiet
//
// Wire format is `frame_data` in apps/daemon/events.blood. Two properties shape this client:
//   * `prev_seq` is global (`seq - 1`), not per topic. A stream filtered by thread or topic therefore
//     has normal holes, so those are filled from `/api/events/replay` instead of forcing a resync.
//   * Ephemeral frames (`eph`) carry the latest durable `seq`. They must never move the cursor and
//     must never be dropped as duplicates.

const BACKOFF_MIN = 500
const BACKOFF_MAX = 15000
const STABLE_MS = 5000 // a stream must live this long before its backoff resets
const WATCHDOG_MS = 45000 // three missed 15 s heartbeats
const REQUEST_TIMEOUT_MS = 20_000
const REFRESH_ATTEMPTS = 6
const BUFFER_MAX = 4096

// Before 0.3.3 only the bootstrap envelope identified the queue. A proxy
// can drop the query, so require confirmation before attributing extra rows.
export function bootstrapSnapshot(boot, thread, peer = false) {
  const snap = boot?.snapshot
  if (!snap || !thread) return snap
  if (boot.thread_id && boot.thread_id !== thread) return null
  if (snap.queue_thread_id && snap.queue_thread_id !== thread) return null
  // A restricted peer echoes even the queue ID, but blanks every main prompt.
  // The relay can still report full access during a downgrade.
  if (peer && !thread.startsWith('main/') && !snap.queue?.some(row => row.prompt)) {
    return { ...snap, queue: [], queue_thread_id: thread }
  }
  if (snap.queue_thread_id) return snap
  if (!boot.thread_id && !thread.startsWith('main/')) return null
  return { ...snap, queue_thread_id: thread }
}

// The page can change destination while an action waits in the outbox or
// while its reply is being read. The epoch covers machine, project, chat and agent.
export function queueRequest(rpc, epoch, release, notify, restoreEdit) {
  const action = rpc.endpoint.match(/^\/api\/agents?\/queue\/(edit|merge|cancel|force-send|remove|promote|reorder)(?:\?|$)/)?.[1]
  if (!action) return null
  const current = () => rpc.queue_epoch === epoch()
  const merge = action === 'merge' && JSON.parse(rpc.body_json)
  return {
    current,
    finish(ok, text) {
      if (action === 'edit' && !ok) {
        restoreEdit(rpc.edit)
        if (!current()) return 'stale'
        notify(text || 'FLESH did not answer', 'Your changes are in the input box.')
        return 'failed'
      }
      if (!current()) return 'stale'
      const result = !ok ? 'failed' : merge ? mergeOutcome(merge, text) : 'done'
      if (merge && result !== 'merged') {
        const released = release({ ...merge, queue_epoch: rpc.queue_epoch, refused: result === 'refused' })
        if (!released) return 'stale'
      }
      if (result === 'refused') notify('These messages cannot be merged.')
      if (!ok && text) notify(`Action failed (${rpc.endpoint})`, text)
      return result
    },
  }
}

// Old peers can return 200 without merging. Only the requesting window's
// reply can prove a refusal. A successful merge may reuse one original ID.
export function mergeOutcome({ ids, target }, text) {
  let snap
  try { snap = JSON.parse(text) } catch { return 'unknown' }
  const rows = target
    ? Array.isArray(snap?.subagents) && snap.subagents.find(a => a?.id === target)?.message_queue
    : snap?.queue
  if (!Array.isArray(rows) || !rows.every(row => Number.isSafeInteger(row?.id))) return 'unknown'
  const remaining = new Set(rows.map(row => row.id))
  return ids.every(id => remaining.has(id)) ? 'refused' : 'merged'
}

/** Feed decoded text with `push`; complete frames go to `onFrame({ id, event, data })`. */
export function createSseParser(onFrame, onComment) {
  let buf = '', data = [], event = '', id = '', first = true
  const line = text => {
    if (text === '') {
      if (data.length) onFrame({ id, event: event || 'message', data: data.join('\n') })
      data = []
      event = ''
      return
    }
    if (text[0] === ':') { onComment?.(text.slice(1).trimStart()); return }
    const at = text.indexOf(':')
    const field = at < 0 ? text : text.slice(0, at)
    let value = at < 0 ? '' : text.slice(at + 1)
    if (value[0] === ' ') value = value.slice(1)
    if (field === 'data') data.push(value)
    else if (field === 'event') event = value
    else if (field === 'id' && !value.includes('\0')) id = value
  }
  return {
    push(text) {
      if (first && text) { first = false; if (text.charCodeAt(0) === 0xfeff) text = text.slice(1) }
      buf += text
      let start = 0
      for (let i = 0; i < buf.length; i++) {
        const c = buf.charCodeAt(i)
        if (c !== 10 && c !== 13) continue
        // A trailing CR may be half of a CRLF split across chunks: wait for the next one.
        if (c === 13 && i + 1 === buf.length) break
        line(buf.slice(start, i))
        if (c === 13 && buf.charCodeAt(i + 1) === 10) i++
        start = i + 1
      }
      buf = buf.slice(start)
    },
  }
}

/** Equal-jitter exponential backoff, always inside 0.5-15 s. */
export function backoffDelay(attempt, random = Math.random) {
  const cap = Math.min(BACKOFF_MAX, BACKOFF_MIN * 2 ** Math.min(attempt, 10))
  return Math.round(Math.max(BACKOFF_MIN, cap / 2 + random() * cap / 2))
}

const defaultEnv = () => ({
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: t => clearTimeout(t),
  random: Math.random,
  now: () => performance.now(),
  document: typeof document === 'undefined' ? null : document,
  window: typeof window === 'undefined' ? null : window,
})

/**
 * Keeps one SSE request open. `prepare(signal)` runs before each attempt and may return `false` to stop.
 * `onHttpError(status, response)` returns `'stop'` to give up; anything else retries with backoff.
 * `keepHidden` keeps the request open in a hidden tab; it then pauses only between `pagehide` and `pageshow`.
 */
export function createSseConnection({ apiFetch, url, onFrame, onStatus, prepare, onHttpError, keepHidden = false, env: envIn }) {
  const env = { ...defaultEnv(), ...envIn }
  let ctl = null, timer = null, watchdog = null, attempt = 0, running = false, gone = false
  const hidden = () => (keepHidden ? gone : env.document?.visibilityState === 'hidden')
  const status = (state, extra) => onStatus?.({ state, attempt, ...extra })
  const clear = () => {
    env.clearTimeout(timer)
    env.clearTimeout(watchdog)
    timer = watchdog = null
  }
  const abort = () => {
    clear()
    const c = ctl
    ctl = null
    c?.abort()
  }
  const retry = (reason, wait) => {
    if (!running || hidden()) return
    const delay = wait ?? backoffDelay(attempt++, env.random)
    status('reconnecting', { delay, reason })
    timer = env.setTimeout(connect, delay)
  }
  const pet = () => {
    env.clearTimeout(watchdog)
    const mine = ctl
    watchdog = env.setTimeout(() => { if (ctl === mine) { abort(); retry('silent') } }, WATCHDOG_MS)
  }

  async function connect() {
    abort()
    if (!running || hidden()) return
    const mine = ctl = new AbortController()
    const live = () => ctl === mine
    let opened = 0, reason = 'closed'
    try {
      status('connecting')
      pet()
      if (await prepare?.(mine.signal) === false) {
        if (live()) { running = false; abort() }
        return
      }
      if (!live()) return
      const res = await apiFetch(url(), { headers: { Accept: 'text/event-stream' }, signal: mine.signal })
      if (!live()) return
      if (!res.ok) {
        const verdict = await onHttpError?.(res.status, res)
        if (!live()) return
        if (verdict === 'stop') { running = false; abort(); return }
        throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status })
      }
      if (!res.body?.getReader) throw new Error('Streaming is not supported')
      opened = env.now()
      status('open')
      pet()
      const parser = createSseParser(frame => { if (live()) onFrame(frame) })
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      for (;;) {
        const { done, value } = await reader.read()
        if (!live()) { reader.cancel?.().catch(() => {}); return }
        if (done) break
        pet()
        parser.push(decoder.decode(value, { stream: true }))
      }
    } catch (err) {
      if (!live()) return
      reason = err?.message || String(err)
    }
    if (!live()) return
    if (opened && env.now() - opened >= STABLE_MS) attempt = 0
    abort()
    retry(reason)
  }

  const wake = () => { if (running && !hidden() && !ctl) { attempt = 0; connect() } }
  const pause = () => { if (running && ctl || timer) { abort(); status('paused') } }
  const onVisibility = () => {
    if (keepHidden && env.document.visibilityState === 'hidden') return
    if (hidden()) pause()
    else wake()
  }
  const onPageHide = () => { gone = true; pause() }
  const onPageShow = () => { gone = false; wake() }
  const onOnline = () => { if (running && !hidden()) { attempt = 0; connect() } }

  return {
    start() {
      if (running) return
      running = true
      gone = false
      attempt = 0
      env.document?.addEventListener('visibilitychange', onVisibility)
      env.window?.addEventListener('pagehide', onPageHide)
      env.window?.addEventListener('pageshow', onPageShow)
      env.window?.addEventListener('online', onOnline)
      connect()
    },
    stop() {
      running = false
      env.document?.removeEventListener('visibilitychange', onVisibility)
      env.window?.removeEventListener('pagehide', onPageHide)
      env.window?.removeEventListener('pageshow', onPageShow)
      env.window?.removeEventListener('online', onOnline)
      abort()
      status('stopped')
    },
    /** Drops the current request and dials again. `backoff: true` waits first. */
    reconnect({ backoff = false, reason = 'reconnect' } = {}) {
      if (!running) return
      abort()
      if (backoff) retry(reason)
      else connect()
    },
    get running() { return running },
  }
}

/** Settles like `promise`, or rejects after `ms`, so a request that never answers cannot block its caller. */
function withTimeout(env, promise, ms = REQUEST_TIMEOUT_MS) {
  let timer
  const late = new Promise((_, no) => { timer = env.setTimeout(() => no(new Error('timeout')), ms) })
  return Promise.race([promise, late]).finally(() => env.clearTimeout(timer))
}

const isEph = ev => ev.eph === true || ev.eph === 1

/**
 * Workspace event stream.
 *
 * @param getQuery   () => ({ thread, ... }) added to every request
 * @param onEvent    (event) for each event in order, exactly once per durable `seq`
 * @param onSnapshot (bootstrapJson, { reason, thread }) after every bootstrap, including the first
 * @param onResync   ({ scope, reason, thread_id }) when local state can no longer be patched.
 *                   scope "all": a new snapshot follows. scope "thread": refetch only that thread.
 * @param onStatus   ({ state, fallbackToPolling?, ... }); states: connecting, open, live, reconnecting,
 *                   paused, stopped, fallback, unauthorized, error
 * @param keepHidden keep streaming while the tab is hidden. Only for a light alert stream with `topics`:
 *                   the main workspace stream must keep the default and pause.
 */
export function createEventStream({ apiFetch, onEvent, onSnapshot, onResync, onStatus, getQuery, topics: topicsIn = [], keepHidden = false, env: envIn }) {
  const env = { ...defaultEnv(), ...envIn }
  let epoch = '', cursor = -1, needBootstrap = true, bootReason = 'initial'
  let mode = 'hello' // hello -> replay -> live
  let buffer = [], topics = [...topicsIn], session = 0, resyncs = 0, announced = false, endedRun = ''

  const query = extra => {
    const q = new URLSearchParams()
    for (const [k, v] of Object.entries({ ...getQuery?.(), ...extra })) if (v != null && v !== '') q.set(k, String(v))
    const text = q.toString()
    return text ? `?${text}` : ''
  }
  const filtered = () => topics.length > 0 || !!getQuery?.()?.thread
  const emit = ev => {
    if (ev.type === 'resync_required') {
      const scope = ev.d?.scope || (ev.thread_id ? 'thread' : 'all')
      if (scope === 'thread') onResync?.({ scope, reason: ev.d?.reason || 'server', thread_id: ev.thread_id })
      else resync(ev.d?.reason || 'server')
      return
    }
    // Buffered text of a finished run would show it as running again
    if (isEph(ev) && ev.run_id && ev.run_id === endedRun) return
    const status = ev.type === 'thread_update' && ev.d?.thread?.status
    if (status && status !== 'running' && ev.run_id) endedRun = ev.run_id
    onEvent?.(ev)
  }
  const wanted = ev => !topics.length || topics.includes(ev.type) || ev.type === 'resync_required'

  function resync(reason) {
    session++
    mode = 'hello'
    buffer = []
    needBootstrap = true
    bootReason = reason
    onResync?.({ scope: 'all', reason })
    // The first resync is immediate; a repeating one backs off so it cannot hammer the daemon.
    conn.reconnect({ backoff: resyncs++ > 0, reason })
  }

  async function bootstrap(signal) {
    session++
    announced = false
    mode = 'hello'
    buffer = []
    if (!needBootstrap) return true
    const scope = query()
    const res = await apiFetch(`/api/bootstrap${scope}`, { signal })
    if (signal.aborted) return false
    if (!res.ok) {
      if (res.status === 404) {
        // A current daemon answers an unknown thread with a JSON error; v0.1.7 has no such route.
        const body = await res.json?.().catch(() => null)
        if (/thread|project/.test(body?.error || '')) { onStatus?.({ state: 'error', code: 'unknown_thread' }); return false }
      }
      if (httpVerdict(res.status) === 'stop') return false
      throw new Error(`HTTP ${res.status}`)
    }
    const snapshot = await res.json()
    if (signal.aborted) return false
    epoch = String(snapshot.epoch ?? '')
    cursor = Number(snapshot.head_seq ?? 0)
    needBootstrap = false
    onSnapshot?.(snapshot, { reason: bootReason, thread: new URLSearchParams(scope).get('thread') })
    return true
  }

  function httpVerdict(code) {
    if (code === 404) { onStatus?.({ state: 'fallback', fallbackToPolling: true }); return 'stop' }
    if (code === 401 || code === 403) { onStatus?.({ state: 'unauthorized', status: code }); return 'stop' }
    return 'retry'
  }

  /** Fetches `(cursor, until]` and applies it. Returns false when a resync or reconnect took over. */
  async function replay(until, mine) {
    while (cursor < until) {
      const res = await withTimeout(env, apiFetch(`/api/events/replay${query({ since: cursor, until, epoch })}`))
      if (mine !== session) return false
      if (res.status === 410) { resync('gone'); return false }
      if (!res.ok) throw new Error(`replay HTTP ${res.status}`)
      const page = await withTimeout(env, res.json())
      if (mine !== session) return false
      if (page.epoch && page.epoch !== epoch) { resync('epoch'); return false }
      for (const ev of page.events ?? []) {
        if (ev.seq <= cursor) continue
        cursor = ev.seq
        if (wanted(ev)) emit(ev)
        if (mine !== session) return false
      }
      const next = Number(page.next_seq ?? until)
      if (next < until && !(page.events?.length)) throw new Error('replay made no progress')
      cursor = Math.max(cursor, Math.min(next, until))
    }
    return true
  }

  /** Runs a replay while live frames buffer, then drains them. */
  async function catchUp(until) {
    const mine = session
    mode = 'replay'
    try {
      if (!await replay(until, mine)) return
    } catch (err) {
      if (mine === session) conn.reconnect({ backoff: true, reason: err?.message || 'replay' })
      return
    }
    goLive()
  }

  function goLive() {
    mode = 'live'
    const mine = session
    while (buffer.length && mode === 'live' && mine === session) apply(buffer.shift())
    if (mode !== 'live' || mine !== session || announced) return
    announced = true
    resyncs = 0
    onStatus?.({ state: 'live', cursor, epoch })
  }

  function apply(ev) {
    if (isEph(ev)) { emit(ev); return }
    if (ev.seq <= cursor) return
    if (Number.isFinite(ev.prev_seq) && ev.prev_seq > cursor) {
      if (!filtered()) { resync('gap'); return }
      buffer.unshift(ev)
      catchUp(ev.prev_seq)
      return
    }
    cursor = ev.seq
    emit(ev)
  }

  function onFrame(frame) {
    let ev
    try { ev = JSON.parse(frame.data) } catch { return }
    if (!ev || typeof ev !== 'object') return
    ev.type ||= frame.event
    ev.seq = Number(ev.seq ?? 0)
    if (ev.epoch && epoch && ev.epoch !== epoch) { resync('epoch'); return }
    if (ev.type === 'hello') {
      const head = Number(ev.d?.head_seq ?? ev.seq)
      onEvent?.(ev)
      if (head < cursor) resync('rewind')
      else if (head > cursor) catchUp(head)
      else goLive()
      return
    }
    if (mode === 'live') { apply(ev); return }
    if (buffer.length >= BUFFER_MAX) { resync('overflow'); return }
    buffer.push(ev)
  }

  const conn = createSseConnection({
    apiFetch,
    url: () => `/api/events${query({ topics: topics.join(',') })}`,
    prepare: bootstrap,
    onFrame,
    onStatus,
    onHttpError: code => {
      if (code !== 410) return httpVerdict(code)
      needBootstrap = true
      bootReason = 'gone'
      onResync?.({ scope: 'all', reason: 'gone' })
      return 'retry'
    },
    keepHidden,
    env,
  })

  return {
    start: () => conn.start(),
    stop: () => { session++; conn.stop() },
    /**
     * Changes the topic filter and redials from the same cursor. Durable events of a topic that was
     * not subscribed before are not backfilled: use `reload()` when switching threads.
     */
    setTopics(next) {
      const list = [...new Set(next ?? [])].sort()
      if (list.join() === [...topics].sort().join()) return
      topics = list
      conn.reconnect({ reason: 'topics' })
    },
    /** Full bootstrap, for example after `getQuery` starts returning another thread. */
    reload(reason = 'reload') {
      needBootstrap = true
      bootReason = reason
      if (conn.running) conn.reconnect({ reason })
      else conn.start()
    },
    get cursor() { return cursor },
    get epoch() { return epoch },
    get mode() { return mode },
  }
}

/**
 * Runs one refetch at a time. `request()` during a fetch causes one more afterwards. A fetch that fails
 * or hangs is retried a few times.
 *
 * @param load    () => snapshot, or null when there is nothing to apply
 * @param apply   (snapshot, { full }); `full` is true once any caller asked for a full refresh
 * @param version () => a value that changes when a command starts or ends. A snapshot fetched across
 *                such a change may predate it, so it is fetched again instead of applied.
 */
export function createRefresher({ load, apply, version, env: envIn }) {
  const env = { ...defaultEnv(), ...envIn }
  let wanted = false, full = false, busy = false
  return async function request({ full: wantFull = false } = {}) {
    wanted = true
    full ||= wantFull
    if (busy) return
    busy = true
    let failures = 0
    try {
      while (wanted) {
        wanted = false
        const before = version()
        let snapshot
        try {
          snapshot = await withTimeout(env, load())
        } catch {
          if (++failures >= REFRESH_ATTEMPTS) { full = false; return }
          wanted = true
          await new Promise(ok => env.setTimeout(ok, backoffDelay(failures - 1, env.random)))
          continue
        }
        failures = 0
        if (version() !== before) { wanted = true; continue }
        const mode = { full }
        full = false
        if (snapshot) apply(snapshot, mode)
      }
    } finally {
      busy = false
    }
  }
}

/**
 * Calls `refresh` when a turn is shown as running but nothing has arrived for `quietMs`, so a missed end
 * cannot stay on screen. Call `touch()` for every event and `check()` on a timer.
 */
export function createTurnWatch({ running, refresh, quietMs = 15_000, now = () => performance.now() }) {
  let last = now()
  return {
    touch() { last = now() },
    check() {
      if (now() - last < quietMs || !running()) return
      last = now()
      refresh()
    },
  }
}
