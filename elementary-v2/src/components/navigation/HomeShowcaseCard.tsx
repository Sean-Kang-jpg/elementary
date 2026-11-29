import { useEffect, useState, type MouseEvent } from 'react'
import type { HomeShowcase } from '../../utils/homeShelves'
import { timetablePath } from '../../utils/urlState'

// 막대 축: 정오~19시 30분 (학교 상세 '초1 오후 한눈에'와 같다)
const T0 = 12 * 60
const T1 = 19 * 60 + 30
const toMin = (value: string | null | undefined) => (value ? Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5)) : null)
const pct = (m: number) => ((Math.min(Math.max(m, T0), T1) - T0) / (T1 - T0)) * 100
const span = (from: number | null, to: number | null) =>
  from !== null && to !== null && to > from ? { left: `${pct(from)}%`, width: `${pct(to) - pct(from)}%` } : null

/** 빌드가 쓴 대표 학교 스냅샷(dist/home-showcase.json). 개발 서버에는 파일이 없어 null이다. */
export const useShowcase = () => {
  const [data, setData] = useState<HomeShowcase | null>(null)
  useEffect(() => {
    let active = true
    fetch('/home-showcase.json')
      .then((response) => (response.ok ? response.json() : null))
      .then((json) => { if (active && json?.school) setData(json as HomeShowcase) })
      .catch(() => {})
    return () => { active = false }
  }, [])
  return data
}

const Lane = ({ kind, windows }: { kind: string; windows: Array<[number | null, number | null]> }) => (
  <span className={`showcase-lane showcase-lane--${kind}`}>
    {windows.map(([from, to], index) => span(from, to) && <span key={index} style={span(from, to)!} />)}
  </span>
)

/**
 * 홈 '우리 학교 오후' — 실제 학교 자료(대표 학교)로 요일마다 수업·돌봄·방과후·맞춤형을 나눠 그린다(2026-11-29 대표님).
 * 색은 학교 상세 '초1 오후 한눈에'와 같다(맞춤형 초록·방과후 주황·돌봄 남색). 자료에 없는 항목은 범례에 '자료 없음'.
 * 누르면 그 학교로 시간표를 연다.
 */
export default function HomeShowcaseCard({ showcase, onOpen }: { showcase: HomeShowcase; onOpen: (event: MouseEvent<HTMLAnchorElement>, href: string) => void }) {
  const { school } = showcase
  const careEnd = toMin(school.careEnd)
  // 옛 스냅샷(창 없음)은 방과후 종료 시각으로 한 칸만 그린다
  const windowsOf = (list: Array<[string, string]> | undefined) => (list ?? []).map(([a, b]) => [toMin(a), toMin(b)] as [number | null, number | null])
  const hasAfter = school.days.some((day) => day.afterschool?.length || (!school.hasSlots && day.afterschoolEnd))
  const hasCustom = school.days.some((day) => day.custom?.length)
  const href = timetablePath(school.id)
  const legend = [
    { kind: 'class', label: '수업', missing: false },
    { kind: 'care', label: careEnd !== null ? `돌봄 ~${school.careEnd}` : '돌봄', missing: careEnd === null },
    { kind: 'after', label: '방과후', missing: !hasAfter },
    { kind: 'custom', label: '맞춤형', missing: !hasCustom },
  ]

  return (
    <a href={href} className="showcase-card showcase-card--lanes" data-testid="home-school-example" onClick={(event) => onOpen(event, href)}>
      <span className="showcase-card__kicker">초1 오후 한눈에 · 실제 학교 자료</span>
      <strong>{school.name}</strong>
      <span className="showcase-axis" aria-hidden="true">
        {[12, 14, 16, 18].map((hour) => <span key={hour} style={{ left: `${pct(hour * 60)}%` }}>{hour}시</span>)}
      </span>
      <ol className="showcase-bars" aria-label={`${school.name} 요일별 수업, 돌봄, 방과후, 맞춤형 시간`}>
        {school.days.map((day) => {
          const dismissal = toMin(day.dismissal)
          const after = day.afterschool ? windowsOf(day.afterschool) : [[dismissal, toMin(day.afterschoolEnd)] as [number | null, number | null]]
          return (
            <li key={day.label} className="contents">
              <span className="showcase-bars__day">{day.label}</span>
              <span className="showcase-bars__track showcase-bars__track--lanes" aria-hidden="true">
                {span(T0, dismissal) && <span className="showcase-bars__class" style={span(T0, dismissal)!} />}
                <Lane kind="care" windows={[[dismissal, careEnd]]} />
                <Lane kind="after" windows={after} />
                <Lane kind="custom" windows={windowsOf(day.custom)} />
              </span>
              <span className="showcase-bars__end">{day.afterschoolEnd ?? day.dismissal ?? '–'}</span>
            </li>
          )
        })}
      </ol>
      <span className="showcase-legend" aria-label="범례">
        {legend.map((item) => <span key={item.kind} data-missing={item.missing || undefined}>
          <i className={`showcase-swatch showcase-swatch--${item.kind}`} aria-hidden="true" />{item.label}{item.missing ? ' · 자료 없음' : ''}
        </span>)}
      </span>
      <small>누르면 이 학교로 우리 집 일정을 짜요</small>
    </a>
  )
}
