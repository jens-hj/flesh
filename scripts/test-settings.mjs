#!/usr/bin/env node
// Draws every tab of the settings without a browser and measures its cards: controls at the right end share one edge,
// badges are centred on their label, labels and descriptions keep one distance, and no text runs under a control.
// In the list of machines each kind of badge and button has its own column, on the line of the name.
//   node scripts/test-settings.mjs [surface.wasm]
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { boxes, openPage } from './page.mjs'

const here = file => fileURLToPath(new URL(file, import.meta.url))
const wasm = readFileSync(process.argv[2] ?? here('../apps/web/surface.wasm'))
const snapshot = JSON.parse(readFileSync(here('fixtures/corners.json'), 'utf8'))
snapshot.skills = [{ name: 'proofread', description: 'Checks a page', source: 'project', path: '/tmp/a' }, { name: 'release-notes', description: 'Writes notes', source: 'user', path: '/tmp/b' }]
const server = (id, enabled) => ({ id, enabled, providers: [], url: 'https://mcp.example.test/' + id, command: '', args: [], env: [], headers: [], sensitive_keys: [] })
const TABS = [['Models & Harnesses', 'Models'], ['MCP Servers', 'MCP'], ['Skills & Commands', 'Skills'], ['Appearance & Layout', 'Style'], ['Templates', 'Templates'], ['Flesh', 'Flesh']]
// Desktop, desktop at 150 %, phone, phone at 150 %
const SIZES = [[1500, 3000], [1267, 3000], [390, 4000], [260, 4400]]
const LOOKS = { dark: {}, light: { theme_mode: 'light' }, Business: { no_gore: true } }
const PAD = 12, NEAR = 1

let bad = 0, measured = 0
const right = b => b.x + b.w, middle = b => b.y + b.h / 2
const inside = (a, b) => a.x >= b.x - .5 && a.y >= b.y - .5 && right(a) <= right(b) + .5 && a.y + a.h <= b.y + b.h + .5

