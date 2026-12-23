import assert from 'node:assert/strict'
import test from 'node:test'
import { scoreTypeTest, typeTest, type TypeCode } from './typeTest.ts'

test('all six profiles can be the primary type', () => {
  const winners = new Set<TypeCode>()
  const visit = (answers: string[]) => {
    const question = typeTest.questions[answers.length]
    if (question) {
      for (const option of question.options) visit([...answers, option.id])
    } else {
      const result = scoreTypeTest(answers)
      assert.ok(result)
      winners.add(result.primary)
    }
  }
  visit([])
  assert.deepEqual(winners, new Set(typeTest.types.map(type => type.code)))
})

// 문안(family-type-test-draft v1, 2026-12-09 확정)의 점수표를 짧은 코드로 옮긴 것. JSON과 따로 적어 서로 대조한다.
const DRAFT_CODES = { ONE: 'multiplex', TKD: 'taekwondo_hub', PICK: 'custom_select', SCH: 'school_centered', HOME: 'home_learning', SLOW: 'slow_growth' } as const
const DRAFT_TABLE = [
  ['SLOW 2, PICK 1, HOME 1', 'TKD 1, SCH 1, ONE 1', 'TKD 2, SCH 2, ONE 1'],
  ['PICK 3', 'ONE 1, TKD 1', 'ONE 2, TKD 2, SCH 1'],
  ['SLOW 2, HOME 1', 'SCH 1, TKD 1, HOME 1', 'TKD 2, SCH 2, ONE 1'],
  ['TKD 2, SCH 2', 'ONE 1, PICK 2, HOME 1', 'TKD 1, SLOW 2', 'HOME 3'],
  ['SCH 3', 'SCH 1, ONE 1', ''],
  ['HOME 2, SLOW 1', 'PICK 1, ONE 1', 'TKD 1, ONE 1, SCH 1'],
  ['TKD 2', 'SCH 1, HOME 1, SLOW 1', 'PICK 2', 'SLOW 2, HOME 1'],
  ['SCH 2, HOME 1, SLOW 1', 'TKD 1, ONE 1', 'PICK 1, ONE 1'],
]
const parseDraft = (cell: string) => Object.fromEntries(cell.split(', ').filter(Boolean).map(part => {
  const [code, score] = part.split(' ')
  return [DRAFT_CODES[code as keyof typeof DRAFT_CODES], Number(score)]
}))

test('published scores match the approved draft table in question and option order', () => {
  assert.deepEqual(typeTest.questions.map(question => question.options.map(option => option.scores)), DRAFT_TABLE.map(row => row.map(parseDraft)))
  assert.deepEqual(typeTest.types.map(type => type.code), Object.values(DRAFT_CODES))
})

test('exhaustive primary distribution over all 11,664 answer sets stays as designed', () => {
  const counts: Record<string, number> = {}
  let withSecondary = 0
  const visit = (answers: string[]) => {
    const question = typeTest.questions[answers.length]
    if (question) {
      for (const option of question.options) visit([...answers, option.id])
      return
    }
    const result = scoreTypeTest(answers)
    assert.ok(result)
    counts[result.primary] = (counts[result.primary] ?? 0) + 1
    if (result.secondary) withSecondary += 1
  }
  visit([])
  // 12-22 점검: 학교 중심 29.1% · 태권도 25.5% · 홈러닝 15.0% · 맞춤 12.2% · 여유 10.8% · 멀티플렉스 7.3%.
  // 점수표를 바꾸면 이 숫자를 새로 계산해 함께 고친다.
  assert.deepEqual(counts, {
    school_centered: 3399, taekwondo_hub: 2978, home_learning: 1750, custom_select: 1423, slow_growth: 1258, multiplex: 856,
  })
  assert.equal(withSecondary, 9348)
})

test('uses Q4 to break a score tie, then the published type order', () => {
  assert.deepEqual(scoreTypeTest(['daily', 'often', 'before_three', 'safety', 'as_much_as_possible', 'daily', 'energetic', 'flexible']),
    { primary: 'school_centered', secondary: 'custom_select' })
  assert.deepEqual(scoreTypeTest(['daily', 'often', 'before_three', 'safety', 'as_much_as_possible', 'daily', 'energetic', 'moderate']),
    { primary: 'taekwondo_hub', secondary: 'school_centered' })
})

test('includes a secondary at exactly 70 percent and omits one below 70 percent', () => {
  const answers = ['daily', 'often', 'after_six', 'safety', 'as_much_as_possible', 'rarely', 'energetic', 'low']
  assert.deepEqual(scoreTypeTest(answers), { primary: 'school_centered', secondary: 'taekwondo_hub' })
  assert.deepEqual(scoreTypeTest(['daily', 'often', 'before_three', 'active_play', 'unsure', 'daily', 'tires_easily', 'low']),
    { primary: 'slow_growth', secondary: null })
})

test('rejects incomplete answers and unknown choice IDs', () => {
  assert.equal(scoreTypeTest([]), null)
  assert.equal(scoreTypeTest(typeTest.questions.map(() => 'unknown')), null)
})
