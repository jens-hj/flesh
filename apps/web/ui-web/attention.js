// Attention sounds and desktop notifications. No audio assets: tones are synthesized with Web Audio.
//   createAttention     per-device preferences, rate-limited tones, notifications
//   createAlertTracker  turns workspace events into alerts ({ kind, title, body, tag, level })
//
// Preferences live in localStorage on purpose. HarnessSettings sync between machines, so storing them
// there would make other machines ring too.
//
// Several tabs see the same event. Each tab posts a claim, waits briefly, and the lowest tab id wins.
// localStorage holds recent claims for tabs that arrive later, or that have no BroadcastChannel.

export const PREFS_KEY = 'flesh.attention.v1'
const CLAIMS_KEY = 'flesh.attention.claims.v1'
const CHANNEL = 'flesh-attention'
const DEFAULTS = { sound: false, notify: false, volume: 0.22 }
const COOLDOWN_MS = 1500 // per tone kind, across all tabs
const NOTIFY_DEDUPE_MS = 5000 // identical notification, across all tabs
const CLAIM_TTL_MS = 60000
const SETTLE_MS = 60 // time for other tabs to answer a claim
const RESUME_MS = 300 // resume() never settles while autoplay is blocked
const SW_READY_MS = 3000 // serviceWorker.ready never settles without a registration
const SILENCE = 0.0001 // exponential ramps cannot reach zero

/** `gain` is relative to the volume preference; notes that overlap add up to at most 1. */
const TONES = {
  needs_you: { notes: [{ hz: 659.26, at: 0, len: 0.16, gain: 0.8 }, { hz: 880, at: 0.17, len: 0.42, gain: 0.8 }] },
  done: { notes: [{ hz: 783.99, at: 0, len: 0.7, gain: 0.7 }, { hz: 2163.8, at: 0, len: 0.2, gain: 0.1 }] },
  failed: { type: 'triangle', lowpass: 420, notes: [{ hz: 174.61, at: 0, len: 0.13, gain: 1 }, { hz: 164.81, at: 0.19, len: 0.16, gain: 1 }] },
}

const attempt = (fn, fallback) => { try { return fn() ?? fallback } catch { return fallback } }

const defaultEnv = () => ({
  storage: attempt(() => localStorage, null), // throws when site data is blocked
  BroadcastChannel: globalThis.BroadcastChannel,
  AudioContext: globalThis.AudioContext ?? globalThis.webkitAudioContext,
  Notification: globalThis.Notification,
  serviceWorker: globalThis.navigator?.serviceWorker,
  window: globalThis.window,
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  now: Date.now,
  random: Math.random,
})

const hash = text => {
  let h = 5381
  for (let i = 0; i < text.length; i++) h = (h * 33 ^ text.charCodeAt(i)) >>> 0
  return h.toString(36)
}

/**
 * @param preferServiceWorker show notifications through the service worker when there is one. Android
 *   requires it. Pass false in a shell that only handles page-level `new Notification(...)`.
 */
