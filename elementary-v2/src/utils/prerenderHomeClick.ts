// The inline script in build-shell-pages.mjs writes this before the plain link navigates.
const STORAGE_KEY = 'wherecho:pending-home-click'
const MAX_AGE_MS = 15_000

type HomeItem = 'timetable' | 'school'
const DESTINATION: Record<HomeItem, string> = { timetable: '/timetable?face=week', school: '/map' }

type Browser = {
  sessionStorage: Pick<Storage, 'getItem' | 'removeItem'>
  location: Pick<Location, 'pathname' | 'search'>
}

export function takePrerenderHomeClick(browser: Browser, now = Date.now()): HomeItem | null {
  try {
    const storage = browser.sessionStorage
    const raw = storage.getItem(STORAGE_KEY)
    if (raw === null) return null
    // Consume before returning so another mount or refresh cannot report this click again.
    storage.removeItem(STORAGE_KEY)

    const pending = JSON.parse(raw) as { item?: unknown; at?: unknown } | null
    const item = pending?.item
    if (item !== 'school' && item !== 'timetable') return null
    if (typeof pending?.at !== 'number') return null
    const age = now - pending.at
    if (age < 0 || age > MAX_AGE_MS) return null

    const { pathname, search } = browser.location
    return pathname + search === DESTINATION[item] ? item : null
  } catch {
    return null
  }
}
