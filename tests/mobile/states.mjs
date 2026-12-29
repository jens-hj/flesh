import { mesh, projects, prompt } from './fixtures.mjs'
import workspace from './fixtures/workspace.json' with { type: 'json' }
import { center } from './driver.mjs'
import { ROLE } from '../../apps/web/ui-web/abi.js'

const SEARCH = /^Search (harnesses and )?models/

export const viewports = [
  [375, 667, 'iPhone SE'], [390, 844, 'iPhone 15 Pro'], [412, 915, 'Pixel 8'],
  [844, 390, 'landscape'], [390, 480, 'keyboard'], [260, 563, '150% scale', 1.5],
]

const tabs = [
  [/^(Mesh|Environments \d+)/, /This device/],
  [/^Models/, /Harnesses/],
  [/^Skills/, /Commands & A2UI/],
  [/^(Style|Appearance)/, /Interface Scale/],
  [/^Flesh$/, /Seepage/],
]

// Each checkpoint verifies the destination, so a failed tap cannot silently test home twice.
export function walk(d, check) {
  d.apply(workspace)
  check('workspace', ['Run Tests', 'Edit Workspace', 'Attach files', /^Send/, 'Open menu'])
  d.apply(projects)
  const drawer = d.find('Open menu')
  if (drawer) d.tap('Open menu')
  check('drawer', ['Search projects...', 'Usage', 'Environments & Fleet', 'Settings', 'Close menu'], {
    list: projects.projects.map(p => p.name + ','), x: drawer ? d.width / 2 : 100,
  })
  if (drawer) d.tap('Close menu')
  d.apply(prompt)
  check('prompt', ['Submit', 'Dismiss'], {
    list: prompt.user_prompts[0].questions.flatMap(q => q.options.map(o => o.label)),
    x: drawer ? d.width / 2 : d.width * 0.7,
  })
  d.apply(workspace)
  d.tap('Usage')
  check('usage', ['Close usage', 'Tokens', 'Limits'])
  d.tap('Close usage')
  d.tap('Edit Workspace')
  const heading = d.frame.runs.find(r => r.text === 'Sample workspace')
  if (heading) d.tapAt(heading.x + 12, heading.y + 8)
  check('edit', ['Done', 'Lock hdr', 'Like hdr', 'Change hdr', 'Remove hdr'])
  d.tap('Done')
  d.apply(mesh(1), 'flesh_apply_mesh_snapshot')
  d.tap('Settings')
  for (const [i, [tab, title]] of tabs.entries()) {
    d.tap(tab)
    for (let k = 0; i === 3 && k < 60 && !d.find(/^100%( Default)?$/); k++) d.scroll(d.width * 0.75, d.height - 60, -100)
    check('settings-' + i, [tab, /^Back/], { title })
    if (i >= 3) {
      // Canvas sliders are input groups, not ABI buttons. Probe a down + cancel
      // at a non-default value and compare visible values and outbound messages.
      const sliders = d.frame.controls.filter(c => c.role === ROLE.group && c.rect[2] > 150 && c.rect[3] === 28)
      if (sliders.length < (i === 3 ? 1 : 2)) check.issue('missing', 'slider')
      for (const c of sliders) {
        const [x, y] = center(c)
        const caption = d.frame.runs.find(r => Math.abs(r.x - c.rect[0]) < 1 && Math.abs(r.y - y + 36) < 5)
        const text = () => d.frame.runs.map(r => r.text).join('\n')
        const before = text()
        d.drain()
        d.cancelAt(x, y)
        if (d.drain() || text() !== before) check.issue('swipe-safe', caption?.text || 'slider')
      }
    }
  }
  d.apply(mesh(3), 'flesh_apply_mesh_snapshot')
  for (const [i, [tab, title]] of tabs.entries()) {
    d.tap(tab)
    check('linked-settings-' + i, [tab, /^Back/], { title })
    if (i && d.find('All Machines') && !d.find('Studio')) check.issue('scope', 'Studio')
  }
  d.tap(/^Back/)
  d.tap(/^Codex.* Plan/)
  check('picker', [SEARCH, 'Claude Code', 'Codex', /^★/, /^Opus/])
  for (const [provider, tab, model] of [
    ['claude', 'Claude Code', /^Sonnet/], ['codex', 'Codex', /^GPT-6-Luna/],
    ['antigravity', /^(AGY|Antigravity)$/, /^Gemini 4 Neon/],
    ['opencode', /^(OC|OpenCode)$/, /^DeepSeek/], ['shell', /^(Sh|Shell)$/, /^POSIX sh/],
  ]) {
    d.tap(tab)
    // The picker leaves the tabs of the page free, so a low window shows its last models after a swipe
    const low = !d.find(model)
    if (low) d.scroll(d.width / 2, d.height / 2, -120)
    check('picker-' + provider, low ? [SEARCH, model] : [SEARCH, tab, model])
    if (low) d.scroll(d.width / 2, d.height / 2, 1500)
  }
}
