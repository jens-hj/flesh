// A mix of local, connected and offline machines. No live peers or network requests.
export function machines(count = 9, linked = true) {
  const peers = Array.from({ length: count }, (_, i) => ({
    machine_id: 'node-' + i, hostname: 'Machine-' + i + '-Northwest-' + 'W'.repeat(48),
    endpoint: 'https://node-' + i + '-' + 'remote'.repeat(8) + '.invalid:8989',
    fingerprint: '0123456789abcdef'.repeat(4), pubkey_b64: '', os_arch: 'macOS / arm64',
    transport: i ? 'Tailscale' : 'LAN', status: !i ? 'in_use' : i % 2 ? 'offline' : 'standby',
    version: i ? '0.1.1' : '0.1.2', available_agents: ['Claude Code', 'Codex', 'OpenCode', 'Antigravity'],
    projects_ready: i === 2, is_local: !i, links_out: linked && i % 2 === 0 && i < count - 2 ? 1 : 0,
  }))
  const links = peers.filter(p => p.links_out).map((p, i) => ({
    from_id: p.machine_id, to_id: peers[2*i+2].machine_id,
    active: true, transport: 'Tailscale', access: 'Supervised',
  }))
  const { machine_id, hostname, endpoint, fingerprint, pubkey_b64 } = peers[0]
  return { local: { machine_id, hostname, endpoint, fingerprint, pubkey_b64 },
    local_enabled: true, active_machine_id: machine_id, peers, links,
    active_invite_uri: '', active_invite_expires_in_s: 0 }
}

/** What `machines` do: one agent or thread in each state. */
export function liveWork() {
  const project = 'Project ' + 'Northern station '.repeat(7)
  const job = ([status, phase = ''], i) => ({ id: 'w' + i, title: 'Job ' + i + ' ' + 'with a long title '.repeat(5), status, phase, harness_id: 'claude', harness_label: 'Claude Code',
    model_id: 'claude-opus-5-6', model_label: 'Opus 5.6', project_id: 'alpha', project_name: project, count: 1 })
  const jobs = [['agents_working'], ['queued'], ['running', 'Editing files'], ['waiting'], ['failed'], ['idle']].map(job)
  const machine = (i, state, workloads) => ({ machine_id: 'node-' + i, hostname: 'Machine-' + i + '-Northwest', form: 'laptop', state, is_local: !i, host: {}, locks: [], workloads })
  return { generated_ms: 1800000000000, machines: [machine(0, 'online', jobs), machine(1, 'offline', [])] }
}

export function openFleet(page, snapshot, mesh = machines()) {
  const name = 'Project ' + 'Northern station '.repeat(7)
  const projects = snapshot.projects.map(p => ({ ...p, name }))
  page.motion(false)
  page.send('flesh_apply_snapshot', { ...snapshot, project_name: name, projects })
  if (!page.send('flesh_apply_mesh_snapshot', mesh)) throw Error('Mesh fixture rejected')
  page.press('Environments & Fleet')
}

export function switchTab(page, tab) {
  const r = page.draw().runs.find(r => r.text === tab)
  if (!r) throw Error('Missing Fleet tab ' + tab)
  page.tap(r.x + r.w / 2, r.y + r.h / 2)
  return page.draw()
}

// A mixed mesh, including a long name and a result for each stage of an update.
export function updateMachines() {
  const mesh = machines()
  const phases = [
    ['blocked', 'Own build · update from source'], ['blocked', 'Offline'], ['ready', ''],
    ['waiting', 'Updates when its agents are done'], ['failed', 'Restarted with v0.2.0'],
    ['queued', 'Waiting to update'], ['updating', 'Updating to v0.2.1…'],
    ['restarting', 'Restarting…'], ['done', 'Updated to v0.2.1'],
  ]
  mesh.peers.forEach((p, i) => {
    const [phase, note] = phases[i]
    if (i > 1) p.status = 'standby'
    if (i > 0) p.hostname = i === 2 ? 'desk-01' : 'node-' + i
    p.version = i === 8 ? '0.2.1' : '0.2.0'
    p.install = i ? 'managed' : 'source'
    p.update = { target: '0.2.1', phase, note, available: ['ready', 'failed'].includes(phase) }
  })
  return mesh
}
