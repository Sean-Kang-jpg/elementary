import { DEMAND_GRADES, DEMAND_SUBJECTS, START_WHENS, TRANSPORT_NEEDS } from './options.ts'
import { DEMAND_REGION_LABELS, type DemandRegion } from './pilot.ts'

/**
 * 운영자 집계(SQL 49 demand_admin_report)의 모양과 표시·CSV. 3명 미만 칸은 서버가 숫자 대신 null을 보낸다 —
 * 화면과 CSV는 그것을 '3명 미만'으로 적을 뿐 다시 계산하지 않는다.
 */
export interface DemandCell { weekday: number; hour: number; count: number | null }
export interface DemandBreakdown { dim: 'subject' | 'grade' | 'transport_need' | 'start_when' | 'distance'; value: string; count: number | null }
export interface DemandProviderReport {
  provider_key: string
  provider_name: string
  count: number
  /** 이 학원을 고른 학교에서 학원까지 직선거리 범위(m). 거리로 거절하지 않는다(셔틀). */
  distance_min_m: number | null
  distance_max_m: number | null
  schools: string[] | null
  cells: DemandCell[]
  breakdown: DemandBreakdown[]
}
export interface DemandReport {
  region: DemandRegion | 'all'
  days: number
  generated_at: string
  min_count: number
  flagged: number
  summary: { requesters: number | null; providers_shown: number; providers_hidden: number; cells: DemandCell[]; breakdown: DemandBreakdown[] }
  schools: Array<{ school_id: string; school_name: string; region: DemandRegion; count: number | null }>
  providers: DemandProviderReport[]
}

export const HIDDEN = '3명 미만'
export const countText = (count: number | null) => (count === null ? HIDDEN : String(count))

const DAYS = ['월', '화', '수', '목', '금']
export const DEMAND_HOURS = [12, 13, 14, 15, 16, 17, 18, 19, 20]
export const dayName = (weekday: number) => DAYS[weekday - 1] ?? String(weekday)

const DIM_LABELS: Record<DemandBreakdown['dim'], string> = { subject: '과목', grade: '학년', transport_need: '오가는 방법', start_when: '시작', distance: '학교에서 거리' }
const DISTANCE_BANDS: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'under_1km', label: '1km 안' }, { key: '1_3km', label: '1~3km' }, { key: 'over_3km', label: '3km 넘음' },
]
export const dimLabel = (dim: DemandBreakdown['dim']) => DIM_LABELS[dim]
export const valueLabel = (dim: DemandBreakdown['dim'], value: string): string => {
  const table: ReadonlyArray<{ key: string | number; label: string }> =
    dim === 'subject' ? DEMAND_SUBJECTS : dim === 'grade' ? DEMAND_GRADES : dim === 'transport_need' ? TRANSPORT_NEEDS : dim === 'distance' ? DISTANCE_BANDS : START_WHENS
  return table.find((item) => String(item.key) === value)?.label ?? value
}

/** 학원 카드의 거리 범위 문구 */
export const distanceRange = (min: number | null, max: number | null): string => {
  if (min === null || max === null) return ''
  const km = (meters: number) => (meters / 1000).toFixed(1)
  return km(min) === km(max) ? `학교에서 ${km(min)}km` : `학교에서 ${km(min)}~${km(max)}km`
}

export const regionLabel = (region: DemandReport['region']) => (region === 'all' ? '두 권역 전체' : DEMAND_REGION_LABELS[region])

/** 요일 × 시각 격자. 없는 칸은 0(아무도 없음). */
export const cellGrid = (cells: DemandCell[]): Array<{ weekday: number; counts: Array<number | null> }> =>
  [1, 2, 3, 4, 5].map((weekday) => ({
    weekday,
    counts: DEMAND_HOURS.map((hour) => {
      const cell = cells.find((item) => item.weekday === weekday && item.hour === hour)
      return cell ? cell.count : 0
    }),
  }))

const csvValue = (value: string | number) => {
  const text = String(value)
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/**
 * 한 줄에 칸 하나: 범위(권역 합계·학교·학원), 이름, 항목, 값, 수. 수는 서버가 보낸 그대로(3명 미만은 '3명 미만').
 * 엑셀이 한글을 읽도록 BOM을 붙인다.
 */
export const reportCsv = (report: DemandReport): string => {
  const rows: Array<Array<string | number>> = [['범위', '이름', '항목', '값', '서로 다른 익명 계정 수']]
  const scope = regionLabel(report.region)
  rows.push(['권역 합계', scope, '전체', `최근 ${report.days}일`, countText(report.summary.requesters)])
  rows.push(['권역 합계', scope, '3명 미만이라 숨긴 학원', '', report.summary.providers_hidden])
  rows.push(['권역 합계', scope, '제외(하루 학원 7곳 이상)', '', report.flagged])
  for (const cell of report.summary.cells) rows.push(['권역 합계', scope, '요일·시각', `${dayName(cell.weekday)} ${cell.hour}시`, countText(cell.count)])
  for (const item of report.summary.breakdown) rows.push(['권역 합계', scope, dimLabel(item.dim), valueLabel(item.dim, item.value), countText(item.count)])
  for (const school of report.schools) rows.push(['학교', school.school_name, '전체', '', countText(school.count)])
  for (const provider of report.providers) {
    rows.push(['학원', provider.provider_name, '전체', [(provider.schools ?? []).join(' · '), distanceRange(provider.distance_min_m, provider.distance_max_m)].filter(Boolean).join(' / '), provider.count])
    for (const cell of provider.cells) rows.push(['학원', provider.provider_name, '요일·시각', `${dayName(cell.weekday)} ${cell.hour}시`, countText(cell.count)])
    for (const item of provider.breakdown) rows.push(['학원', provider.provider_name, dimLabel(item.dim), valueLabel(item.dim, item.value), countText(item.count)])
  }
  return '﻿' + rows.map((row) => row.map(csvValue).join(',')).join('\n') + '\n'
}

/** 운영자 알림 한 줄. 새 희망 시간은 권역·학원 수만, 3명 도달은 학원 이름까지. */
export const alertText = (alert: { kind: 'new' | 'threshold'; region: DemandRegion; providers: number | null; provider_name: string | null }): string =>
  alert.kind === 'threshold'
    ? `${alert.provider_name ?? '학원'}이(가) 익명 계정 3명에 닿았어요 · ${DEMAND_REGION_LABELS[alert.region]}`
    : `새 희망 시간 · ${DEMAND_REGION_LABELS[alert.region]} · 학원 ${alert.providers ?? 1}곳`
