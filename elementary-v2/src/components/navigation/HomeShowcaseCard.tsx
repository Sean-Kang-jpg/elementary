import { useEffect, useState, type MouseEvent } from 'react'
import type { HomeShowcase, ShowcaseDay } from '../../utils/homeShelves'
import { timetablePath } from '../../utils/urlState'

// 막대 축: 정오~19시 (돌봄이 끝나는 시각까지)
const T0 = 12 * 60
const T1 = 19 * 60
const toMin = (value: string | null | undefined) => (value ? Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5)) : null)
const pct = (m: number) => ((Math.min(Math.max(m, T0), T1) - T0) / (T1 - T0)) * 100
const span = (from: number | null, to: number | null) =>
  from !== null && to !== null && to > from ? { left: `${pct(from)}%`, width: `${pct(to) - pct(from)}%` } : null
type Window = [number | null, number | null]
const windowsOf = (list: Array<[string, string]> | undefined): Window[] => (list ?? []).map(([a, b]) => [toMin(a), toMin(b)])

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

/** 막대 한 칸. 이름을 칸 안에 쓰고, 칸이 좁으면 줄임말, 더 좁으면 글자를 뺀다(CSS 컨테이너 쿼리). */
const Segment = ({ className, from, to, full, short }: { className: string; from: number | null; to: number | null; full?: string; short?: string }) => {
  const style = span(from, to)
  if (!style) return null
  return <span className={`showcase-seg ${className}`} style={style}>
    {full && <b><span className="showcase-seg__full">{full}</span><span className="showcase-seg__short">{short ?? full}</span></b>}
  </span>
}

const count = (value: number | null | undefined, unit: string) =>
  value === null || value === undefined ? '자료 없음' : value === 0 ? '없음' : `${value}${unit}`

function DayRow({ day, careEnd, careLabel }: { day: ShowcaseDay; careEnd: number | null; careLabel: string }) {
  const dismissal = toMin(day.dismissal)
  // 옛 스냅샷(창 없음)은 방과후 종료 시각으로 한 칸만 그린다
  const after = day.afterschool ? windowsOf(day.afterschool) : [[dismissal, toMin(day.afterschoolEnd)] as Window]
  const facts = [
    { key: 'after', text: `방과후 ${count(day.afterschoolCourses, '과목')}` },
    { key: 'custom', text: `맞춤형 ${count(day.customCourses, '과목')}` },
    { key: 'care', text: careLabel },
  ]
  return (
    <li className="showcase-day">
      <span className="showcase-day__head">
        <b>{day.label}</b>
        <span>{day.dismissal ? `하교 ${day.dismissal}` : '하교 자료 없음'}</span>
        {facts.map((fact) => <em key={fact.key} data-kind={fact.key} data-missing={fact.text.includes('자료 없음') || undefined}>{fact.text}</em>)}
      </span>
      <span className="showcase-day__bar" aria-hidden="true">
        <Segment className="showcase-seg--class" from={T0} to={dismissal} full="수업" />
        <span className="showcase-day__lane" data-lane="care">
          <Segment className="showcase-seg--care" from={dismissal} to={careEnd} full="돌봄" />
        </span>
        <span className="showcase-day__lane" data-lane="after">
          {windowsOf(day.afterschoolWide).map(([from, to], index) => <Segment key={`w${index}`} className="showcase-seg--after-wide" from={from} to={to} />)}
          {after.map(([from, to], index) => <Segment key={index} className="showcase-seg--after" from={from} to={to} full="방과후" short="방과" />)}
        </span>
        <span className="showcase-day__lane" data-lane="custom">
          {windowsOf(day.custom).map(([from, to], index) => <Segment key={index} className="showcase-seg--custom" from={from} to={to} full="맞춤형" short="맞춤" />)}
        </span>
      </span>
    </li>
  )
}

/**
 * 홈 '우리 학교 오후' — 실제 학교 자료(대표 학교)로 요일마다 수업·돌봄·방과후·맞춤형을 칸 안에 이름을 써서 그리고,
 * 그 요일 강좌 수를 적는다(2026-11-29 대표님). 색은 학교 상세 '초1 오후 한눈에'와 같다. 자료에 없는 값은 '자료 없음'.
 * 누르면 그 학교로 시간표를 연다.
 */
export default function HomeShowcaseCard({ showcase, onOpen }: { showcase: HomeShowcase; onOpen: (event: MouseEvent<HTMLAnchorElement>, href: string) => void }) {
  const { school } = showcase
  const careEnd = toMin(school.careEnd)
  const careLabel = careEnd !== null ? `돌봄 ~${school.careEnd}` : '돌봄 자료 없음'
  const href = timetablePath(school.id)
  const hasWide = school.days.some((day) => day.afterschoolWide?.length)

  return (
    <a href={href} className="showcase-card showcase-card--lanes" data-testid="home-school-example" onClick={(event) => onOpen(event, href)}>
      <span className="showcase-card__kicker">초1 오후 한눈에 · 실제 학교 자료</span>
      <strong>{school.name}</strong>
      <span className="showcase-axis" aria-hidden="true">
        {[12, 14, 16, 18].map((hour) => <span key={hour} style={{ left: `${pct(hour * 60)}%` }}>{hour}시</span>)}
      </span>
      <ol className="showcase-days" aria-label={`${school.name} 요일별 하교, 방과후·맞춤형 강좌 수, 돌봄 시간`}>
        {school.days.map((day) => <DayRow key={day.label} day={day} careEnd={careEnd} careLabel={careLabel} />)}
      </ol>
      <small>강좌 수는 그 요일 1학년이 신청할 수 있는 강좌예요.{hasWide && ' 빗금은 1학년도 듣는 전학년 반이에요.'} 누르면 이 학교로 우리 집 일정을 짜요.</small>
    </a>
  )
}