export function createAttention({ preferServiceWorker = true, env: envIn } = {}) {
  const env = { ...defaultEnv(), ...envIn }
  const id = `${env.now().toString(36)}-${env.random().toString(36).slice(2)}`
  const seen = new Map() // claim key -> time, ours and other tabs'
  const pending = new Map() // claim key -> { lost }
  let memory = {}, ctx = null, busy = 0

  const readJson = key => attempt(() => JSON.parse(env.storage.getItem(key)), null)
  const writeJson = (key, value) => attempt(() => { env.storage.setItem(key, JSON.stringify(value)); return true }, false)
  const wait = (ms, value) => new Promise(done => env.setTimeout(() => done(value), ms))
  const fresh = (at, ms) => Number.isFinite(at) && Math.abs(env.now() - at) < ms

  // ------------------------------------------------------------------------------------ preferences
  /** Reads storage every time, so a change made in another tab applies at once. */
  function getPrefs() {
    const p = { ...DEFAULTS, ...readJson(PREFS_KEY), ...memory }
    const volume = Number.isFinite(p.volume) ? Math.min(1, Math.max(0, p.volume)) : DEFAULTS.volume
    return { sound: p.sound === true, notify: p.notify === true, volume }
  }
  /** Call from a click handler when turning sound on: browsers unlock audio only during a gesture. */
  function setPrefs(patch) {
    memory = { ...getPrefs(), ...patch }
    const next = getPrefs()
    // Memory only stands in for storage that cannot be written.
    memory = writeJson(PREFS_KEY, next) ? {} : next
    if (next.sound) unlock()
    return next
  }

  // ------------------------------------------------------------------------------ one tab per alert
  const channel = env.BroadcastChannel ? attempt(() => new env.BroadcastChannel(CHANNEL), null) : null
  if (channel) {
    channel.onmessage = ({ data }) => {
      if (data?.type === 'play') { play(data.kind, false); return }
      if (data?.type !== 'claim') return
      const mine = pending.get(data.key)
      if (!mine) seen.set(data.key, data.at)
      else if (data.id < id) mine.lost = true
    }
  }

  async function claim(key, windowMs) {
    const stored = readJson(CLAIMS_KEY) ?? {}
    if (fresh(seen.get(key), windowMs) || fresh(stored[key]?.at, windowMs)) return false
    const at = env.now(), mine = { lost: false }
    for (const [k, t] of seen) if (!fresh(t, CLAIM_TTL_MS)) seen.delete(k)
    seen.set(key, at)
    pending.set(key, mine)
    const kept = Object.entries(stored).filter(([, c]) => fresh(c?.at, CLAIM_TTL_MS))
    writeJson(CLAIMS_KEY, { ...Object.fromEntries(kept), [key]: { at, id } })
    channel?.postMessage({ type: 'claim', key, at, id })
    await wait(SETTLE_MS)
    pending.delete(key)
    if (channel) return !mine.lost
    const last = readJson(CLAIMS_KEY)?.[key]
    return !last || last.id === id
  }

  // ------------------------------------------------------------------------------------------ audio
  const release = () => {
    // An idle running context keeps the audio device awake.
    if (--busy === 0) ctx?.suspend?.()?.catch?.(() => {})
  }
  /** Leaves `busy` raised when it returns true; the caller releases it. */
  async function openAudio() {
    busy++
    try {
      ctx ??= new env.AudioContext()
      // Always resume: a suspend() from the previous tone may still be in flight.
      await Promise.race([ctx.resume(), wait(RESUME_MS)])
      if (ctx.state === 'running') return true
    } catch {}
    release()
    return false
  }
  async function unlock() {
    if (!getPrefs().sound || !await openAudio()) return false
    removeGestures()
    release()
    return true
  }

  function sound(audio, tone, volume) {
    const start = audio.currentTime + 0.02
    let out = audio.destination
    if (tone.lowpass) {
      out = audio.createBiquadFilter()
      out.type = 'lowpass'
      out.frequency.value = tone.lowpass
      out.connect(audio.destination)
    }
    let left = tone.notes.length
    for (const { hz, at, len, gain } of tone.notes) {
      const osc = audio.createOscillator(), amp = audio.createGain(), t = start + at
      osc.type = tone.type ?? 'sine'
      osc.frequency.value = hz
      amp.gain.setValueAtTime(SILENCE, t)
      amp.gain.exponentialRampToValueAtTime(Math.max(SILENCE, volume * gain), t + 0.012)
      amp.gain.exponentialRampToValueAtTime(SILENCE, t + len)
      osc.connect(amp)
      amp.connect(out)
      osc.onended = () => {
        amp.disconnect()
        if (--left > 0) return
        if (out !== audio.destination) out.disconnect()
        release()
      }
      osc.start(t)
      osc.stop(t + len + 0.02)
    }
  }

  /**
   * Plays `needs_you`, `done` or `failed`. Resolves to true only in the tab that made the sound.
   * A tab that has had no gesture cannot play, so it hands the request to the others.
   */
  async function play(kind, handOver = true) {
    const { sound: on, volume } = getPrefs()
    if (!on || volume === 0 || !Object.hasOwn(TONES, kind)) return false
    const key = `s:${kind}`
    if (fresh(seen.get(key), COOLDOWN_MS)) return false
    if (!await openAudio()) {
      if (handOver) channel?.postMessage({ type: 'play', kind })
      return false
    }
    if (!await claim(key, COOLDOWN_MS)) { release(); return false }
    try { sound(ctx, TONES[kind], volume) } catch { release(); return false }
    return true
  }

  const GESTURES = ['pointerup', 'keydown'] // pointerdown does not unlock audio for touch
  function removeGestures() { for (const g of GESTURES) env.window?.removeEventListener?.(g, unlock, true) }
  for (const g of GESTURES) env.window?.addEventListener?.(g, unlock, true)

  // ---------------------------------------------------------------------------------- notifications
  /** Call from a click handler. Asks for permission and turns notifications on if it is granted. */
  async function enableNotifications() {
    let granted = false
    try { granted = await env.Notification.requestPermission() === 'granted' } catch {}
    setPrefs({ notify: granted })
    return granted
  }

  /** Resolves to true only in the tab that showed the notification. */
  async function showDesktopNotification({ title = 'FLESH', body = '', tag, level = 'info' } = {}) {
    const prefs = getPrefs()
    if (!prefs.notify || env.Notification?.permission !== 'granted') return false
    if (!await claim(`n:${hash(JSON.stringify([tag, title, body]))}`, NOTIFY_DEDUPE_MS)) return false
    const options = { body, icon: '/icons/icon-192.png', data: { level } }
    if (tag) options.tag = tag
    if (level === 'warning' || level === 'error') options.requireInteraction = true
    if (prefs.sound) options.silent = true // our tone already plays
    if (preferServiceWorker && env.serviceWorker) {
      try {
        const reg = await Promise.race([env.serviceWorker.ready, wait(SW_READY_MS)])
        if (reg) {
          await reg.showNotification(title, { ...options, actions: [{ action: 'open', title: 'Open' }, { action: 'dismiss', title: 'Dismiss' }] })
          return true
        }
      } catch {}
    }
    try {
      const n = new env.Notification(title, options)
      n.onclick = () => { env.window?.focus?.(); n.close() }
      return true
    } catch { return false } // Android has the constructor but throws
  }

  return {
    getPrefs, setPrefs, unlock, enableNotifications, showDesktopNotification,
    play: kind => play(kind),
    destroy() {
      removeGestures()
      channel?.close()
      ctx?.close?.()?.catch?.(() => {})
      ctx = null
    },
  }
}

