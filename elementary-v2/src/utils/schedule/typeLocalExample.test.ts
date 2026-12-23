import assert from 'node:assert/strict'
import test from 'node:test'
import type { AcademyAddress } from '../../types'
import { localTypeExample } from './typeLocalExample.ts'
import { LOCAL_TIME_ASSUMPTION, typePresetEntries } from './typePresets.ts'

type Institution = AcademyAddress['institutions'][number]
const inst = (name: string, subjects: string[], extra: Partial<Institution> = {}): Institution =>
  ({ name, type: '학원', realm: '', subjects, key: `k:${name}`, ...extra })
const place = (address_id: string, straight_distance_m: number, institutions: Institution[]) => ({
  address_id, straight_distance_m, institutions, region: '', district: '', latitude: 0, longitude: 0,
  institution_count: institutions.length, institution_type_counts: {}, realm_counts: {}, top_subjects: '',
  distance_band: 'core', distance_origin_type: 'nearest_building_centroid',
}) as AcademyAddress

const nearby = [
  place('a', 500, [inst('먼태권도', ['sports'], { type: '체육도장업' })]),
  place('b', 150, [inst('가까운합기도', ['sports'], { type: '체육도장업' })]),
  place('c', 300, [inst('가까운태권도', ['sports'], { type: '체육도장업' }), inst('영어교습소', ['english'])]),
  place('d', 260, [inst('중고수학', ['math'], { levels: ['secondary'] })]),
  place('e', 400, [inst('수학학원', ['math']), inst('미술학원', ['arts']), inst('영어학원', ['english'])]),
]

test('taekwondo hub prefers the nearest name with 태권도, then the nearest English academy', () => {
  const example = localTypeExample('taekwondo_hub', nearby)
  assert.equal(example.status, 'local')
  if (example.status !== 'local') return
  assert.deepEqual(example.labels, {
    'activity-1': '가까운태권도 픽업', 'activity-2': '가까운태권도', 'activity-3': '가까운태권도 차량으로 영어교습소',
  })
  assert.deepEqual(example.picks.map(item => item.distance), [300, 300])
})

test('falls back to any nearby sports provider when no name says 태권도', () => {
  const example = localTypeExample('school_centered', [nearby[1]])
  assert.deepEqual(example.status === 'local' && example.labels, { 'activity-3': '가까운합기도' })
})

test('multiplex uses the nearest address with three or more institutions and matches slots by subject', () => {
  const example = localTypeExample('multiplex', nearby)
  assert.equal(example.status, 'local')
  if (example.status !== 'local') return
  assert.deepEqual(example.building, { count: 3, distance: 400 })
  assert.deepEqual(example.picks.map(item => [item.slot, item.name]),
    [['activity-2', '영어학원'], ['activity-3', '수학학원'], ['activity-4', '미술학원']])
})

test('custom select skips secondary-only academies', () => {
  const example = localTypeExample('custom_select', nearby)
  assert.equal(example.status === 'local' && example.labels['activity-1'], '수학학원')
})

test('returns to the default example when nothing fits and never fills home or slow types', () => {
  assert.deepEqual(localTypeExample('multiplex', [nearby[0], nearby[1]]), { status: 'none' })
  assert.deepEqual(localTypeExample('taekwondo_hub', []), { status: 'none' })
  assert.deepEqual(localTypeExample('home_learning', nearby), { status: 'not_applicable' })
  assert.deepEqual(localTypeExample('slow_growth', nearby), { status: 'not_applicable' })
})

test('renamed candidates keep the example times and say they need checking', () => {
  const plain = typePresetEntries('school_centered', 1, 770)
  const local = typePresetEntries('school_centered', 1, 770, { 'activity-3': '가까운태권도' })
  assert.deepEqual(local.map(entry => [entry.id, entry.start, entry.end]), plain.map(entry => [entry.id, entry.start, entry.end]))
  assert.equal(local[2].label, '가까운태권도')
  assert.equal(local[2].timeAssumption, LOCAL_TIME_ASSUMPTION)
  assert.equal(local[0].timeAssumption, '유형 테스트 예시')
})
