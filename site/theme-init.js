// Run synchronously before CSS so the first paint and browser chrome agree.
(() => {
  const root = document.documentElement
  const params = new URLSearchParams(location.search)
  const business = location.hostname === 'business.flesh.sh' ||
    params.get('style') === 'business' || params.get('mode') === 'business'
  root.dataset.style = business ? 'business' : 'flesh'

  const themeKey = 'flesh-site-theme'
  const systemLight = window.matchMedia('(prefers-color-scheme: light)')
  const themeColor = document.querySelector('meta[name="theme-color"]')
  const icon = document.querySelector('link[rel="icon"]')
  let override
  try { override = localStorage.getItem(themeKey) } catch {}

  function applyTheme() {
    const light = override === 'light' || (override !== 'dark' && systemLight.matches)
    const theme = light ? 'light' : 'dark'
    if (root.dataset.theme === theme) return
    root.dataset.theme = theme
    themeColor.content = business
      ? (light ? '#F6F8FB' : '#0C1016')
      : (light ? '#F5F0E8' : '#0B0A0B')
    icon.href = `/favicon${business ? '-clean' : ''}${light ? '-light' : ''}.svg`
    document.dispatchEvent(new Event('flesh-theme-change'))
  }

  applyTheme()
  systemLight.addEventListener('change', applyTheme)
  window.addEventListener('storage', (event) => {
    if (event.key !== themeKey && event.key !== null) return
    override = event.newValue
    applyTheme()
  })
  document.addEventListener('click', (event) => {
    const button = event.target.closest('[data-theme-btn]')
    if (!button) return
    override = button.dataset.themeBtn
    try { localStorage.setItem(themeKey, override) } catch {}
    applyTheme()
  })
})()
