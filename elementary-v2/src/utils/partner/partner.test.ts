import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cellFilled, gridRows, mergeBlocks, retimeBlock, summarizeBlocks, toggleCell, type ClassBlock } from './grid.ts'
import { buildSubmission, emptyDraft, normalizeInstagram, stepProblems, tapGrade, type PartnerDraft } from './payload.ts'

test('grid covers 12:00–19:00 in 30-minute cells', () => {
  const rows = gridRows()
  assert.equal(rows[0], 720)
  assert.equal(rows[rows.length - 1], 1110)
  assert.equal(rows.length, 14)
})

test('tapping adjacent cells joins them into one class block', () => {
  let blocks: ClassBlock[] = []
  blocks = toggleCell(blocks, 1, 840)
  blocks = toggleCell(blocks, 1, 870)
  blocks = toggleCell(blocks, 3, 840)
  assert.deepEqual(blocks, [{ weekday: 1, start: 840, end: 900 }, { weekday: 3, start: 840, end: 870 }])
  assert.equal(summarizeBlocks(blocks), '월 14:00~15:00 / 수 14:00~14:30')
})

test('tapping a filled cell cuts only that half hour', () => {
  const blocks = toggleCell([{ weekday: 2, start: 850, end: 960 }], 2, 870)
  assert.deepEqual(blocks, [{ weekday: 2, start: 850, end: 870 }, { weekday: 2, start: 900, end: 960 }])
  assert.ok(cellFilled(blocks, 2, 840), 'a 10-minute start still paints its cell')
  assert.ok(!cellFilled(blocks, 2, 870))
})

test('same times on several days read as one line', () => {
  const blocks = [
    { weekday: 3, start: 840, end: 900 }, { weekday: 1, start: 840, end: 900 },
    { weekday: 2, start: 930, end: 990 }, { weekday: 4, start: 930, end: 990 },
  ]
  assert.equal(summarizeBlocks(blocks), '월·수 14:00~15:00 / 화·목 15:30~16:30')
})

test('retiming keeps order and refuses a backwards range', () => {
  const blocks = [{ weekday: 1, start: 840, end: 900 }]
  assert.deepEqual(retimeBlock(blocks, 0, 850, 910), [{ weekday: 1, start: 850, end: 910 }])
  assert.equal(retimeBlock(blocks, 0, 910, 850), blocks)
  assert.deepEqual(mergeBlocks([{ weekday: 1, start: 900, end: 960 }, { weekday: 1, start: 840, end: 900 }]),
    [{ weekday: 1, start: 840, end: 960 }])
})

test('grade chips take first and last tap', () => {
  assert.deepEqual(tapGrade(null, null, 1), { gradeMin: 1, gradeMax: 1 })
  assert.deepEqual(tapGrade(1, 1, 0), { gradeMin: 0, gradeMax: 1 })
  assert.deepEqual(tapGrade(0, 1, 3), { gradeMin: 3, gradeMax: 3 })
})

const filled = (): PartnerDraft => ({
  ...emptyDraft(),
  schoolId: 'S1', schoolName: '심곡초',
  provider: { key: 'neis:J10-1', name: '상현파머스어학원' },
  hasGrade1Class: true,
  programs: [{ title: '초1 파닉스', blocks: [{ weekday: 3, start: 840, end: 900 }, { weekday: 1, start: 840, end: 900 }] }],
  gradeMin: 0, gradeMax: 3,
  transport: 'vehicle',
  stops: [{ schoolId: 'S1', schoolName: '심곡초', weekdays: [5, 1], time: '13:45' }],
  phone: '010-1234-5678', role: 'director', consent: true,
})

test('a complete draft passes every step and builds the server payload', () => {
  const draft = filled()
  for (const step of ['provider', 'classes', 'shuttle', 'contact'] as const) assert.deepEqual(stepProblems(draft, step), [], step)
  const body = buildSubmission(draft)
  assert.deepEqual(body.provider, { key: 'neis:J10-1', name: '상현파머스어학원' })
  assert.deepEqual(body.programs[0].sessions, [{ weekday: 1, start: '14:00', end: '15:00' }, { weekday: 3, start: '14:00', end: '15:00' }])
  assert.deepEqual(body.transport.stops, [{ school_id: 'S1', weekday: 1, time: '13:45' }, { school_id: 'S1', weekday: 5, time: '13:45' }])
  assert.equal(body.contact.phone, '01012345678')
  assert.equal(body.contact.email, undefined)
  assert.equal(body.no_grade1_class, false)
})

