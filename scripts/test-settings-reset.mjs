// node scripts/test-settings-reset.mjs <surface.wasm> [new-daemon [0.3.2-daemon]]
// The same headless WASM page runs against fixtures or private, loopback-only homes.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { openPage, MESH } from './page.mjs'
import { openRig } from './drafts-rig.mjs'

const [surface, binary, legacy] = process.argv.slice(2)
const wasm = readFileSync(surface)
const demo = JSON.parse(readFileSync(new URL('fixtures/corners.json', import.meta.url)))
const chosen = { permission_mode: 'full-access', interaction_mode: 'default', runtime_mode: 'full-access',
  agent_memory_gb: 12, ui_scale_pct: 145, blood_seep_speed_pct: 78, usage_show_remaining: true }
const extra = { id: 'example', label: 'Example', enabled: false, custom: true }
const seeded = s => ({ ...s, ...chosen, claude_models: [...s.claude_models, extra] })
const pageEdit = async (snapshot, old = false) => {
  const page = await openPage(wasm, 1250, 900)
  const pop = () => JSON.parse(page.read('flesh_pop_outbound') || 'null')
  try {
    page.press('Usage')
    assert.equal(pop()?.endpoint, '/api/usage/refresh')
    page.press('% used')
    page.draw()
    assert.equal(pop()?.endpoint, undefined, 'cannot save placeholder settings')
    assert.equal(page.send('flesh_apply_snapshot', '{'), 0)
    assert.equal(page.send('flesh_apply_snapshot', { ...snapshot, settings: {} }), 0)
    assert.equal(pop(), null)
    assert.equal(page.send('flesh_apply_snapshot', snapshot), 1)
    const rpc = pop()
    assert.equal(rpc?.endpoint, '/api/settings')
    const patch = JSON.parse(rpc.body_json)
    assert.deepEqual(patch, old ? { ...snapshot.settings, usage_show_remaining: false } : { usage_show_remaining: false })
    assert.equal(pop(), null)
    return patch
  } finally { page.close() }
}

const fixture = { ...demo, settings_patches: true, settings: seeded(demo.settings) }
await pageEdit(fixture)
await pageEdit({ ...demo, settings: { ...fixture.settings, show_event_logs: false } }, true)
console.log('ok  early Usage change waits for settings and sends only the selected value')
const notices = []
const compact = text => text.replace(/\s/g, '')
const bad = '/home/example/.config/flesh/project-configs.json'
for (const w of [1250, 390, 260]) {
  const page = await openPage(wasm, w, 900)
  const snap = extra => assert.equal(page.send('flesh_apply_snapshot', { ...fixture, ...extra }), 1)
  const check = (view, words) => {
    const runs = page.draw().runs.filter(r => r.x >= -1 && r.x + r.w <= w + 1 && r.y >= 0 && r.y + r.h <= 900)
    const text = compact(runs.map(r => r.text).join(''))
    for (const word of words) if (!text.includes(compact(word))) notices.push([w, view, word])
  }
  try {
    snap({})
    const peers = ['laptop', 'tablet', 'studio'].map(hostname => ({
      ...MESH.local, machine_id: hostname + '-id', hostname, transport: 'Direct Peer', status: 'standby'
    }))
    assert.equal(page.send('flesh_apply_mesh_snapshot', { ...MESH, peers }), 1)
    const absent = (view, word) => {
      if (compact(page.draw().runs.map(r => r.text).join('')).includes(compact(word))) notices.push([w, view, 'unexpected ' + word])
    }
    const save = (patch, failed, target = '') => {
      const endpoint = target ? '/api/mesh/settings/push' : '/api/settings'
      const body_json = JSON.stringify(target ? {
        target_machine_id: target, settings_json: patch ? JSON.stringify(patch) : '',
        from_cluster: !patch, reset_to_cluster: !patch && target !== 'all'
      } : patch)
      const reply = target ? { ok: !failed.length, target_machine_id: target, failed_peers: failed } : { settings_failed_peers: failed }
      assert.equal(page.send('flesh_settings_saved', { endpoint, body_json, ...reply }), 1)
      if (target) page.send('flesh_apply_settings_push', reply)
      else snap(reply)
    }
    const sync = (field, failed_peers) => page.send('flesh_apply_sync_field', { ok: true, field, failed_peers })
    save({ blood_seep_speed_pct: 25 }, ['laptop'])
    save({ no_gore: true }, ['tablet'], 'tablet-id')
    sync('body_font', ['studio'])
    absent('appearance', 'laptop')
    absent('appearance', 'tablet')
    absent('appearance', 'studio')
    save({ runtime_mode: 'supervised' }, ['laptop'])
    check('local failure', ['laptop did not take the change'])
    assert.equal(page.send('flesh_apply_mesh_snapshot', { ...MESH, peers, active_machine_id: 'studio-id' }), 1)
    save({ runtime_mode: 'supervised' }, [])
    check('proxied save', ['laptop did not take the change'])
    sync('permission_mode', ['tablet'])
    save({ agent_memory_gb: 12 }, ['studio'], 'studio-id')
    save({ interaction_mode: 'plan' }, ['desk'])
    save({ permission_mode: 'plan' }, ['phone'])
    save(null, ['cabin'], 'cabin-id')
    save(null, ['office'], 'all')
    const missed = ['laptop', 'tablet', 'studio', 'desk', 'phone', 'cabin', 'office']
    check('all protected routes', missed)
    snap({})
    save({ no_gore: false }, [])
    save({ interaction_mode: 'default', runtime_mode: 'auto', agent_memory_gb: 8 }, [])
    sync('permission_mode', [])
    save({ agent_memory_gb: 8 }, [], 'studio-id')
    save(null, [], 'cabin-id')
    save(null, [], 'all')
    check('later successes', [...missed, 'did not take the change', 'until reload'])
    sync('permission_mode', ['laptop', 'laptop'])
    assert.equal(compact(page.draw().runs.map(r => r.text).join('')).split('laptop').length, 2)
    sync('agent_memory_gb', [' '.repeat(40) + 'voyager', '\u00a0\u00ad\u034f\u2800', 'a' + '\u0301'.repeat(38)])
    check('trim before counting', ['voyager', 'A machine'])
    absent('stacked accents', '\u0301'.repeat(3))
    sync('agent_memory_gb', ['x'.repeat(38) + '🇩🇰', 'y'.repeat(38) + '👍🏽', '👨‍👩‍👧‍👦'])
    absent('partial flag', '🇩')
    absent('partial tone', '👍')
    check('joined emoji', ['👨‍👩‍👧‍👦'])
    const hostile = 'lab\r\n\t\x7f\x85\u061c\u200e\u2028\u2029\u202e\u2066\u2069' + '\n'.repeat(60) + '界'.repeat(3000)
    sync('agent_memory_gb', [hostile, '\n\u202e\t '])
    check('clean name', ['lab界', 'A machine', 'did not take the change'])
    const drawn = page.draw().runs.map(r => r.text).join('')
    if (/[\x7f\x85\u061c\u200e\u2028\u2029\u202e\u2066\u2069]/u.test(drawn) || drawn.split('界').length > 41) notices.push([w, 'unsafe name'])
    snap({ settings_blocked: true, settings_bad_files: [bad] })
    for (const view of ['workspace', 'glob_settings', 'glob_usage']) {
      if (view !== 'workspace') page.send('flesh_radial_commit', view)
      check(view, [bad, 'move', 'defaults', 'good copy', 'flesh daemon restart'])
    }
  } finally { page.close() }
}
assert.deepEqual(notices, [])
console.log('ok  protected settings only, warnings survive switches and retries, safe names at 1250, 390 and 260 px')
console.log('ok  settings warnings in workspace, Settings and Usage at 1250, 390 and 260 px')

