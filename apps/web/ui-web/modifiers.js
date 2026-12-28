// Whether Ctrl or Cmd is held right now.
//
// A modifier's own key event cannot be read from its flags: Firefox on Wayland reports the state from
// before the event, so `ctrlKey` is false on Ctrl's keydown and true on its keyup. For those events the
// event type is the truth; every other event carries the current flags and corrects a missed keyup.
export function createModifierTracker() {
  let ctrl = false
  let meta = false
  return {
    get held() { return ctrl || meta },
    sync(e) {
      const down = e.type === 'keydown'
      ctrl = e.key === 'Control' ? down : !!e.ctrlKey
      meta = e.key === 'Meta' ? down : !!e.metaKey
    },
    reset() { ctrl = meta = false },
  }
}
