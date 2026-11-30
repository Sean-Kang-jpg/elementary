import { useEffect, useState, type MouseEvent } from 'react'
import type { HomeShowcase, ShowcaseDay } from '../../utils/homeShelves'
import { timetablePath } from '../../utils/urlState'
import { laneCourseCount, segmentLabel, type ShowcaseWindow } from '../../utils/showcaseLabels'

// 막대 축: 정오~19시 (돌봄이 끝나는 시각까지)
const T0 = 12 * 60
const T1 = 19 * 60
const toMin = (value: string | null | undefined) => (value ? Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5)) : null)
const pct = (m: number) => ((Math.min(Math.max(m, T0), T1) - T0) / (T1 - T0)) * 100
const span = (from: number | null, to: number | null) =>
  from !== null && to !== null && to > from ? { left: `${pct(from)}%`, width: `${pct(to) - pct(from)}%` } : null
type Window = [number | null, number | null, string[]?]
const windowsOf = (list: ShowcaseWindow[] | undefined): Window[] => (list ?? []).map(([a, b, names]) => [toMin(a), toMin(b), names])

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

/**
 * 한 레인의 칸들과 이름표 하나. 이름표는 첫 칸에서 시작해 막대 끝까지 쓸 수 있다 — 칸이 짧아도 이름이 잘리지 않게
 * (레인마다 줄이 따로라 겹치지 않는다). 이름이 있으면 실제 강좌 이름, 없으면(옛 스냅샷) 종류 이름.
 */
const LaneSegments = ({ windows, className, kind, kindShort }: { windows: Window[]; className: string; kind: string; kindShort: string }) => {
  const drawn = windows.filter(([from, to]) => span(from, to))
  if (!drawn.length) return null
  const label = segmentLabel(drawn.flatMap(([, , names]) => names ?? []))
  const first = Math.min(...drawn.map(([from]) => from as number))
  return (
    <>
      {drawn.map(([from, to], index) => <Segment key={index} className={className} from={from} to={to} />)}
      <span className="showcase-lane-label" style={{ left: `${pct(first)}%` }} title={label ? `${kind}: ${label.all}` : undefined}>
        <b><span className="showcase-seg__full">{label?.full ?? kind}</span><span className="showcase-seg__short">{label?.short ?? kindShort}</span></b>
      </span>
    </>
  )
}

function DayRow({ day, careEnd }: { day: ShowcaseDay; careEnd: number | null }) {
  const dismissal = toMin(day.dismissal)
  // 옛 스냅샷(창 없음)은 방과후 종료 시각으로 한 칸만 그린다
  const lower: Window[] = day.afterschool ? windowsOf(day.afterschool) : [[dismissal, toMin(day.afterschoolEnd)]]
  const wide = windowsOf(day.afterschoolWide)
  const custom = windowsOf(day.custom)
  const lowerCount = laneCourseCount(day.afterschool)
  const wideCount = laneCourseCount(day.afterschoolWide)
  const customCount = laneCourseCount(day.custom) ?? day.customCourses
  // 강좌 이름이 실린 스냅샷은 저학년·전학년을 따로 센다. 옛 스냅샷은 예전처럼 방과후 합계 하나.
  const facts = lowerCount !== null || wideCount !== null
    ? [
        { key: 'after', text: `저학년 ${count(lowerCount ?? 0, '과목')}` },
        { key: 'wide', text: `전학년 ${count(wideCount ?? 0, '과목')}` },
        { key: 'custom', text: `맞춤형 ${count(customCount, '과목')}` },
      ]
    : [
        { key: 'after', text: `방과후 ${count(day.afterschoolCourses, '과목')}` },
        { key: 'custom', text: `맞춤형 ${count(customCount, '과목')}` },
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
          <LaneSegments windows={lower} className="showcase-seg--after" kind="방과후(저학년)" kindShort="저학년" />
        </span>
        <span className="showcase-day__lane" data-lane="wide">
          <LaneSegments windows={wide} className="showcase-seg--after-wide" kind="방과후(전학년)" kindShort="전학년" />
        </span>
        <span className="showcase-day__lane" data-lane="custom">
          <LaneSegments windows={custom} className="showcase-seg--custom" kind="맞춤형" kindShort="맞춤" />
        </span>
      </span>
    </li>
  )
}

/**
 * 홈 '우리 학교 오후' — 실제 학교 자료(대표 학교)로 요일마다 수업·돌봄·방과후·맞춤형을 칸 안에 이름을 써서 그리고,
 * 그 요일 강좌 수를 적는다(2026-11-29 대표님). 방과후는 저학년·전학년 레인을 나누고 칸 안에 실제 강좌 이름(A안). 색은 학교 상세 '초1 오후 한눈에'와 같다. 자료에 없는 값은 '자료 없음'.
 * 누르면 그 학교로 시간표를 연다.
 */
export default function HomeShowcaseCard({ showcase, onOpen }: { showcase: HomeShowcase; onOpen: (event: MouseEvent<HTMLAnchorElement>, href: string) => void }) {
  const { school } = showcase
  const careEnd = toMin(school.careEnd)
  const href = timetablePath(school.id)
  const careLabel = careEnd !== null ? `돌봄 ~${school.careEnd}` : '돌봄 자료 없음'
  const hasNames = school.days.some((day) => laneCourseCount(day.afterschool) !== null || laneCourseCount(day.afterschoolWide) !== null)

  return (
    <a href={href} className="showcase-card showcase-card--lanes" data-testid="home-school-example" onClick={(event) => onOpen(event, href)}>
      <span className="showcase-card__kicker">초1 오후 한눈에 · 실제 학교 자료</span>
      <strong>{school.name}</strong>
      <span className="showcase-legend-row" aria-hidden="true">
        <em data-kind="after">방과후(저학년)</em>
        <em data-kind="wide">방과후(전학년)</em>
        <em data-kind="custom">맞춤형</em>
        <em data-kind="care" data-missing={careEnd === null || undefined}>{careLabel}</em>
      </span>
      <span className="showcase-axis" aria-hidden="true">
        {[12, 14, 16, 18].map((hour) => <span key={hour} style={{ left: `${pct(hour * 60)}%` }}>{hour}시</span>)}
      </span>
      <ol className="showcase-days" aria-label={`${school.name} 요일별 하교, 저학년·전학년 방과후와 맞춤형 강좌 수, ${careLabel}`}>
        {school.days.map((day) => <DayRow key={day.label} day={day} careEnd={careEnd} />)}
      </ol>
      <small>강좌 수는 그 요일 1학년이 신청할 수 있는 강좌예요.{hasNames && ' 막대 안 이름은 학교가 공시한 실제 강좌예요(많으면 외 N).'} 전학년 반은 1학년도 듣지만 고학년 위주예요. 누르면 이 학교로 우리 집 일정을 짜요.</small>
    </a>
  )
}
