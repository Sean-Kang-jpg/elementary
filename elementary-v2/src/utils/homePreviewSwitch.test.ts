import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createPreviewSwitch, homeActionClass, HOVER_DELAY_MS, type PreviewView, type PreviewVia } from './homePreviewSwitch.ts'

const fixture = () => {
  let now = 0
  let queue: Array<{ at: number; fn: () => void; id: number }> = []
  let nextId = 1
  const shown: PreviewView[] = []
  const records: Array<{ view: PreviewView; via: PreviewVia }> = []
  const sw = createPreviewSwitch({
    initial: 'day',
    show: (view) => shown.push(view),
    record: (view, via) => records.push({ view, via }),
    timers: {
      set: (fn, ms) => { const id = nextId++; queue.push({ at: now + ms, fn, id }); return id },
      clear: (id) => { queue = queue.filter((t) => t.id !== id) },
    },
  })
  const advance = (ms: number) => {
    now += ms
    const due = queue.filter((t) => t.at <= now)
    queue = queue.filter((t) => t.at > now)
    due.forEach((t) => t.fn())
  }
  return { sw, shown, records, advance, pending: () => queue.length }
}

describe('home preview switch recording', () => {
  it('records a hover once after it settles, with via=hover', () => {
    const { sw, shown, records, advance } = fixture()
    sw.switchTo('school', 'hover')
    assert.deepEqual(shown, ['school'], 'the picture changes immediately')
    assert.equal(records.length, 0, 'not recorded before the hover settles')
    advance(HOVER_DELAY_MS)
    assert.deepEqual(records, [{ view: 'school', via: 'hover' }])
  })

  it('does not record a switch to the view already recorded', () => {
    const { sw, records, advance } = fixture()
    sw.switchTo('day', 'hover')
    sw.switchTo('day', 'focus')
    sw.switchTo('day', 'tab')
    advance(HOVER_DELAY_MS)
    assert.equal(records.length, 0)
  })

  it('records nothing when a fast hover returns to the starting view', () => {
    const { sw, shown, records, advance } = fixture()
    sw.switchTo('school', 'hover'); advance(50)
    sw.switchTo('day', 'hover'); advance(50)
    sw.switchTo('school', 'hover'); advance(50)
    sw.switchTo('day', 'hover'); advance(HOVER_DELAY_MS * 2)
    assert.deepEqual(shown, ['school', 'day', 'school', 'day'])
    assert.equal(records.length, 0)
  })

  it('records only the settled view after fast back-and-forth hovering', () => {
    const { sw, records, advance } = fixture()
    for (let i = 0; i < 5; i += 1) { sw.switchTo('school', 'hover'); advance(30); sw.switchTo('day', 'hover'); advance(30) }
    sw.switchTo('school', 'hover'); advance(HOVER_DELAY_MS)
    // Re-hovering the same button later is not a new switch.
    sw.switchTo('school', 'hover'); advance(HOVER_DELAY_MS)
    assert.deepEqual(records, [{ view: 'school', via: 'hover' }])
  })

  it('records focus and tab immediately and cancels a pending hover', () => {
    const { sw, records, advance, pending } = fixture()
    sw.switchTo('school', 'focus')
    assert.deepEqual(records, [{ view: 'school', via: 'focus' }])
    sw.switchTo('day', 'hover')
    sw.switchTo('day', 'tab')
    assert.equal(pending(), 0, 'the pending hover is cancelled')
    advance(HOVER_DELAY_MS)
    assert.deepEqual(records, [{ view: 'school', via: 'focus' }, { view: 'day', via: 'tab' }])
  })

  it('a tab click to the current view after a hover does not double count', () => {
    const { sw, records, advance } = fixture()
    sw.switchTo('school', 'hover'); advance(HOVER_DELAY_MS)
    sw.switchTo('school', 'tab')
    assert.deepEqual(records, [{ view: 'school', via: 'hover' }])
  })

  it('dispose drops a pending hover so nothing fires after unmount', () => {
    const { sw, records, advance } = fixture()
    sw.switchTo('school', 'hover')
    sw.dispose()
    advance(HOVER_DELAY_MS)
    assert.equal(records.length, 0)
  })
})

describe('home action highlight follows the shown preview', () => {
  it('highlights only the button whose preview is shown', () => {
    assert.equal(homeActionClass('day', 'day'), 'home-action home-action--primary')
    assert.equal(homeActionClass('school', 'day'), 'home-action')
    assert.equal(homeActionClass('day', 'school'), 'home-action')
    assert.equal(homeActionClass('school', 'school'), 'home-action home-action--primary')
  })

  it('moves with every visible switch (hover, focus, tab) while recording stays deduplicated', () => {
    const { sw, shown, records, advance } = fixture()
    const highlighted = () => (['day', 'school'] as const).filter((a) => homeActionClass(a, shown[shown.length - 1] ?? 'day').includes('--primary'))
    assert.deepEqual(highlighted(), ['day'], 'initially the timetable button')
    sw.switchTo('school', 'hover')
    assert.deepEqual(highlighted(), ['school'], 'hover moves it immediately, before the 300ms record delay')
    sw.switchTo('day', 'hover')
    assert.deepEqual(highlighted(), ['day'])
    advance(HOVER_DELAY_MS)
    assert.equal(records.length, 0, 'returning to the start records nothing even though the highlight moved twice')
    sw.switchTo('school', 'focus')
    assert.deepEqual(highlighted(), ['school'])
    sw.switchTo('day', 'tab')
    assert.deepEqual(highlighted(), ['day'])
    assert.deepEqual(records, [{ view: 'school', via: 'focus' }, { view: 'day', via: 'tab' }])
  })
})