if (binary) {
  const rig = await openRig({ daemon: resolve(binary), web: resolve('apps/web'), browser: false })
  try {
    const port = 35000 + process.pid % 16000
    const a = await rig.machine('desk', port)
    const workspace = m => m.api('/api/workspace')
    const settings = async m => (await workspace(m)).settings
    const post = (m, patch) => m.api('/api/settings', patch)
    const path = join(a.home, '.config/flesh/settings.json')
    const disk = () => JSON.parse(readFileSync(path))
    const initial = await settings(a)
    const saved = seeded(initial)
    assert.equal((await post(a, { ...chosen, claude_models: saved.claude_models })).status_code, 200)
    assert.deepEqual(disk(), saved)
    const change = await pageEdit(await workspace(a))
    const expected = { ...saved, usage_show_remaining: false }
    assert.equal((await post(a, change)).status_code, 200)
    assert.deepEqual(disk(), expected)
    assert.deepEqual(await settings(a), expected)
    const again = await openPage(wasm, 1250, 900)
    try {
      assert.equal(again.send('flesh_apply_snapshot', await workspace(a)), 1)
      again.press('Usage')
      again.read('flesh_pop_outbound')
      again.press('% left')
      again.draw()
      const edit = JSON.parse(again.read('flesh_pop_outbound'))
      assert.deepEqual(JSON.parse(edit.body_json), { usage_show_remaining: true })
    } finally { again.close() }
    console.log('ok  real daemon preserves all other settings on disk and page reload')
    for (const bad of [{}, { runtime_mode: 'invalid', agent_memory_gb: 3 }, { no_gore: 'true' }]) {
      assert.equal((await post(a, bad)).status_code, 400)
      assert.deepEqual(disk(), expected)
    }
    const project_id = (await workspace(a)).projects[0].id
    const override = settings => a.api('/api/projects/settings-override', { project_id, settings })
    assert.equal((await override({ agent_memory_gb: 11 })).status_code, 200)
    assert.equal((await override({ agent_memory_gb: -1, no_gore: true })).status_code, 400)
    assert.equal((await override({ usage_show_remaining: true })).status_code, 200)
    const project = (await workspace(a)).project_configs.find(c => c.project_id === project_id)
    assert.deepEqual(project.settings_override, { ...saved, agent_memory_gb: 11 })
    assert.equal((await override(null)).status_code, 200)
    await Promise.all([post(a, { agent_memory_gb: 9 }), post(a, { show_event_logs: true })])
    assert.deepEqual(disk(), { ...expected, agent_memory_gb: 9, show_event_logs: true })
    await post(a, { ...initial, no_gore: true })
    assert.equal(disk().permission_mode, 'full-access')
    assert.equal(disk().agent_memory_gb, 9)
    assert.equal(disk().no_gore, true)
    await post(a, { permission_mode: 'plan' })
    await post(a, saved)
    assert.equal(disk().permission_mode, 'plan')
    const history = JSON.parse(readFileSync(join(a.home, '.config/flesh/agent-changes.json'))).changes
    assert.deepEqual(history.filter(c => c.action === 'settings.access').map(c => c.detail),
      ['Plan (supervised) -> full-access', 'full-access -> Plan (full-access)'])
    console.log('ok  invalid edits, concurrent updates, old window writes and access history')
    const pair = async b => {
      const invite = await b.api('/api/mesh/invite', {})
      assert.equal((await a.api('/api/mesh/join', { uri: invite.active_invite_uri })).status_code, 200)
      const from_id = (await a.api('/api/mesh/status')).local.machine_id
      const to_id = (await b.api('/api/mesh/status')).local.machine_id
      for (const m of [a, b]) for (const link of [{ from_id, to_id }, { from_id: to_id, to_id: from_id }]) {
        await m.api('/api/mesh/link', { ...link, access: 'Full access' })
      }
      await a.api('/api/mesh/check', { machine_id: to_id })
      await b.api('/api/mesh/check', { machine_id: from_id })
      return to_id
    }
    const current = await rig.machine('current', port + 2, 'gamma')
    const source = await settings(a)
    const target = await settings(current)
    await post(current, { permission_mode: 'full-access', agent_memory_gb: 14, body_font: 'inter' })
    await post(current, { claude_models: [], codex_models: [...target.codex_models, extra] })
    const other = await pair(current)
    const push = await a.api('/api/mesh/settings/push', { target_machine_id: other, from_cluster: true, settings_json: '', reset_to_cluster: true })
    assert.equal(push.ok, true)
    const applied = await settings(current)
    for (const k of ['permission_mode','interaction_mode','runtime_mode','agent_memory_gb','body_font','claude_models','codex_models']) {
      assert.deepEqual(applied[k], source[k], k)
    }
    const reached = await post(a, { show_event_logs: false })
    assert.deepEqual(reached.settings_failed_peers, [])
    const hostname = (await current.api('/api/mesh/status')).local.hostname
    await current.stop()
    const missed = await post(a, { show_event_logs: true })
    assert.deepEqual(missed.settings_failed_peers, [hostname])
    assert.deepEqual((await workspace(a)).settings_failed_peers, [])
    console.log('ok  marked cluster reset and offline warning only on the affected save')
    if (legacy) {
      const b = await rig.machine('older', port + 1, 'beta', '', { binary: resolve(legacy) })
      const before = seeded(await settings(b))
      await post(b, before)
      await pageEdit(await workspace(b), true)
      const to_id = await pair(b)
      const prior = await settings(b)
      await post(a, { blood_fade_reach_pct: 37 })
      assert.deepEqual(await settings(b), { ...prior, blood_fade_reach_pct: 37 })
      const local = await settings(a)
      await post(b, { ...await settings(b), blood_fade_reach_pct: 51, agent_memory_gb: 19, permission_mode: 'full-access', runtime_mode: 'full-access', interaction_mode: 'default' })
      const after = await settings(a)
      assert.equal(after.blood_fade_reach_pct, 51)
      for (const k of ['permission_mode','interaction_mode','runtime_mode','agent_memory_gb','ui_scale_pct']) assert.equal(after[k], local[k])
      const sync = await a.api('/api/mesh/settings/push', { target_machine_id: to_id, from_cluster: true, settings_json: '', reset_to_cluster: true })
      assert.equal(sync.ok, true)
      const reset = await settings(b)
      for (const k of ['permission_mode','interaction_mode','runtime_mode','agent_memory_gb']) assert.equal(reset[k], after[k])
      assert.equal(reset.ui_scale_pct, before.ui_scale_pct)
      console.log('ok  settings between current and v0.3.2 in both directions and deliberate cluster reset')
      await b.stop()
    }
    await a.stop()
    writeFileSync(path, '{"bad":')
    await a.start()
    assert.equal((await workspace(a)).settings_blocked, true)
    assert.equal((await settings(a)).permission_mode, 'plan')
    assert.equal((await post(a, chosen)).status_code, 400)
    await a.api('/api/models/refresh', {})
    assert.equal(readFileSync(path, 'utf8'), '{"bad":')
    console.log('ok  damaged settings survive startup, rejected save and model refresh')
  } finally { await rig.stop() }
}
