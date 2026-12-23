import content from '../content/type-test.json' with { type: 'json' }

export type TypeCode = 'multiplex' | 'taekwondo_hub' | 'custom_select' | 'school_centered' | 'home_learning' | 'slow_growth'

interface TypeDescription {
  code: TypeCode
  name: string
  summary: string
  description: string
  exampleLabel: string
  exampleDay: string
  firstCheck: string
}

export interface TypeOption {
  id: string
  label: string
  scores: Partial<Record<TypeCode, number>>
}

export interface TypeQuestion {
  id: string
  text: string
  options: readonly TypeOption[]
}

export const typeTest = {
  ...content,
  types: content.types as readonly TypeDescription[],
  questions: content.questions as readonly TypeQuestion[],
}

export interface TypeResult {
  primary: TypeCode
  secondary: TypeCode | null
}

export const findType = (code: unknown) => typeTest.types.find(type => type.code === code)

export function scoreTypeTest(answers: readonly string[]): TypeResult | null {
  if (answers.length !== typeTest.questions.length) return null
  const options = typeTest.questions.map((question, index) => question.options.find(option => option.id === answers[index]))
  if (options.some(option => !option)) return null

  const priority = options[typeTest.questions.findIndex(question => question.id === typeTest.rules.tieBreakQuestion)]
  const ranked = typeTest.types.map(({ code }, order) => ({
    code,
    order,
    score: options.reduce((sum, option) => sum + (option?.scores[code] ?? 0), 0),
    priority: priority?.scores[code] ?? 0,
  })).sort((a, b) => b.score - a.score || b.priority - a.priority || a.order - b.order)

  const [first, second] = ranked
  return {
    primary: first.code,
    secondary: second.score >= first.score * typeTest.rules.secondaryRatio ? second.code : null,
  }
}

export function readTypeResult(value: unknown): TypeResult | null {
  if (!value || typeof value !== 'object' || !('primary' in value) || !('secondary' in value)) return null
  const primary = findType(value.primary)
  const secondary = findType(value.secondary)
  if (!primary || (value.secondary !== null && (!secondary || secondary.code === primary.code))) return null
  return { primary: primary.code, secondary: secondary?.code ?? null }
}

export type TypeTestSource = 'home' | 'timetable' | 'guide' | 'link' | 'my' | 'frontyard'

export function typeTestPath(source: TypeTestSource, schoolId?: string | null, fresh = false): string {
  const params = new URLSearchParams({ from: source })
  if (schoolId && /^B\d+$/i.test(schoolId)) params.set('school', schoolId.toUpperCase())
  if (fresh) params.set('start', '1')
  return `/type/?${params}`
}

export const typeSharePath = (code: TypeCode): string => `/type/${code}/`
