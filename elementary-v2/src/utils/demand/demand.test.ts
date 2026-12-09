import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { ACADEMY_CATEGORIES } from '../academyCategories.ts'
import { buildDemandRequest, DEMAND_SUBJECTS, END_TIMES, gradeFromEntryYear, snapRange, START_TIMES, type DemandDraft } from './options.ts'
import { DEMAND_PILOT_SCHOOLS, DEMAND_PROVIDER_DISTRICTS, demandOpenFor } from './pilot.ts'
import { cellGrid, distanceRange, reportCsv, type DemandReport } from './report.ts'

const sql = readFileSync(new URL('../../../sql/49_create_demand_requests.sql', import.meta.url), 'utf8')

test('pilot schools match SQL 49 demand_pilot_schools', () => {
  const block = sql.slice(sql.indexOf('INSERT INTO demand_pilot_schools'), sql.indexOf('ON CONFLICT (school_id)'))
  const fromSql = Object.fromEntries([...block.matchAll(/\('(B\d+)', '([a-z_]+)'\)/g)].map((match) => [match[1], match[2]]))
  assert.deepEqual(fromSql, { ...DEMAND_PILOT_SCHOOLS })
  assert.equal(demandOpenFor('B000003979'), true)
  assert.equal(demandOpenFor('B000001838'), false)
  assert.equal(demandOpenFor('toString'), false)
  assert.equal(demandOpenFor(null), false)
})

test('subjects match the public classification and the SQL CHECK', () => {
  assert.deepEqual(DEMAND_SUBJECTS.map((item) => item.key).sort(), ACADEMY_CATEGORIES.map((item) => item.key).sort())
  const check = sql.match(/subject TEXT NOT NULL CHECK \(subject IN \(([^)]*)\)\)/)?.[1] ?? ''
  assert.deepEqual([...check.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]).sort(), DEMAND_SUBJECTS.map((item) => item.key).sort())
})

test('grade follows the March school year', () => {
  assert.equal(gradeFromEntryYear(2027, new Date(2026, 11, 9)), 0)
  assert.equal(gradeFromEntryYear(2026, new Date(2026, 11, 9)), 1)
  assert.equal(gradeFromEntryYear(2026, new Date(2027, 1, 20)), 1)
  assert.equal(gradeFromEntryYear(2026, new Date(2027, 2, 2)), 2)
  assert.equal(gradeFromEntryYear(2019, new Date(2026, 11, 9)), null)
  assert.equal(gradeFromEntryYear(null), null)
})

test('time options are 30-minute steps inside the SQL window', () => {
  assert.equal(START_TIMES[0], '12:00')
  assert.equal(START_TIMES[START_TIMES.length - 1], '20:30')
  assert.equal(END_TIMES[0], '12:30')
  assert.equal(END_TIMES[END_TIMES.length - 1], '21:00')
  assert.deepEqual(snapRange('13:40', '15:10'), { start: '14:00', end: '15:00' })
  assert.deepEqual(snapRange('13:40', '17:00'), { start: '14:00', end: '17:00' })
  assert.deepEqual(snapRange('09:00', '19:00'), { start: '12:00', end: '16:00' })
  assert.deepEqual(snapRange('20:20', '22:00'), { start: '20:30', end: '21:00' })
  assert.deepEqual(snapRange('13:40', '14:10'), { start: '14:00', end: '15:00' })
  assert.deepEqual(snapRange('14:00', '14:00'), { start: '14:00', end: '15:00' })
})

const draft: DemandDraft = {
  schoolId: 'B000003979', providers: ['neis:J10-1', 'dojo:41-7'], subject: 'english', grade: 1,
  weekdays: [3, 1, 3], start: '14:00', end: '15:30', transport: 'shuttle', startWhen: 'next_march',
}

test('a complete draft becomes the SQL payload, one slot per weekday', () => {
  const built = buildDemandRequest(draft)
  assert.equal(built.ok, true)
  if (!built.ok) return
  assert.deepEqual(built.payload, {
    school_id: 'B000003979', providers: ['neis:J10-1', 'dojo:41-7'], subject: 'english', grade: 1,
    transport_need: 'shuttle', start_when: 'next_march',
    slots: [{ weekday: 1, start: '14:00', end: '15:30' }, { weekday: 3, start: '14:00', end: '15:30' }],
  })
  // 자유 입력이 실릴 칸이 없다
  assert.deepEqual(Object.keys(built.payload).sort(), ['grade', 'providers', 'school_id', 'slots', 'start_when', 'subject', 'transport_need'])
})

test('drafts are checked like the server', () => {
  const problem = (change: Partial<DemandDraft>) => {
    const built = buildDemandRequest({ ...draft, ...change })
    return built.ok ? null : built.problem
  }
  assert.equal(problem({ providers: [] }), 'providers')
  assert.equal(problem({ providers: ['neis:a', 'neis:b', 'neis:c', 'neis:d'] }), 'providers')
  assert.equal(problem({ providers: ['other:x'] }), 'providers')
  assert.equal(problem({ subject: null }), 'subject')
  assert.equal(problem({ grade: null }), 'grade')
  assert.equal(problem({ weekdays: [6] }), 'weekdays')
  assert.equal(problem({ end: '14:00' }), 'time')
  assert.equal(problem({ start: '12:00', end: '16:30' }), 'time')
  assert.equal(problem({ start: '14:10' }), 'time')
  assert.equal(problem({ transport: null }), 'transport')
  assert.equal(problem({ startWhen: null }), 'start_when')
})

