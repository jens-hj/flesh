#!/usr/bin/env node
// How a page saves and receives drafts (ui-web/drafts.js), with a clock that is turned by hand and a machine that
// follows the rules of pkg/agents/drafts.blood. No browser and no daemon: node scripts/test-draft-sync.mjs
import test from 'node:test'
import assert from 'node:assert/strict'

const EMPTY = { text: '', attachments: [], citations: [] }, words = text => ({ ...EMPTY, text })
const empty = d => !d.text.trim() && !d.attachments.length, eq = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const settleDown = async () => { for (let i = 0; i < 40; i++) await null }

let clock = 0, timers = [], seq = 0
const later = (f, ms) => { timers.push({ id: ++seq, at: clock + ms, f }); return seq }
const cancel = id => { timers = timers.filter(t => t.id !== id) }
async function pass(ms) {
  for (const end = clock + ms; ;) {
    await settleDown()
    const t = timers.filter(t => t.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0]
    if (!t) { clock = end; return settleDown() }
    clock = Math.max(clock, t.at)
    cancel(t.id)
    t.f()
  }
}

/** The machine. `down` makes it unreachable, `lag` holds answers back, `on` hears what changed. */
function machine() {
  const none = () => ({ line: '', at: 0, draft: EMPTY }), pages = []
  const m = { rev: 0, shown: none(), others: [], seen: {}, down: 0, lag: 0, posts: 0, pages }
  const change = f => {
    const was = JSON.stringify([m.shown, m.others])
    f()
    if (empty(m.shown.draft)) m.shown = none()
    m.others = m.others.filter((e, i, all) => !empty(e.draft) && !eq(e.draft, m.shown.draft) && all.findIndex(x => eq(x.draft, e.draft)) === i)
    if (empty(m.shown.draft) && m.others.length) m.shown = m.others.shift()
    if (was !== JSON.stringify([m.shown, m.others])) { m.rev++; const news = { rev: m.rev, has: !empty(m.shown.draft) }; for (const p of pages) later(() => p.changed('main', news), 5) }
  }
  m.sent = ({ line, base }, text) => change(() => {
    m.seen[line] = Infinity
    const it = e => e.line === line || e.draft.text.trim() === text.trim()
    if (it(m.shown) || base >= m.rev) m.shown = none()
    m.others = m.others.filter(e => !it(e))
  })
  m.fetch = async (path, o) => {
    if (m.lag) await new Promise(r => later(r, m.lag))
    if (m.down === 'off') throw new TypeError('offline')
    if (m.down) return { ok: false, status: m.down, json: async () => ({ error: 'no' }) }
    let late = false
    if (o?.method === 'POST') {
      m.posts++
      const q = JSON.parse(o.body)
      late = m.seen[q.line] === Infinity
      change(() => {
        if (q.line && q.n > (m.seen[q.line] ?? 0)) {
          m.seen[q.line] = q.n
          const e = { line: q.line, at: clock - q.age, draft: q.draft }
          if (eq(m.shown.draft, q.draft)) { m.others = m.others.filter(x => x.line !== q.line) }
          else if (m.shown.line === q.line || q.base >= m.rev || empty(m.shown.draft)) m.shown = e
          else {
            m.others = m.others.filter(x => x.line !== q.line)
            if (!empty(q.draft)) { if (e.at >= m.shown.at) { m.others.unshift(m.shown); m.shown = e } else m.others.unshift(e) }
          }
        }
        const up = m.others.find(e => e.line === q.show)
        if (up) { m.others = m.others.filter(e => e !== up); m.others.push(m.shown); m.shown = { ...up, at: clock } }
      })
    }
    const view = JSON.parse(JSON.stringify({ rev: m.rev, shown: m.shown, others: m.others, late, missing: [], marks: empty(m.shown.draft) ? [] : ['main'] }))
    return { ok: true, status: 200, json: async () => view }
  }
  return m
}

class Store { map = new Map(); get length() { return this.map.size } key(i) { return [...this.map.keys()][i] } getItem(k) { return this.map.get(k) ?? null } setItem(k, v) { this.map.set(k, v) } removeItem(k) { this.map.delete(k) } }