const NOTIFY_KIND = { error: 'failed', warning: 'needs_you', success: 'done' }

/**
 * Finds what is new in the event stream. Call `seed` with every bootstrap snapshot, so that prompts and
 * notifications from before the page opened stay quiet, then `next` with every event.
 * `kind` is empty for an informational notification, which makes no sound.
 */
export function createAlertTracker() {
  const prompts = new Set()
  let lastSeq = 0
  const unseen = ids => ids.filter(x => !prompts.has(x) && prompts.add(x))
  const newNotes = list => {
    const fresh = (list ?? []).filter(n => n.seq > lastSeq)
    for (const n of fresh) lastSeq = Math.max(lastSeq, n.seq)
    return fresh.filter(n => !n.dismissed)
  }
  return {
    seed(snapshot) {
      unseen((snapshot?.user_prompts ?? []).filter(p => p.status === 'pending').map(p => p.id))
      lastSeq = 0 // the snapshot is authoritative: a restarted daemon may count from the start again
      newNotes(snapshot?.notifications)
    },
    next(ev) {
      if (ev?.type === 'prompt_event') {
        if (!unseen(ev.d?.pending_ids ?? []).length) return []
        return [{ kind: 'needs_you', title: 'FLESH', body: 'An agent needs your input', tag: `prompt:${ev.thread_id}`, level: 'warning' }]
      }
      if (ev?.type === 'notify') {
        return newNotes(ev.d?.notifications).map(n => ({ kind: NOTIFY_KIND[n.level] ?? '', title: n.title || 'FLESH', body: n.body || '', tag: n.id, level: n.level || 'info' }))
      }
      // Only the end of a run carries both a run id and a resting status; renaming a thread does not.
      const thread = ev?.type === 'thread_update' && ev.run_id ? ev.d?.thread : null
      if (!thread || (thread.kind && thread.kind !== 'main')) return []
      if (thread.status !== 'idle' && thread.status !== 'failed') return []
      const failed = thread.status === 'failed'
      // The reply is there to read, but the thread is done only when its agents are
      const n = (thread.agents_working ?? 0) + (thread.agents_queued ?? 0) + (thread.agents_waiting_for_user ?? 0)
      const more = n ? `, ${n} ${n === 1 ? 'agent is' : 'agents are'} not done yet` : ''
      return [{
        kind: failed ? 'failed' : 'done', title: thread.title || 'FLESH', body: (failed ? 'Run failed' : n ? 'New reply' : 'Run finished') + more,
        tag: `run:${ev.thread_id}`, level: failed ? 'error' : 'success',
      }]
    },
  }
}