for (const [w, h] of SIZES) for (const [look, set] of Object.entries(LOOKS)) for (const permission of ['granted', 'denied', 'default']) {
  const page = await openPage(wasm, w, h)
  if (page.send('flesh_apply_snapshot', { ...snapshot, settings: { ...snapshot.settings, ...set } }) === 0) throw Error('The page refused the test data')
  page.send('flesh_apply_mcp_config', { servers: [server('notes', true), server('calendar', false)], overrides: [] })
  page.send('flesh_apply_attention_prefs', { sound: true, notify: false, permission })
  page.send('flesh_radial_commit', 'glob_settings')
  for (const [long, short] of TABS) {
    const name = w < 780 ? short : long
    if (name === 'Flesh' && set.no_gore) continue // Business has no such tab
    if (permission !== 'granted' && short !== 'Style') continue
    page.press(name)
    const frame = page.draw(), all = boxes(frame), where = `${long}, ${w} px, ${look}, ${permission}`
    const wrong = text => { console.log(`✖ ${where}: ${text}`); bad++ }
    const cards = all.filter(b => Math.abs(b.r[0] - 20) < .1 && b.w > w * .45 && b.h > 50)
    if (!cards.length) wrong('no card was drawn')
    // Segmented controls, and the rows of switches and buttons
    const trays = all.filter(b => Math.abs(b.h - 32) <= 2 && Math.abs(b.r[0] - b.h / 2) < .1 && b.w > 90)
    for (const card of cards) {
      const edge = right(card) - PAD
      for (const c of all.filter(b => b !== card && b.w >= 28 && b.h >= 20 && inside(b, card) && right(b) > edge - 11)) {
        // What lies in a box of its own ends at the padding of that box
        if (all.some(o => o !== card && o !== c && o.i < c.i && inside(c, o) && inside(o, card))) continue
        // Buttons that stand one after another end where they end, and a box may share the centre of the card's corner
        if (all.some(o => o !== c && Math.abs(o.y - c.y) < .6 && Math.abs(o.h - c.h) < .6 && Math.abs(c.x - right(o) - 6) < .6)) continue
        if (Math.abs(card.r[0] - c.r[0] - right(card) + right(c)) <= NEAR) { measured++; continue }
        measured++
        if (Math.abs(right(c) - edge) > NEAR) wrong(`a control at ${Math.round(c.x)},${Math.round(c.y)} ends ${(edge - right(c)).toFixed(1)} px before the others`)
      }
      // The area that shows a text beside a control has to end before it
      for (const t of trays.filter(b => inside(b, card))) for (const r of frame.runs.filter(r => r.text && r.x < t.x - 1 && r.x >= card.x && r.y < t.y + t.h && r.y + r.h > t.y)) {
        const end = r.bounds?.[2] ? r.bounds[0] + r.bounds[2] : Infinity
        measured++
        if (end > t.x + NEAR && r.x + r.w > t.x - (r.text === 'Blocked by browser' ? 12 : 24)) wrong(`"${r.text}" can run under the control beside it`)
      }
    }
    if (short !== 'Style') continue
    const run = text => frame.runs.find(r => r.text === text) ?? wrong(`"${text}" is missing`)
    const label = w < 780 ? 'Notifications' : 'Desktop notifications'
    const [sound, notes, mode, style] = [run('Attention sounds'), run(label), run('Theme mode'), run('Visual style')]
    if (!sound || !notes || !mode || !style) continue
    if (frame.runs.some(r => /localStorage/.test(r.text))) wrong('the card talks about localStorage')
    // The page draws the capitals wider than the toolkit takes them for, so the name needs room to its right
    const now = frame.runs.find(r => /^(FLESH|BUSINESS) (DARK|LIGHT)$/.test(r.text)), tray = trays.find(t => Math.abs(middle(t) - mode.y - mode.h / 2) < 24)
    if (now?.text !== `${look === 'Business' ? 'BUSINESS' : 'FLESH'} ${look === 'light' ? 'LIGHT' : 'DARK'}`) wrong(`shows ${now?.text}`)
    if (w >= 390 && (!now || right(tray) - now.x < now.w + 6)) wrong('the name of the theme sticks out to the right')
    // The first text below a label that starts where it starts
    const below = (a, not = '') => frame.runs.filter(r => r.y > a.y + 4 && Math.abs(r.x - a.x) < 1 && r.text !== not).sort((x, y) => x.y - y.y)[0]
    const gap = (a, not) => below(a, not).y - a.y
    if (w >= 780) {
      const gaps = [sound, notes, mode, style].map(a => gap(a))
      // Two cards may start at different parts of a pixel, the rows of one may not
      if (Math.abs(gaps[0] - gaps[1]) > .6 || Math.abs(gaps[2] - gaps[3]) > .6 || Math.max(...gaps) - Math.min(...gaps) > 1.1) wrong(`labels stand ${gaps.map(g => g.toFixed(1)).join(', ')} px above their descriptions`)
      for (const a of [sound, notes, mode, style]) {
        const t = trays.find(t => Math.abs(middle(t) - (a.y + a.h / 2)) < 24)
        if (!t) { wrong(`no control beside "${a.text}"`); continue }
        const d = below(a), centre = (a.y + d.y + d.h) / 2
        if (Math.abs(middle(t) - centre) > 2) wrong(`the control beside "${a.text}" is ${(middle(t) - centre).toFixed(1)} px off its centre`)
      }
    }
    const word = { granted: 'Allowed', denied: 'Blocked by browser' }[permission], state = word && frame.runs.find(r => r.text === word)
    if (!word && frame.runs.some(r => /^(Allowed|Blocked by browser)$/.test(r.text))) wrong('a badge without an answer of the browser')
    if (word && !state && (w >= 780 || permission === 'denied')) wrong(`"${word}" is missing`)
    const badge = state && all.find(b => b.h < 24 && b.x < state.x && right(b) > state.x + state.w - 1 && Math.abs(middle(b) - state.y - state.h / 2) < 6)
    if (w >= 780 && word && !badge) wrong('no badge')
    if (badge) {
      const off = middle(badge) - (notes.y + notes.h / 2), space = badge.x - notes.x - notes.w
      if (Math.abs(off) > NEAR) wrong(`the badge is ${off.toFixed(1)} px off the centre of its label`)
      if (space < 0 || space > 40) wrong(`the badge stands ${space.toFixed(1)} px after its label`)
    }
  }
  page.close()
}

// The list of machines: this device, one in standby, one that updates, one offline, one built from source
const machine = (i, hostname, more) => ({ machine_id: 'node-' + i, hostname, endpoint: `https://${hostname}.example.test:8787`, fingerprint: '0123456789abcdef', pubkey_b64: '', os_arch: 'linux / x86_64',
  transport: 'Tailscale / WG', status: 'standby', version: '0.3.1', install: 'managed', available_agents: ['Claude Code', 'Codex'], projects_ready: true, is_local: false, links_out: 0, ...more })
