import type { AcademyCategoryKey } from '../academyCategories.ts'

/**
 * 희망 시간 알리기의 선택지(SQL 49 CHECK와 같은 값). 자유 입력 칸은 없다 — 이름·연락처가 들어올 길을 막는다.
 * 과목은 공개 학원 자료의 분류(etl/academy_subjects.py · academyCategories.ts) 키를 그대로 쓴다(A1 최소 범위).
 */
export const DEMAND_SUBJECTS: ReadonlyArray<{ key: AcademyCategoryKey; label: string }> = [
  { key: 'english', label: '영어' },
  { key: 'math', label: '수학' },
  { key: 'writing', label: '국어·논술' },
  { key: 'science', label: '과학' },
  { key: 'coding', label: '코딩' },
  { key: 'study', label: '보습·종합' },
  { key: 'language', label: '다른 외국어' },
  { key: 'arts', label: '예능(미술·음악·무용)' },
  { key: 'sports', label: '체육(태권도·수영 등)' },
  { key: 'other', label: '그 밖' },
]

export type TransportNeed = 'shuttle' | 'school_pickup' | 'guardian' | 'any'
export const TRANSPORT_NEEDS: ReadonlyArray<{ key: TransportNeed; label: string }> = [
  { key: 'shuttle', label: '셔틀이 필요해요' },
  { key: 'school_pickup', label: '학교 앞 데리러 와 주면 좋아요' },
  { key: 'guardian', label: '보호자가 데려다줘요' },
  { key: 'any', label: '상관없어요' },
]

export type StartWhen = 'now' | 'next_month' | 'next_march' | 'undecided'
export const START_WHENS: ReadonlyArray<{ key: StartWhen; label: string }> = [
  { key: 'now', label: '지금' },
  { key: 'next_month', label: '다음 달' },
  { key: 'next_march', label: '입학·새 학년(3월)' },
  { key: 'undecided', label: '아직 몰라요' },
]

/** 0 = 입학 전(7세), 1~6 = 초1~초6 */
export const DEMAND_GRADES: ReadonlyArray<{ key: number; label: string }> = [
  { key: 0, label: '입학 전' }, { key: 1, label: '1학년' }, { key: 2, label: '2학년' },
  { key: 3, label: '3학년' }, { key: 4, label: '4학년' }, { key: 5, label: '5학년' }, { key: 6, label: '6학년' },
]

export const DEMAND_MAX_PROVIDERS = 3

/** 지금 학년. 학년은 3월에 바뀐다. 입학연도를 모르면 null. */
export const gradeFromEntryYear = (entryYear: number | null | undefined, now = new Date()): number | null => {
  if (!entryYear) return null
  const schoolYear = now.getMonth() >= 2 ? now.getFullYear() : now.getFullYear() - 1
  const grade = schoolYear - entryYear + 1
  return grade < 0 ? 0 : grade > 6 ? null : grade
}

/** 30분 단위 시각 'HH:MM' 목록. 시작은 12:00~20:30, 끝은 12:30~21:00. */
const slotsBetween = (from: number, to: number) => {
  const out: string[] = []
  for (let minutes = from; minutes <= to; minutes += 30) out.push(`${String(Math.floor(minutes / 60)).padStart(2, '0')}:${minutes % 60 ? '30' : '00'}`)
  return out
}
export const START_TIMES = slotsBetween(12 * 60, 20 * 60 + 30)
export const END_TIMES = slotsBetween(12 * 60 + 30, 21 * 60)

const minutesOf = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3))

/** 'HH:MM'을 30분 칸 안쪽으로(시작은 올림, 끝은 내림 — 빈 시간 밖으로 나가지 않게) 맞추고 허용 범위로 자른다. */
export const snapRange = (start: string, end: string): { start: string; end: string } => {
  const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))
  let from = clamp(Math.ceil(minutesOf(start) / 30) * 30, 12 * 60, 20 * 60 + 30)
  let to = clamp(Math.floor(minutesOf(end) / 30) * 30, 12 * 60 + 30, 21 * 60)
  if (to - from > 240) to = from + 240
  if (to - from < 30) { to = Math.min(from + 60, 21 * 60); from = Math.min(from, to - 30) }
  return { start: START_TIMES.find((item) => minutesOf(item) === from)!, end: END_TIMES.find((item) => minutesOf(item) === to)! }
}

export interface DemandDraft {
  schoolId: string
  providers: string[]
  subject: AcademyCategoryKey | null
  grade: number | null
  weekdays: number[]
  start: string
  end: string
  transport: TransportNeed | null
  startWhen: StartWhen | null
}

export interface DemandRequestPayload {
  school_id: string
  providers: string[]
  subject: AcademyCategoryKey
  grade: number
  transport_need: TransportNeed
  start_when: StartWhen
  slots: Array<{ weekday: number; start: string; end: string }>
}

export type DraftProblem = 'providers' | 'subject' | 'grade' | 'weekdays' | 'time' | 'transport' | 'start_when'

export const DRAFT_PROBLEM_TEXT: Record<DraftProblem, string> = {
  providers: `학원을 1~${DEMAND_MAX_PROVIDERS}곳 골라 주세요.`,
  subject: '과목을 골라 주세요.',
  grade: '학년을 골라 주세요.',
  weekdays: '요일을 하나 이상 골라 주세요.',
  time: '시간은 30분에서 4시간 사이로 골라 주세요.',
  transport: '오가는 방법을 골라 주세요.',
  start_when: '언제부터인지 골라 주세요.',
}

/** 서버(SQL 49 submit_demand_request)와 같은 검사. 문제가 없으면 payload, 있으면 첫 문제. */
export const buildDemandRequest = (draft: DemandDraft): { ok: true; payload: DemandRequestPayload } | { ok: false; problem: DraftProblem } => {
  const providers = [...new Set(draft.providers)]
  if (!providers.length || providers.length > DEMAND_MAX_PROVIDERS || providers.some((key) => !/^(neis|dojo):.+$/.test(key))) return { ok: false, problem: 'providers' }
  if (!draft.subject || !DEMAND_SUBJECTS.some((item) => item.key === draft.subject)) return { ok: false, problem: 'subject' }
  if (draft.grade === null || !DEMAND_GRADES.some((item) => item.key === draft.grade)) return { ok: false, problem: 'grade' }
  const weekdays = [...new Set(draft.weekdays)].filter((day) => day >= 1 && day <= 5).sort()
  if (!weekdays.length) return { ok: false, problem: 'weekdays' }
  const length = minutesOf(draft.end) - minutesOf(draft.start)
  if (!START_TIMES.includes(draft.start) || !END_TIMES.includes(draft.end) || length < 30 || length > 240) return { ok: false, problem: 'time' }
  if (!draft.transport) return { ok: false, problem: 'transport' }
  if (!draft.startWhen) return { ok: false, problem: 'start_when' }
  return {
    ok: true,
    payload: {
      school_id: draft.schoolId, providers, subject: draft.subject, grade: draft.grade,
      transport_need: draft.transport, start_when: draft.startWhen,
      slots: weekdays.map((weekday) => ({ weekday, start: draft.start, end: draft.end })),
    },
  }
}
