import assert from 'node:assert/strict'
import { test } from 'node:test'
import { takePrerenderHomeClick } from './prerenderHomeClick.ts'

const key = 'wherecho:pending-home-click'
const now = 20_000
const fixture = (raw: string, destination = '/map') => {
  const entries = new Map([[key, raw]])
  const { pathname, search } = new URL(destination, 'https://example.test')
  const browser = {
    location: { pathname, search },
    sessionStorage: {
      getItem: (name: string) => entries.get(name) ?? null,
      removeItem: (name: string) => { entries.delete(name) },
    } as Storage,
  }
  return { browser, entries }
}

test('consumes each home button click exactly once at its destination', () => {
  for (const [item, destination] of [['school', '/map'], ['timetable', '/timetable?face=week']]) {
    const { browser, entries } = fixture(JSON.stringify({ item, at: now - 100 }), destination)
    assert.equal(takePrerenderHomeClick(browser, now), item)
    assert.equal(entries.has(key), false)
    assert.equal(takePrerenderHomeClick(browser, now), null)
  }
})

test('discards stale, malformed, future, unknown and mismatched pending clicks', () => {
  for (const raw of [
    '{',
    'null',
    '{"item":"school"}',
    '{"item":"school","at":4999}',
    '{"item":"school","at":20001}',
    '{"item":"guide","at":20000}',
    '{"item":"timetable","at":20000}',
  ]) {
    const { browser, entries } = fixture(raw)
    assert.equal(takePrerenderHomeClick(browser, now), null, raw)
    assert.equal(entries.has(key), false, raw)
  }
})

test('ignores storage access and removal failures', () => {
  const blocked = () => { throw new Error('Storage unavailable') }
  const { browser } = fixture(JSON.stringify({ item: 'school', at: now }))
  assert.equal(takePrerenderHomeClick({ ...browser, get sessionStorage() { return blocked() } }, now), null)
  browser.sessionStorage.getItem = blocked
  assert.equal(takePrerenderHomeClick(browser, now), null)
  browser.sessionStorage.getItem = () => JSON.stringify({ item: 'school', at: now })
  browser.sessionStorage.removeItem = blocked
  assert.equal(takePrerenderHomeClick(browser, now), null)
})
