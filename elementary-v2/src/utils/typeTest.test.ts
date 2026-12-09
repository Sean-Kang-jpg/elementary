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
