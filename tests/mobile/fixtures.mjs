import workspace from './fixtures/workspace.json' with { type: 'json' }

export const projects = {
  ...workspace,
  projects: [...workspace.projects, ...Array.from({ length: 14 }, (_, i) => ({
    id: 'p' + (i + 3), name: 'Project ' + (i + 3), path: '/p' + (i + 3), stack: 'Rust',
  }))],
}

export const prompt = {
  ...workspace,
  user_prompts: [{
    id: 'ask', kind: 'question', blocking: true, title: 'Choose a plan',
    questions: [1, 2, 3].map(i => ({
      id: 'q' + i, header: 'Step ' + i, question: 'Which option should we use?',
      options: [1, 2, 3, 4].map(j => ({ label: `Choice ${i}.${j}`, description: 'Choose this option' })),
    })),
  }],
}

// Populate both the local-only and linked-machine Settings scope bars.
export function mesh(count) {
  const peers = Array.from({ length: count }, (_, i) => ({
    machine_id: 'node-' + i, hostname: ['Desktop', 'Laptop', 'Studio'][i],
    endpoint: 'https://node-' + i + '.invalid', fingerprint: 'demo' + i, pubkey_b64: '',
    transport: 'LAN', status: i ? 'standby' : 'in_use', is_local: !i,
  }))
  const { machine_id, hostname, endpoint, fingerprint, pubkey_b64 } = peers[0]
  return {
    local: { machine_id, hostname, endpoint, fingerprint, pubkey_b64 },
    local_enabled: true, active_machine_id: machine_id, peers, links: [],
    active_invite_uri: '', active_invite_expires_in_s: 0,
  }
}
