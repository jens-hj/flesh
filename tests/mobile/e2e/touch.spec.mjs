import { test as base, expect } from '@playwright/test'
import { mockDaemon } from '../mock-daemon.mjs'

const test = base.extend({
  daemon: async ({}, use) => {
    const daemon = await mockDaemon()
    try { await use(daemon) } finally { daemon.close() }
  },
})
const control = (page, name) => page.locator(`[aria-label="${name}"],[aria-description="${name}"]`).first()

test.beforeEach(async ({ page, daemon }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'gpu', { value: undefined })
    document.addEventListener('DOMContentLoaded', () => document.querySelector('#blood-fluid')?.remove())
  })
  await page.route('**/*', route => new URL(route.request().url()).origin === daemon.url
    ? route.continue() : route.abort())
  await page.goto(daemon.url)
  await expect(control(page, 'Run Tests')).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
})

async function gesture(page, browser, x, y, dx, dy, hold = 0) {
  const session = browser === 'chromium' ? await page.context().newCDPSession(page) : null
  async function send(kind, x, y) {
    if (session) return session.send('Input.dispatchTouchEvent', {
      type: 'touch' + kind, touchPoints: kind === 'End' ? [] : [{ x, y }],
    })
    await page.evaluate(({ kind, x, y }) => {
      const type = { Start: 'pointerdown', Move: 'pointermove', End: 'pointerup' }[kind]
      document.querySelector('#surface').dispatchEvent(new PointerEvent(type, {
        pointerId: 7, isPrimary: true, pointerType: 'touch', button: 0,
        clientX: x, clientY: y, bubbles: true, cancelable: true,
      }))
    }, {kind, x, y})
  }
  try {
    await send('Start', x, y)
    if (hold) await page.waitForTimeout(hold)
    if (dx || dy) for (const t of [0.05, 0.3, 0.6, 1]) await send('Move', x + t*dx, y + t*dy)
    await send('End', x + dx, y + dy)
  } finally { await session?.detach() }
}

test('canvas word selection requires a hold or double tap', async ({page, browserName}) => {
  const { x, y } = await control(page, 'Run Tests').boundingBox()
  const pill = page.locator('.flesh-cite-pill')
  await gesture(page, browserName, x+20, y-24, 55, 55)
  await expect(pill).toBeHidden()
  await gesture(page, browserName, x+20, y-24, 0, 0, 550)
  await expect(pill).toBeVisible()
  await page.touchscreen.tap(x+20, y-24)
  await expect(pill).toBeHidden()
  await page.touchscreen.tap(x+20, y-24)
  await expect(pill).toBeVisible()
})

async function openScale(page, browserName) {
  await control(page, 'Settings').tap({ force: true })
  await page.locator('[aria-label="Style"],[aria-label="Appearance & Layout"]').first().tap({ force: true })
  const preset = control(page, '100% Default')
  const { width, height } = page.viewportSize()
  if (!await preset.isVisible()) await gesture(page, browserName, width * 0.8, height - 50, 0, -180)
  await expect(preset).toBeVisible()
}

test('swiping over canvas text scrolls the settings list', async ({page, browserName}) => {
  await openScale(page, browserName)
  const preset = control(page, '85% Compact')
  const box = await preset.boundingBox()
  // The UI Scale label is just above the 28px slider and preset buttons.
  await gesture(page, browserName, box.x + 25, box.y - 52, 18, -95)
  await expect.poll(async () => (await preset.boundingBox())?.y ?? 0).toBeLessThan(box.y-20)
  await expect(page.locator('.flesh-cite-pill')).toBeHidden()
})

test('vertical swipe across scale scrolls without posting settings', async ({page, browserName, daemon}) => {
  await openScale(page, browserName)
  const preset = control(page, '100% Default')
  const box = await preset.boundingBox()
  const x = box.x + box.width/2
  await gesture(page, browserName, x, box.y-24, 3, -120)
  await expect.poll(async () => (await preset.boundingBox())?.y ?? 0).toBeLessThan(box.y-20)
  expect(daemon.posts.filter(p => p.path === '/api/settings')).toHaveLength(0)
})

test('horizontal slider drag commits', async ({page, browserName, daemon}) => {
  await control(page, 'Settings').tap({ force: true })
  await control(page, 'Flesh').tap({ force: true })
  const box = await control(page, '5% Default').boundingBox()
  await gesture(page, browserName, box.x + 5, box.y-24, 110, 0)
  await expect.poll(() => daemon.posts.find(p => p.path === '/api/settings')?.body.blood_seep_speed_pct).toBeLessThan(100)
})

test('surface follows the visual viewport and drops the keyboard bottom inset', async ({page}) => {
  await page.addStyleTag({ content: ':root { --safe-top: 12px; --safe-bottom: 20px; --safe-left: 4px; --safe-right: 8px }' })
  await page.evaluate(() => {
    const vv = window.visualViewport
    for (const [key, value] of Object.entries({ offsetTop: 42, offsetLeft: 5, height: innerHeight-150, width: innerWidth-10 })) {
      Object.defineProperty(vv, key, { configurable: true, value })
    }
    vv.dispatchEvent(new Event('scroll'))
  })
  const { width, height } = page.viewportSize()
  await expect(page.locator('#surface')).toHaveCSS('top', '54px')
  expect(await page.locator('#surface').boundingBox()).toEqual({ x:9, y:54, width:width-22, height:height-162 })
  await page.evaluate(() => {
    const vv = window.visualViewport
    for (const key of ['offsetTop', 'offsetLeft', 'height', 'width']) delete vv[key]
    vv.dispatchEvent(new Event('resize'))
  })
  await expect(page.locator('#surface')).toHaveCSS('height', height-32+'px')
})

test('workspace and usage', async ({page}) => {
  if (process.env.FLESH_UPDATE_SCREENSHOTS || process.env.FLESH_COMPARE_SCREENSHOTS) {
    await page.addStyleTag({ content: '#blood-fluid { visibility: hidden }' })
    await expect(page).toHaveScreenshot('workspace.png', { animations: 'disabled' })
  }
  await control(page, 'Usage').tap({ force: true })
  await expect(control(page, 'Close usage')).toBeVisible()
  await control(page, 'Close usage').tap({ force: true })
  await expect(control(page, 'Run Tests')).toBeVisible()
})

test('mouse drag still selects a text range', async ({page}) => {
  const box = await control(page, 'Run Tests').boundingBox()
  await page.mouse.move(box.x + 2, box.y - 24)
  await page.mouse.down()
  await page.mouse.move(box.x + 68, box.y - 24, { steps: 4 })
  await page.mouse.up()
  await expect(page.locator('.flesh-cite-pill')).toBeVisible()
})
