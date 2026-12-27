import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: '.',
  outputDir: '../test-results',
  workers: 2,
  use: { reducedMotion: 'reduce', serviceWorkers: 'block' },
  projects: ['chromium', 'webkit'].flatMap(browserName => ['portrait', 'landscape'].map(orientation => {
    const device = devices[browserName === 'chromium' ? 'Pixel 7' : 'iPhone 15 Pro']
    const viewport = orientation === 'landscape' ? { width: 844, height: 390 }
      : browserName === 'chromium' ? { width: 412, height: 915 } : { width: 390, height: 844 }
    return {
      name: browserName + '-' + orientation,
      use: {
        ...device, browserName, viewport, screen: viewport, deviceScaleFactor: 1,
        launchOptions: { executablePath: process.env[`PLAYWRIGHT_${browserName.toUpperCase()}_EXECUTABLE_PATH`] },
      },
    }
  })),
})