/** A page on this machine. `store` outlives it. */
async function page(m, store = new Store()) {
  const ta = {}, on = {}, doc = { hidden: false, activeElement: null, hasFocus: () => true, addEventListener: (t, f) => { on[t] = f } }
  // The module finds the page in globals, so they are this page's while something of it runs
  const mine = () => { globalThis.document = doc }
  const app = { open: '|main', text: EMPTY, known: EMPTY, others: [], swap: false, sent: null }
  globalThis.addEventListener = (t, f) => { on[t] = f }
  globalThis.setInterval = f => { const tick = () => { mine(); f(); later(tick, 1000) }; later(tick, 1000) }
  mine()
  const { createDrafts } = await import(`../apps/web/ui-web/drafts.js?${++seq}`)
  const d = createDrafts({
    apiFetch: async (...a) => { const r = await m.fetch(...a); mine(); return r },
    read(name) {
      if (name === 'flesh_draft_sent') { const s = app.sent; return JSON.stringify({ key: app.open, draft: s }) }
      const changed = eq(app.text, app.known) ? [] : [{ key: app.open, draft: app.text }], swap = app.swap
      app.known = app.text; app.swap = false
      return JSON.stringify({ open: app.open, local: 'm1', active: '', swap, changed })
    },
    push(name, json) { if (name !== 'flesh_draft_arrived') return; const a = JSON.parse(json); app.others = a.others ?? []; if (!a.keep) app.text = app.known = a.draft },
    settled(id, ok) { if (ok) return 0; if (empty(app.text)) { app.text = app.known = app.sent; return 1 } app.others.unshift(app.sent); return 2 },
    field: () => ta,
    env: { now: () => clock, setTimeout: (f, ms) => later(() => { mine(); f() }, ms), clearTimeout: cancel, store, locks: null, id: () => `line${++seq}` },
  })
  m.pages.push(d)
  await d.start(); await settleDown()
  return {
    app, d, store,
    text: () => app.text.text, other: () => app.others.map(o => o.text),
    type(s) { mine(); doc.activeElement = ta; app.text = words(s); on.input({ target: ta }) },
    leave() { mine(); doc.activeElement = null },
    swap() { mine(); app.swap = true; on.pointerup({}) },
    hide() { mine(); on.pagehide() },
    copies: () => store.length,
    /** Sends what is in the field; the answer comes after `ms`. */
    async send(ok = true, ms = 20) {
      mine(); app.sent = app.text; app.text = app.known = app.others.shift() ?? EMPTY
      const s = d.sending(1, '{}'), ref = JSON.parse(s.body).draft
      await pass(ms); mine()
      if (ok) m.sent(ref, app.sent.text)
      s.done(ok); await settleDown()
    },
    close() { m.pages.splice(m.pages.indexOf(d), 1) },
  }
}
const two = async () => { timers = []; const m = machine(); return [m, await page(m), await page(m)] }

test('one save for a pause, and the other page follows', async () => {
  const [m, a, b] = await two()
  for (let i = 0; i < 20; i++) {
    a.type('x'.repeat(i + 1))
    await pass(150)
    const copy = JSON.parse(a.store.getItem(a.store.key(0)))
    assert.ok(i + 1 - (copy?.draft.text.length ?? 0) <= 7, 'browser copy more than a second behind continuous typing')
  }
  assert.equal(m.posts, 0)
  await pass(1200)
  assert.deepEqual([m.posts, b.text(), a.copies()], [1, 'x'.repeat(20), 0])
  await pass(5000)
  assert.equal(m.posts, 1)
})

