// node scripts/test-device-settings.mjs daemon web [0.2.0-daemon 0.2.0-web]
// Browser profiles use the same origin. All servers, projects and data are disposable.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { openPage } from './page.mjs'
import { openRig, until, sleep } from './drafts-rig.mjs'

const [daemon, web, oldDaemon, oldWeb] = process.argv.slice(2).map(p => resolve(p))
const port = 19724
const rig = await openRig({ daemon, web, port })
let checked = 0
const check = (ok, name) => { assert.ok(ok, name); console.log('ok', ++checked, name) }
const settings = async m => (await m.api('/api/workspace')).settings
async function seed(m, ui_scale_pct, theme_mode) {
  const r = await m.api('/api/settings', { ...await settings(m), ui_scale_pct, theme_mode })
  assert.equal(r.status_code, 200)
}
// 0.2 used a transform on the accessibility layer. The new page uses CSS lengths.
const display = d => d.js(`(() => {
  const scale = getComputedStyle(document.documentElement).getPropertyValue('--ui-scale')
  const legacy = document.querySelector('#access')?.style.transform.match(/[0-9.]+/)?.[0]
  return [Math.round(Number(scale || legacy || 1) * 100), document.documentElement.dataset.theme].join('/')
})()`)
async function shows(d, value, name) {
  const ok = await until(async () => await display(d) === value, 6000)
  check(ok, name + ' (' + await display(d) + ')')
}
async function control(m, args) {
  const r = await m.api('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'flesh_control', arguments: { action: 'settings.update', args } } })
  check(r.result && !r.result.isError, 'settings.update accepted')
}
async function paired(here, there) {
  const { active_invite_uri: uri } = await there.api('/api/mesh/invite', {})
  assert.ok(uri)
  assert.equal((await here.api('/api/mesh/join', { uri })).status_code, 200)
  const away = (await there.api('/api/mesh/status')).local.machine_id
  const home = (await here.api('/api/mesh/status')).local.machine_id
  await there.api('/api/mesh/link', { from_id: home, to_id: away, access: 'Full access' })
  await here.api('/api/mesh/check', { machine_id: away })
  check((await settings(here)).ui_scale_pct === 150, 'pairing preserves local scale')
  const sync = await here.api('/api/mesh/settings/push', { target_machine_id: 'all', reset_to_cluster: true,
    settings_json: JSON.stringify({ ...await settings(here), ui_scale_pct: 85, theme_mode: 'dark', no_gore: true }) })
  const a = await settings(here), b = await settings(there)
  check(sync.ok && sync.synced_peers > 0 && b.no_gore, 'sync all shares Business mode')
  check(a.ui_scale_pct === 150 && a.theme_mode === 'light' && b.ui_scale_pct === 115 && b.theme_mode === 'dark', 'sync all keeps both display defaults')
}
try {
  const m = await rig.machine('desk', port, 'alpha', '', oldDaemon ? { binary: oldDaemon } : {})
  await seed(m, 150, 'light')
  if (oldDaemon) {
    const phone = await rig.device(m, { width: 400 })
    await shows(phone, '100/light', 'new phone on 0.2.0 daemon')
    await phone.call('Page.close')
    await m.stop()
    await m.start()
    check((await settings(m)).ui_scale_pct === 150, '0.2.0 database survives daemon upgrade')
  }
  for (const width of [400, 1300]) {
    const page = await openPage(readFileSync(resolve(web, 'surface.wasm')), width, 2400)
    page.send('flesh_apply_snapshot', await m.api('/api/workspace'))
    page.press('Settings')
    page.press(width < 780 ? 'Style' : 'Appearance & Layout')
    check(page.draw().runs.filter(r => r.text === 'This device only').length === 2, 'two local labels at ' + width)
    page.close()
  }
  const desk = await rig.device(m, { width: 1800, height: 1900 })
  const phone = await rig.device(m, { width: 400 })
  await shows(desk, '150/light', 'desktop starts from the daemon')
  await shows(phone, '100/light', 'narrow phone starts at 100%')
  await desk.press('^Settings')
  await desk.press('Appearance & Layout')
  await desk.press('^Dark')
  await desk.press('125% Large')
  await shows(desk, '125/dark', 'both settings changed in the app')
  await shows(phone, '100/light', 'phone unaffected')
  await desk.open()
  await shows(desk, '125/dark', 'choices survive reload')
  const unchanged = await settings(m)
  check(unchanged.ui_scale_pct === 150 && unchanged.theme_mode === 'light', 'desktop did not write shared settings')
  await phone.call('Page.bringToFront')
  await phone.js("window.dispatchEvent(new Event('focus'))")
  await sleep(250)
  await control(m, { theme_mode: 'dark', ui_scale_pct: 90 })
  await shows(phone, '90/dark', 'agent changes the focused phone')
  await shows(desk, '125/dark', 'agent leaves desktop alone')
  await phone.open()
  await shows(phone, '90/dark', 'agent changes survive reload')
  await seed(m, 150, 'light')
  await shows(phone, '90/dark', 'legacy settings save leaves the phone alone')
  await desk.call('Page.close')
  await phone.call('Page.close')
  if (oldWeb) {
    await m.stop()
    await m.start({ assets: oldWeb })
    const old = await rig.device(m)
    await shows(old, '150/light', '0.2.0 page reads a new daemon')
    check(await old.js("!window.__fleshWasm.exports.flesh_set_device"), 'old page really used its own WASM')
    await old.call('Page.close')
    await m.stop()
    await m.start()
  }
  const peer = await rig.machine('studio', port + 1)
  await seed(peer, 115, 'dark')
  await paired(m, peer)
  if (oldDaemon) {
    const legacy = await rig.machine('library', port + 2, 'alpha', '', { binary: oldDaemon })
    await seed(legacy, 115, 'dark')
    await paired(m, legacy)
  }
  console.log(checked, 'device checks passed')
} finally { await rig.stop() }
