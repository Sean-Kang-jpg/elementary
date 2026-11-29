import { WEEKDAY_LABELS } from './grid.ts'

/**
 * 반영된 학원 정보를 한 줄씩 읽게 만든다. 부모 화면(주변 기관 목록·시간표 학원 고르기)과 운영자 화면이 같이 쓴다.
 * 배지 문구는 2026-11-29 강비서 확정: '학원 제공 · 어디초 확인 · M월 D일 확인'.
 */

export const PARTNER_BADGE = '학원 제공 · 어디초 확인'
export const PARTNER_BADGE_TITLE = '학원이 직접 알려 준 정보를 어디초가 학원에 연락해 확인했어요. 바뀌었을 수 있으니 등록 전 학원에 한 번 더 확인하세요.'

/** '2026-11-28' → '11월 28일 확인' */
export const confirmedLabel = (isoDate: string): string => {
  const match = /^\d{4}-(\d{2})-(\d{2})/.exec(isoDate)
  return match ? `${Number(match[1])}월 ${Number(match[2])}일 확인` : ''
}

interface Session { weekday: number; start: string; end: string }
interface Stop { school_id: string; school_name: string; weekday: number; time: string }

const days = (list: number[]) => [...new Set(list)].sort((a, b) => a - b).map((day) => WEEKDAY_LABELS[day - 1]).join('·')

/** 같은 시각끼리 요일을 묶는다. "월·수 14:00~15:00 · 화·목 15:30~16:30" */
export const sessionsLine = (sessions: Session[]): string => {
  const groups = new Map<string, number[]>()
  sessions.forEach((session) => {
    const key = `${session.start}~${session.end}`
    groups.set(key, [...(groups.get(key) ?? []), session.weekday])
  })
  return [...groups.entries()].sort((a, b) => Math.min(...a[1]) - Math.min(...b[1]))
    .map(([time, list]) => `${days(list)} ${time}`).join(' · ')
}

const shortSchool = (name: string) => name.replace(/초등학교$/, '초')

/** 셔틀 정류장을 학교마다 한 줄로. 이 학교(schoolId)를 맨 앞에. "심곡초 앞 월·화·목 13:45, 수 13:10" */
export const stopsLines = (stops: Stop[], schoolId?: string): string[] => {
  const bySchool = new Map<string, Stop[]>()
  stops.forEach((stop) => bySchool.set(stop.school_id, [...(bySchool.get(stop.school_id) ?? []), stop]))
  return [...bySchool.values()]
    .sort((a, b) => Number(b[0].school_id === schoolId) - Number(a[0].school_id === schoolId) || a[0].school_name.localeCompare(b[0].school_name, 'ko'))
    .map((list) => {
      const byTime = new Map<string, number[]>()
      list.forEach((stop) => byTime.set(stop.time, [...(byTime.get(stop.time) ?? []), stop.weekday]))
      const times = [...byTime.entries()].sort((a, b) => Math.min(...a[1]) - Math.min(...b[1])).map(([time, list2]) => `${days(list2)} ${time}`)
      return `${shortSchool(list[0].school_name)} 앞 ${times.join(', ')}`
    })
}

const GRADES = ['7세', '초1', '초2', '초3', '초4', '초5', '초6', '중학']
export const gradeLine = (min: number | null, max: number | null): string =>
  min === null || max === null ? '' : min === max ? GRADES[min] : `${GRADES[min]}~${GRADES[max]}`

export const TRANSPORT_LABEL = { vehicle: '셔틀', walk_escort: '도보 인솔', none: '셔틀 없음' } as const