test('each step names what is missing', () => {
  const draft = emptyDraft()
  assert.equal(stepProblems(draft, 'provider').length, 1)
  assert.ok(stepProblems({ ...draft, provider: { name: '새 학원' } }, 'provider').some((text) => text.includes('주소')))
  assert.ok(stepProblems({ ...draft, hasGrade1Class: true }, 'classes').some((text) => text.includes('칸')))
  assert.ok(stepProblems({ ...filled(), stops: [] }, 'shuttle').length > 0)
  assert.deepEqual(stepProblems({ ...filled(), transport: 'none', stops: [] }, 'shuttle'), [])
  const contact = stepProblems({ ...filled(), phone: '', role: null, consent: false }, 'contact')
  assert.equal(contact.length, 3)
  assert.ok(stepProblems({ ...filled(), stops: [{ schoolId: 'S1', schoolName: '심곡초', weekdays: [1], time: '13:45' },
    { schoolId: 'S1', schoolName: '심곡초', weekdays: [1], time: '14:00' }] }, 'shuttle').some((text) => text.includes('두 번')))
})

test('no grade-1 class sends no programs and no stops when walking', () => {
  const body = buildSubmission({ ...filled(), hasGrade1Class: false, transport: 'none' })
  assert.deepEqual(body.programs, [])
  assert.equal(body.no_grade1_class, true)
  assert.deepEqual(body.transport.stops, [])
})

test('instagram accepts a handle or a profile address', () => {
  assert.equal(normalizeInstagram('@farmers_eng'), 'farmers_eng')
  assert.equal(normalizeInstagram('https://www.instagram.com/farmers.eng/?hl=ko'), 'farmers.eng')
})

test('parent display lines group days by time and put this school first', async () => {
  const { confirmedLabel, gradeLine, sessionsLine, stopsLines } = await import('./display.ts')
  assert.equal(confirmedLabel('2026-11-28'), '11월 28일 확인')
  assert.equal(sessionsLine([{ weekday: 3, start: '14:00', end: '15:00' }, { weekday: 1, start: '14:00', end: '15:00' },
    { weekday: 2, start: '15:30', end: '16:30' }]), '월·수 14:00~15:00 · 화 15:30~16:30')
  assert.deepEqual(stopsLines([
    { school_id: 'S2', school_name: '매봉초등학교', weekday: 1, time: '15:10' },
    { school_id: 'S1', school_name: '용인심곡초등학교', weekday: 3, time: '13:10' },
    { school_id: 'S1', school_name: '용인심곡초등학교', weekday: 1, time: '13:45' },
    { school_id: 'S1', school_name: '용인심곡초등학교', weekday: 2, time: '13:45' },
  ], 'S1'), ['용인심곡초 앞 월·화 13:45, 수 13:10', '매봉초 앞 월 15:10'])
  assert.equal(gradeLine(0, 3), '7세~초3')
})

test('partner links carry the academy, school and entry, and reject junk', async () => {
  const { partnerPath, readPartnerParams } = await import('./links.ts')
  const path = partnerPath({ entry: 'qr', academy: 'neis:J10-3000053588', school: 'B000003979', name: '상현파머스어학원' })
  assert.equal(path, '/partner?academy=neis%3AJ10-3000053588&school=B000003979&name=%EC%83%81%ED%98%84%ED%8C%8C%EB%A8%B8%EC%8A%A4%EC%96%B4%ED%95%99%EC%9B%90&from=qr')
  assert.deepEqual(readPartnerParams(path.slice('/partner'.length)),
    { entry: 'qr', academy: 'neis:J10-3000053588', school: 'B000003979', name: '상현파머스어학원' })
  assert.deepEqual(readPartnerParams('?from=evil&academy=other:x&school=<x>&utm_source=kakao'),
    { entry: 'direct', academy: undefined, school: undefined, name: undefined })
  assert.equal(partnerPath({ entry: 'footer' }), '/partner?from=footer')
})