const report: DemandReport = {
  region: 'seongbok', days: 30, generated_at: '2026-12-09T00:00:00Z', min_count: 3, flagged: 1,
  summary: {
    requesters: 4, providers_shown: 1, providers_hidden: 2,
    cells: [{ weekday: 1, hour: 14, count: 3 }, { weekday: 1, hour: 15, count: null }],
    breakdown: [{ dim: 'subject', value: 'english', count: 3 }, { dim: 'grade', value: '0', count: null }],
  },
  schools: [{ school_id: 'B000003979', school_name: '용인심곡초등학교', region: 'seongbok', count: null }],
  providers: [{ provider_key: 'neis:J10-1', provider_name: '상현, "파머스"', count: 3, distance_min_m: 400, distance_max_m: 5200, schools: ['용인심곡초등학교'],
    cells: [{ weekday: 1, hour: 14, count: 3 }],
    breakdown: [{ dim: 'transport_need', value: 'shuttle', count: 3 }, { dim: 'distance', value: 'over_3km', count: null }] }],
}

test('the grid fills empty cells with 0 and keeps hidden cells hidden', () => {
  const grid = cellGrid(report.summary.cells)
  assert.equal(grid.length, 5)
  assert.equal(grid[0].counts[2], 3)
  assert.equal(grid[0].counts[3], null)
  assert.equal(grid[1].counts[0], 0)
})

test('CSV writes hidden cells as text, never as a number, and escapes names', () => {
  const csv = reportCsv(report)
  assert.ok(csv.startsWith('﻿범위,'))
  assert.match(csv, /권역 합계,성복역,요일·시각,월 15시,3명 미만/)
  assert.match(csv, /권역 합계,성복역,학년,입학 전,3명 미만/)
  assert.match(csv, /학교,용인심곡초등학교,전체,,3명 미만/)
  assert.match(csv, /학원,"상현, ""파머스""",오가는 방법,셔틀이 필요해요,3/)
  assert.match(csv, /3명 미만이라 숨긴 학원,,2/)
  assert.match(csv, /학원,"상현, ""파머스""",전체,용인심곡초등학교 \/ 학교에서 0\.4~5\.2km,3/)
  assert.match(csv, /학교에서 거리,3km 넘음,3명 미만/)
  assert.equal(distanceRange(null, null), '')
  assert.equal(distanceRange(1200, 1230), '학교에서 1.2km')
})

test('provider scope (no distance limit) matches SQL 49 demand_provider_in_scope', () => {
  const fn = sql.slice(sql.indexOf('CREATE OR REPLACE FUNCTION demand_provider_in_scope'), sql.indexOf('-- 두 좌표의 직선거리'))
  const list = fn.match(/p_district IN \(([^)]*)\)/)?.[1] ?? ''
  assert.deepEqual([...list.matchAll(/'([^']+)'/g)].map((match) => match[1]), [...DEMAND_PROVIDER_DISTRICTS])
  assert.doesNotMatch(sql, /provider_not_near|<= 3000/)
})

test('searched academies reuse nearby rows and format distance', async () => {
  const { searchedCandidates, distanceLabel } = await import('./candidates.ts')
  const nearby = [{ key: 'neis:1', name: '가영어', type: '학원', distance: 120, subjects: ['english' as const], saved: true }]
  const rows = searchedCandidates([
    { provider_key: 'neis:1', name: '가영어', provider_type: '학원', district: '용인시', distance_m: 120, subjects: ['english'] },
    { provider_key: 'dojo:9', name: '먼태권도', provider_type: '체육도장', district: '수원시', distance_m: 5230, subjects: null },
  ], nearby)
  assert.equal(rows[0], nearby[0])
  assert.deepEqual(rows[1], { key: 'dojo:9', name: '먼태권도', type: '체육도장', distance: 5230, subjects: [], saved: false, district: '수원시' })
  assert.equal(distanceLabel(120), '120m')
  assert.equal(distanceLabel(5230), '5.2km')
  assert.equal(distanceLabel(Number.POSITIVE_INFINITY), '')
})

test('candidates keep keyed academies, saved ones first, and drop secondary-only ones', async () => {
  const { demandCandidates, candidatesFor } = await import('./candidates.ts')
  const address = (id: string, distance: number, institutions: Array<Record<string, unknown>>) =>
    ({ address_id: id, straight_distance_m: distance, institutions }) as never
  const rows = demandCandidates([
    address('a', 100, [{ name: '가영어', type: '학원', realm: '국제화', subjects: ['english'], key: 'neis:1', levels: ['elem'] }]),
    address('b', 200, [{ name: '나수학', type: '학원', realm: '입시', subjects: ['math'], key: 'neis:2' }]),
    address('c', 50, [{ name: '키없음', type: '학원', realm: '입시', subjects: ['math'] }]),
    address('d', 60, [{ name: '중고만', type: '학원', realm: '입시', subjects: ['math'], key: 'neis:3', levels: ['secondary'] }]),
    address('e', 300, [{ name: '다태권', type: '체육도장', realm: '태권도', subjects: ['sports'], key: 'dojo:9' }]),
  ], new Set(['neis:2']))
  assert.deepEqual(rows.map((row) => row.key), ['neis:2', 'neis:1', 'dojo:9'])
  assert.equal(rows[0].saved, true)
  assert.deepEqual(candidatesFor(rows, 'english', []).map((row) => row.key), ['neis:1'])
  assert.deepEqual(candidatesFor(rows, 'english', ['dojo:9']).map((row) => row.key), ['neis:1', 'dojo:9'])
  assert.equal(candidatesFor(rows, null, []).length, 3)
})