const update = (phase, note, available = false) => ({ update: { target: '0.3.3', phase, note, available } })
const plain = [machine(0, 'desk', { transport: 'This device', status: 'in_use', is_local: true }), machine(1, 'attic'), machine(2, 'studio', update('updating', 'Updating to v0.3.3…')), machine(3, 'basement', { status: 'offline', version: '', available_agents: [] })]
const mixed = [...plain, machine(4, 'workshop', { transport: 'HTTPS Mesh', install: 'source' }), machine(5, 'library', update('waiting', 'Updates when its agents are done')), machine(6, 'cellar', update('failed', 'Restarted with v0.3.1', true)), machine(7, 'loft', update('ready', '', true))]
const KINDS = { version: /^(v0\.3\.1.*|unknown)$/, connection: /^(Tailscale \/.*|This device|HTTPS Mesh)$/, status: /^(In use|Standby|Offline)$/, Revoke: /^Revoke$/, Ping: /^Ping$/, Use: /^Use$/, Configure: /^Configure$/ }
for (const [w, h] of [[1920, 2400], ...SIZES]) for (const [look, set] of Object.entries(LOOKS)) for (const [what, peers] of Object.entries({ plain, mixed })) {
  const page = await openPage(wasm, w, h), where = `machines, ${what}, ${w} px, ${look}`
  const wrong = text => { console.log(`✖ ${where}: ${text}`); bad++ }
  page.send('flesh_apply_snapshot', { ...snapshot, settings: { ...snapshot.settings, ...set } })
  const { machine_id, hostname, endpoint, fingerprint, pubkey_b64 } = plain[0]
  page.send('flesh_apply_mesh_snapshot', { local: { machine_id, hostname, endpoint, fingerprint, pubkey_b64 }, local_enabled: true, active_machine_id: machine_id, peers, links: [], active_invite_uri: '', active_invite_expires_in_s: 0 })
  page.send('flesh_radial_commit', 'glob_settings')
  const tab = page.draw().runs.find(r => r.text === (w < 780 ? 'Mesh' : 'Environments'))
  if (!tab) { wrong('no tab for the machines'); continue }
  page.tap(tab.x + tab.w / 2, tab.y + tab.h / 2)
  const list = page.draw().runs.find(r => r.text === 'List')
  if (list) page.tap(list.x + list.w / 2, list.y + list.h / 2)
  const frame = page.draw(), all = boxes(frame), places = {}
  for (const p of peers) {
    const name = frame.runs.filter(r => r.text === p.hostname).at(-1)
    const row = name && all.filter(b => b.w > 150 && b.x <= name.x && right(b) >= name.x + name.w && b.y <= name.y && b.y + b.h >= name.y + name.h).at(-1)
    if (!row) { wrong(`no row for ${p.hostname}`); continue }
    const own = frame.runs.filter(r => r.x >= row.x && r.y >= row.y && r.y + r.h <= row.y + row.h)
    if (!own.some(r => r.text.split(' · ').includes(p.transport))) wrong(`"${p.transport}" of ${p.hostname} is cut off`)
    if (w >= 780 && !own.some(r => r.text.includes('0123456789abcdef'))) wrong(`the address of ${p.hostname} is cut off`)
    const boxed = []
    for (const [kind, like] of Object.entries(KINDS)) {
      const text = own.find(r => like.test(r.text)), b = text && all.filter(b => b !== row && b.h < 50 && b.x <= text.x + 1 && right(b) >= text.x + text.w - 1 && b.y <= text.y + 1 && b.y + b.h >= text.y + text.h - 1 && inside(b, row)).at(-1)
      if (!b) continue // text without a box, or nothing of the kind
      boxed.push([kind, b]); measured++
      ;(places[kind] ??= []).push([p.hostname, b])
      // All on the line of the name while there is room for it
      if (w >= 1267 && what === 'plain' && Math.abs(middle(b) - name.y - name.h / 2) > 1.5) wrong(`${kind} of ${p.hostname} is ${(middle(b) - name.y - name.h / 2).toFixed(1)} px off the line of the name`)
    }
    if (!boxed.some(([kind]) => kind === 'Configure')) wrong(`${p.hostname} has no "Configure"`)
    for (const [i, [a, x]] of boxed.entries()) for (const [b, y] of boxed.slice(0, i)) if (Math.min(right(x), right(y)) - Math.max(x.x, y.x) > .5 && Math.min(x.y + x.h, y.y + y.h) - Math.max(x.y, y.y) > .5) wrong(`${a} lies on ${b}`)
  }
  for (const [kind, found] of Object.entries(places)) {
    if (kind === 'version' && w < 780) continue // stands alone on its line there
    const [, first] = found[0]
    // Two by two in the narrowest window, where one button fills the line
    for (const [host, b] of found) if (Math.abs(right(b) - right(first)) > NEAR || (w >= 300 && Math.abs(b.x - first.x) > NEAR)) wrong(`${kind} of ${host} stands ${(b.x - first.x).toFixed(1)} px beside the one of ${found[0][0]}`)
  }
  page.close()
}
if (measured < 200) { console.log(`✖ only ${measured} places were measured, the test data does not work`); bad++ }
console.log(bad ? `${bad} faults in the settings` : `ok: ${measured} places in the settings line up`)
process.exit(bad ? 1 : 0)
