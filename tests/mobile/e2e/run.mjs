import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
if (!existsSync('node_modules/@playwright/test')) {
  console.log('SKIP Layer 2. Run cd tests/mobile && npm ci && npx playwright install chromium webkit')
  process.exit(0)
}
const { chromium, webkit } = require('@playwright/test')
const args = [require.resolve('@playwright/test/cli'), 'test', '--config=e2e/playwright.config.mjs']
const update = !!process.env.FLESH_UPDATE_SCREENSHOTS
if (update) args.push('--update-snapshots')
let found = false
for (const browser of [chromium, webkit]) {
  const name = browser.name()
  const binary = process.env[`PLAYWRIGHT_${name.toUpperCase()}_EXECUTABLE_PATH`] || browser.executablePath()
  if (!existsSync(binary)) {
    console.log(`SKIP ${name}. Run cd tests/mobile && npx playwright install ${name} or set PLAYWRIGHT_${name.toUpperCase()}_EXECUTABLE_PATH`)
    continue
  }
  found = true
  args.push(`--project=${name}-*`)
}
if (found) {
  const result = spawnSync(process.execPath, args, { stdio: 'inherit' })
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
}