test('a field in use is left alone, both texts are kept, and the button swaps them', async () => {
  const [m, a, b] = await two()
  a.type('start'); a.leave(); await pass(1500)
  b.type('start B'); a.type('start A'); await pass(1500)
  assert.deepEqual([a.text(), b.text()], ['start A', 'start B'])
  a.leave(); b.leave(); await pass(1500)
  assert.deepEqual([a.text(), b.text(), a.other(), b.other()], [m.shown.draft.text, m.shown.draft.text, [m.others[0].draft.text], [m.others[0].draft.text]])
  const [top, under] = [a.text(), a.other()[0]]
  a.swap(); await pass(300)
  assert.deepEqual([a.text(), b.text(), b.other()], [under, under, [top]])
  b.swap(); await pass(300)
  assert.deepEqual([a.text(), b.text()], [top, top])
  a.type(''); a.leave(); await pass(1500)
  assert.deepEqual([a.text(), b.text(), a.other(), b.other()], [under, under, [], []])
})

test('sending clears every page, also when a save was still on its way', async () => {
  const [m, a, b] = await two()
  a.type('hello'); await pass(1500)
  m.lag = 400
  a.type('hello world'); await pass(1100)
  m.lag = 0
  await a.send(); await pass(2000)
  assert.deepEqual([a.text(), b.text(), m.shown.draft.text, a.copies()], ['', '', '', 0])
})

test('a message that was not sent comes back', async () => {
  const [m, a, b] = await two()
  a.type('keep me')
  await a.send(false); await pass(2000)
  assert.deepEqual([a.text(), b.text(), a.copies()], ['keep me', 'keep me', 0])
  const sending = a.send(false, 1500)
  await pass(100); a.type('newer'); await pass(3000); await sending
  a.leave(); await pass(3000)
  assert.deepEqual([a.text(), a.other(), b.text()].flat().sort(), ['keep me', 'newer', a.text()].sort())
})

test('a text typed while a message was refused stays on top until the button is pressed', async () => {
  const [, a] = await two()
  a.type('refused'); await pass(3000)
  const sending = a.send(false, 1500)
  await pass(300); a.type('typed since')
  await pass(1500); await sending
  await pass(1500); a.leave(); await pass(5000)
  assert.deepEqual([a.text(), a.other()], ['typed since', ['refused']])
  a.swap(); await pass(3000)
  assert.deepEqual([a.text(), a.other()], ['refused', ['typed since']])
})

test('the button works right after a message was refused', async () => {
  const [m, a] = await two()
  a.type('refused'); await pass(3000)
  const sending = a.send(false, 1500)
  await pass(300); a.type('typed since')
  m.lag = 40
  await pass(1200); await sending
  a.leave(); a.swap(); await pass(3000)
  assert.deepEqual([a.text(), a.other()], ['refused', ['typed since']])
})

test('nothing is lost in a reload or without a connection', async () => {
  const [m, a, b] = await two()
  m.down = 'off'
  a.type('on the train'); await pass(5000)
  assert.equal(a.copies(), 1)
  a.close()
  const again = await page(m, a.store)
  assert.equal(again.text(), 'on the train')
  m.down = 0; await pass(65000)
  assert.deepEqual([b.text(), again.text(), again.copies()], ['on the train', 'on the train', 0])
  // Closed right after the last key
  again.type('on the train again'); again.hide(); again.close(); await settleDown()
  const third = await page(m, again.store); await pass(1500)
  assert.deepEqual([third.text(), b.text(), third.copies()], ['on the train again', 'on the train again', 0])
})

test('a machine that knows no drafts leaves the text on this device', async () => {
  const [m, a] = await two()
  m.down = 404
  a.type('mine'); await pass(3000); a.close()
  const again = await page(m, a.store); await pass(3000)
  assert.deepEqual([again.text(), again.copies()], ['mine', 1])
})

test('the other text is still offered after a reload', async () => {
  for (const wait of [0, 50, 1500]) {
    const [m, a, b] = await two()
    b.type('from b'); a.type('from a'); await pass(1500); b.leave(); a.leave(); await pass(1500)
    a.type(`${a.text()} and more`); await pass(wait); a.hide(); a.close(); await settleDown()
    const again = await page(m, a.store); await pass(8000)
    assert.deepEqual([again.text(), again.other().length, m.others.length], [m.shown.draft.text, 1, 1], `reloaded after ${wait} ms`)
  }
})
