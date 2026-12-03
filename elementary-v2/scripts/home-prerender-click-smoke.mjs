// Pass the built site on localhost, with /map and /timetable served as in production.
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

const base = new URL(process.argv[2] || 'http://localhost:3001')
if (!['localhost', '127.0.0.1'].includes(base.hostname) || !['3000', '3001'].includes(base.port)) {
  throw new Error('Use a built site on localhost:3000 or localhost:3001.')
}

const { chromium } = await import(process.env.CALENDAR_QA_PLAYWRIGHT ? pathToFileURL(process.env.CALENDAR_QA_PLAYWRIGHT).href : 'playwright')
const browser = await chromium.launch({ executablePath: process.env.CALENDAR_QA_CHROME })
const buttons = {
  timetable: { name: '하교 후 일정 짜기', path: '/timetable?face=week' },
  school: { name: '배정 학교 찾기', path: '/map' },
}

const clicks = (page) => page.evaluate(() => window.__ANALYTICS_LOG__
  .filter(({ event }) => event === 'home_shelf_click')
  .map(({ params }) => params))
const waitForApp = (page) => page.waitForFunction(() =>
  document.querySelector('.app-viewport') && Array.isArray(window.__ANALYTICS_LOG__))

const checkClick = async (item, prerender, blockedStorage = false) => {
  const context = await browser.newContext({ serviceWorkers: 'block' })
  const errors = []
  let releaseHomeScripts
  const holdHomeScripts = new Promise((resolve) => { releaseHomeScripts = resolve })

  try {
    await context.route((url) => url.origin !== base.origin, (route) => route.abort())
    await context.addInitScript((blocked) => {
      localStorage.setItem('wherecho:analytics-debug', '1')
      if (blocked) {
        Object.defineProperty(window, 'sessionStorage', {
          get() { throw new DOMException('Storage blocked for QA', 'SecurityError') },
        })
      }
    }, blockedStorage)
    const page = await context.newPage()
    page.on('pageerror', (error) => errors.push(error.message))
    const cdp = await context.newCDPSession(page)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false, latency: 150, downloadThroughput: 200_000, uploadThroughput: 93_750,
    })

    // Keep the home bundle pending deterministically while still throttling the destination load.
    if (prerender) {
      await page.route('**/assets/*.js', async (route) => {
        if (new URL(page.url()).pathname === '/') await holdHomeScripts
        await route.continue()
      })
    }

    await page.goto(base.href, { waitUntil: 'commit' })
    const { name, path } = buttons[item]
    const link = page.getByRole('link', { name, exact: true })
    if (!prerender) await waitForApp(page)
    assert.equal(await link.getAttribute('data-prerender-home-item'), prerender ? item : null)
    await page.evaluate(() => { window.qaOriginalHomeDocument = true })
    await Promise.all([
      page.waitForURL(new URL(path, base).href, { waitUntil: 'commit' }),
      link.click(),
    ])
    releaseHomeScripts()
    await waitForApp(page)
    await page.locator(item === 'school' ? '.app-map-panel' : '#timetable-title').waitFor()
    assert.equal(await page.evaluate(() => Boolean(window.qaOriginalHomeDocument)), !prerender)
    const params = { shelf: 'banner', item, ...(prerender ? { prerender: 1 } : {}) }
    assert.deepEqual(await clicks(page), blockedStorage ? [] : [params])
    if (!blockedStorage) {
      assert.equal(await page.evaluate(() => sessionStorage.getItem('wherecho:pending-home-click')), null)
      await page.reload({ waitUntil: 'commit' })
      await waitForApp(page)
      assert.deepEqual(await clicks(page), [])
    }
    assert.deepEqual(errors, [])
    console.log(`PASS ${item}: ${blockedStorage ? 'blocked storage, normal navigation' : JSON.stringify(params)}`)
  } finally {
    releaseHomeScripts()
    await context.close()
  }
}

try {
  for (const item of Object.keys(buttons)) {
    await checkClick(item, true)
    await checkClick(item, false)
  }
  await checkClick('timetable', true, true)
} finally {
  await browser.close()
}
