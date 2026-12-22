import content from '../../content/type-presets.json' with { type: 'json' }
import { entryForDay } from './dayTimes.ts'
import { effectiveEntry } from './overrides.ts'
import type { StarterAnswers, ReturnAt } from './starter'
import type { ScheduleEntry, Weekday } from './types'
import type { TypeCode } from '../typeTest'

export const TYPE_DISMISSAL_FALLBACK = content.fallbackDismissal

type Template = Pick<ScheduleEntry, 'id' | 'label' | 'intent'> & {
  kind: Exclude<ScheduleEntry['kind'], 'school'>
  start: number | 'dismissal'
  end: number
}

export function typeDismissal(weekday: Weekday, saved: readonly ScheduleEntry[], published: readonly ScheduleEntry[]): number | null {
  for (const raw of [...saved, ...published]) {
    if (raw.kind !== 'school' || raw.term === 'vacation' || !raw.weekdays.includes(weekday)) continue
    const entry = effectiveEntry(raw)
    if (!entry || (raw.userOverride?.end === undefined && entry.timeAssumption?.endsWith('하교 기본 가정'))) continue
    const { end } = entryForDay(entry, weekday)
    if (end !== null) return end
  }
  return null
}

export function typePresetEntries(code: TypeCode, weekday: Weekday, dismissal: number): ScheduleEntry[] {
  const templates = content.presets[code].entries as readonly Template[]
  const delay = Math.max(0, dismissal - TYPE_DISMISSAL_FALLBACK)
  return templates.flatMap(({ id, label, kind, start, end, intent }) => {
    const from = start === 'dismissal' ? dismissal : start + delay
    const to = Math.min(1439, end + delay)
    if (from >= to) return []
    return [{
      id: `type-example:${code}:${weekday}:${id}`,
      label, kind, weekdays: [weekday], start: from, end: to, intent,
      evidence: 'estimated', participation: 'considering', timeAssumption: '유형 테스트 예시',
    }]
  })
}

export function typePresetStarter(code: TypeCode, returnAt: ReturnAt | null): StarterAnswers | undefined {
  if (returnAt === null) return undefined
  return { ...content.presets[code].starter, returnAt, done: false }
}

export function typeReturnAnswer(answer: string): ReturnAt | null {
  const answers: Readonly<Record<string, number>> = content.returnAnswers
  const value = Object.prototype.hasOwnProperty.call(answers, answer) ? answers[answer] : null
  return value === 900 || value === 1020 || value === 1140 ? value : null
}
