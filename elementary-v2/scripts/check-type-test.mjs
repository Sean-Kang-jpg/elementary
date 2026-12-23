import assert from 'node:assert/strict'
import fs from 'node:fs/promises'

const contentPath = filename => new URL(`../src/content/${filename}.json`, import.meta.url)
const load = async filename => JSON.parse(await fs.readFile(contentPath(filename), 'utf8'))
const slug = value => typeof value === 'string' && /^[a-z][a-z0-9_-]*$/.test(value)
const unique = values => new Set(values).size === values.length
const text = value => typeof value === 'string' && value.trim().length > 0
const minute = value => Number.isInteger(value) && value >= 0 && value < 1440

export async function checkTypeTest() {
  const test = await load('type-test')
  const { presets, returnAnswers, fallbackDismissal } = await load('type-presets')
  const codes = test.types.map(type => type.code)
  const questions = test.questions.map(question => question.id)
  assert(test.types.length === 6 && unique(codes) && codes.every(slug), 'type-test: expected six unique type codes')
  assert(questions.length === 8 && unique(questions) && questions.every(slug), 'type-test: expected eight unique question IDs')
  assert(test.rules.tieBreakQuestion === questions[3] && test.rules.secondaryRatio === 0.7, 'type-test: expected Q4 tiebreak and 70% secondary threshold')
  assert(text(test.title) && slug(test.version), 'type-test: missing title or version')

  for (const type of test.types) {
    assert(['name', 'summary', 'description', 'exampleLabel', 'exampleDay', 'firstCheck'].every(key => text(type[key])),
      `type-test: incomplete result copy for ${type.code}`)
  }
  for (const { id, text: question, options } of test.questions) {
    assert(text(question) && options.length >= 2 && unique(options.map(option => option.id)), `type-test: invalid question ${id}`)
    for (const option of options) {
      assert(slug(option.id) && text(option.label) && option.scores && !Array.isArray(option.scores), `type-test: invalid option in ${id}`)
      for (const [code, score] of Object.entries(option.scores)) {
        assert(codes.includes(code) && Number.isInteger(score) && score > 0, `type-test: invalid score in ${id}/${option.id}`)
      }
    }
  }
  const returnOptions = test.questions.find(question => question.id === 'return').options.map(option => option.id)
  assert.deepEqual(Object.keys(returnAnswers).sort(), returnOptions.sort(), 'type-presets: return answers must match the return question')
  assert(Object.values(returnAnswers).every(value => [900, 1020, 1140].includes(value)), 'type-presets: unsupported starter return time')
  assert.deepEqual(Object.keys(presets).sort(), codes.sort(), 'type-presets: expected one preset per type')
  assert(fallbackDismissal === 770, 'type-presets: expected 12:50 fallback dismissal')

  for (const [code, preset] of Object.entries(presets)) {
    assert(typeof preset.starter.care === 'boolean' && typeof preset.starter.courses === 'boolean', `type-presets: bad starter for ${code}`)
    assert(preset.entries.length && unique(preset.entries.map(entry => entry.id)), `type-presets: missing or duplicate entries for ${code}`)
    for (const entry of preset.entries) {
      const start = entry.start === 'dismissal' ? fallbackDismissal : entry.start
      assert(slug(entry.id) && text(entry.label) && minute(start) && minute(entry.end) && entry.end > start && start >= fallbackDismissal
        && ['afterschool', 'care', 'personal'].includes(entry.kind) && ['safety', 'basics', 'interest', 'free', 'undecided'].includes(entry.intent),
      `type-presets: invalid entry ${code}/${entry.id}`)
    }
  }
}
