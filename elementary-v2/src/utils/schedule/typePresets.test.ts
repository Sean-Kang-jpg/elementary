import assert from 'node:assert/strict'
import test from 'node:test'
import type { ScheduleEntry } from './types'
import { TYPE_DISMISSAL_FALLBACK, typeDismissal, typePresetEntries, typePresetStarter, typeReturnAnswer } from './typePresets.ts'

const published: ScheduleEntry = {
  id: 'school', label: '정규수업', kind: 'school', start: null, end: 820,
  weekdays: [1], evidence: 'estimated', participation: 'confirmed',
}

test('reads the selected weekday and uses 12:50 for an unknown dismissal', () => {
  assert.equal(typeDismissal(1, [], [published]), 820)
  assert.equal(typeDismissal(2, [], [published]), null)
  const unconfirmed = { ...published, end: 820, timeAssumption: '13:40 하교 기본 가정' }
  assert.equal(typeDismissal(1, [unconfirmed], []), null)
  assert.equal(typeDismissal(1, [{ ...unconfirmed, userOverride: { end: 800 } }], []), 800)
  assert.equal(TYPE_DISMISSAL_FALLBACK, 770)
  assert.equal(typeDismissal(1, [{ ...published, userOverride: { end: 800 } }], [published]), 800)
})

test('builds editable candidates after dismissal without duplicating identifiers', () => {
  const monday = typePresetEntries('multiplex', 1, 820)
  assert.equal(monday.length, 5)
  assert.equal(monday[0].start, 820)
  assert.equal(monday[1].start, 860)
  assert.ok(monday.every(entry => entry.participation === 'considering' && entry.weekdays[0] === 1 && entry.source === undefined))
  assert.notEqual(monday[0].id, typePresetEntries('multiplex', 2, 820)[0].id)
  assert.equal(monday[0].id, typePresetEntries('multiplex', 1, 770)[0].id)
})

test('maps only the approved return answers to the existing starter values', () => {
  assert.deepEqual(typePresetStarter('school_centered', typeReturnAnswer('around_five')),
    { care: true, courses: true, returnAt: 1020, done: false })
  assert.equal(typePresetStarter('school_centered', typeReturnAnswer('constructor')), undefined)
})
