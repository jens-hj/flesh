// Keeps an open page on the version of FLESH that is installed. A page that stays open for days would otherwise draw
// new kinds of chat entries with old code. It loads itself again only when nothing gets lost, and returns to the
// same chat.

const KEY = 'flesh.resume'

/**
 * @param build       async () => a string that changes with every installed version, '' when unknown
 * @param resumePoint () => JSON that `flesh_resume` takes back, '' while something half finished is on the page
 * @param store       sessionStorage or a stand-in
 * @param quietMs     how long the user must have left the page alone, unless the tab is hidden
 */
export function createPageRefresh({ build, resumePoint, reload, store, hidden = () => document.hidden, now = () => Date.now(), quietMs = 8000 }) {
  let mine = Promise.resolve(''), next = '', touched = now()
  const read = () => { try { return JSON.parse(store.getItem(KEY) || 'null') } catch { return null } }
  return {
    /** Call once the page runs. Returns the place to go back to after a refresh, or ''. */
    start() {
      const back = read()
      try { if (back?.point) store.setItem(KEY, JSON.stringify({ build: back.build })) } catch {}
      mine = build().catch(() => '')
      return back?.point || ''
    },
    touch() { touched = now() },
    /** After the daemon came back: is another version installed now? */
    async check() {
      const [was, seen] = [await mine, await build().catch(() => '')]
      if (was && seen && seen !== was) next = seen
    },
    /** Call now and then. Loads the page again as soon as that costs the user nothing. */
    tick() {
      if (!next || (!hidden() && now() - touched < quietMs)) return false
      // Never twice for one version, in case the new page still reports the old one
      if (read()?.build === next) { next = ''; return false }
      const point = resumePoint()
      if (!point) return false
      try { store.setItem(KEY, JSON.stringify({ build: next, point })) } catch { return false }
      reload()
      return true
    },
  }
}
