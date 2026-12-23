import { useEffect, useMemo, useState } from 'react'
import { CalendarPlus } from 'lucide-react'
import type { AcademyAddress } from '../../types'
import { getAcademiesNearSchool, getSchoolDayEstimate, getSchoolDetail } from '../../services/dataService'
import { funnelMeasurement } from '../../utils/analytics'
import { readFavorites } from '../../utils/favorites'
import { formatMinutes, schoolEntriesFromEstimate } from '../../utils/schedule/fromSchoolData'
import { deletePlan, readPlans, subscribePlans, upsertPlan, writePlans } from '../../utils/schedule/plans'
import type { ReturnAt } from '../../utils/schedule/starter'
import { LOCAL_TIME_ASSUMPTION, TYPE_DISMISSAL_FALLBACK, typeDismissal, typePresetEntries, typePresetStarter } from '../../utils/schedule/typePresets'
import { localTypeExample, type LocalExample } from '../../utils/schedule/typeLocalExample'
import type { ScheduleEntry, Weekday } from '../../utils/schedule/types'
import { trackTypeResultApply } from '../../utils/typeTestAnalytics'
import { findType, type TypeCode } from '../../utils/typeTest'
import { timetablePath } from '../../utils/urlState'
import { DAY_NAMES } from '../navigation/MyScheduleDay'
import SampleWeek from '../navigation/SampleWeek'
import SchoolSelection from '../search/SchoolSelection'

const formatDistance = (meters: number) => !Number.isFinite(meters) ? '' : meters < 1000 ? `${Math.round(meters / 10) * 10}m` : `${(meters / 1000).toFixed(1)}km`

function LocalNote({ example, failed }: { example: LocalExample | null; failed: boolean }) {
  if (failed) return <p className="type-local__note" role="status">주변 기관을 불러오지 못해 기본 예시를 보여 드려요.</p>
  if (!example) return <p className="type-local__note" role="status">학교 주변 기관을 확인하고 있어요…</p>
  if (example.status === 'not_applicable') return <p className="type-local__note">이 유형은 바깥 학원 없이 짜는 예시라 주변 기관을 넣지 않았어요.</p>
  if (example.status === 'none') return <p className="type-local__note" role="status">학교 800m 안에 이 유형에 맞는 공개자료 기관이 없어 기본 예시를 보여 드려요.</p>
  return <div className="type-local">
    {example.building && <p className="type-local__note">같은 주소(건물)에 기관 {example.building.count}곳이 모인 가장 가까운 곳이에요 · {formatDistance(example.building.distance)}</p>}
    <ul aria-label="예시에 넣은 주변 기관">
      {example.picks.map(item => <li key={item.slot}><span>{item.role}</span><strong>{item.name}</strong><small>{formatDistance(item.distance)}</small></li>)}
    </ul>
    <p className="type-local__note">학교에서 직선거리 800m 안의 공개자료(교육청·지자체 등록) 기관을 가까운 순으로 골랐어요. 추천이나 광고가 아니에요.
      수업 시각은 공개자료에 없어 <strong>{LOCAL_TIME_ASSUMPTION}</strong>이에요.</p>
  </div>
}

export default function TypeExample({ primary, code, schoolId, onSchoolChange, entryYear, returnAt }: {
  /** 내 결과. 공유 화면처럼 결과가 없으면 null. */
  primary: TypeCode | null
  /** 지금 골라 본 유형. */
  code: TypeCode
  /** 고른 학교. 결과 화면이 들고 있어 유형을 바꿔 봐도 그대로다. */
  schoolId: string | null
  onSchoolChange: (schoolId: string | null) => void
  entryYear: number | null
  returnAt: ReturnAt | null
}) {
  const [selectionOpen, setSelectionOpen] = useState(false)
  const [weekday, setWeekday] = useState<Weekday>(1)
  const [plans, setPlans] = useState(readPlans)
  const [loaded, setLoaded] = useState<{ id: string; name?: string; entries: ScheduleEntry[] } | null>(null)
  const [nearby, setNearby] = useState<{ id: string; academies: AcademyAddress[] | null } | null>(null)
  // 알림은 만든 유형에서만 보인다. 다른 유형 칩으로 바꾸면 지난 유형의 '담았어요'·'되돌리기'가 남지 않는다.
  const [noticeState, setNoticeState] = useState<{ code: TypeCode; text: string; schoolId?: string; undo?: () => void } | null>(null)
  const notice = noticeState?.code === code ? noticeState : null
  const setNotice = (next: { text: string; schoolId?: string; undo?: () => void } | null) => setNoticeState(next && { ...next, code })
  useEffect(() => subscribePlans(() => setPlans(readPlans())), [])
  useEffect(() => {
    if (!schoolId) return
    let current = true
    const favorite = readFavorites().find(item => item.kind === 'school' && item.id === schoolId)
    const name = favorite ? Promise.resolve(favorite.name) : getSchoolDetail(schoolId).then(school => school?.school_name).catch(() => undefined)
    const entries = getSchoolDayEstimate(schoolId, { allowDevFixture: false })
      .then(({ day }) => day ? schoolEntriesFromEstimate(day) : []).catch(() => [])
    void Promise.all([name, entries]).then(([schoolName, schoolEntries]) => {
      if (current) setLoaded({ id: schoolId, name: schoolName, entries: schoolEntries })
    })
    getAcademiesNearSchool(schoolId)
      .then(academies => { if (current) setNearby({ id: schoolId, academies }) })
      .catch(() => { if (current) setNearby({ id: schoolId, academies: null }) })
    return () => { current = false }
  }, [schoolId])

  const academies = nearby?.id === schoolId ? nearby.academies : undefined
  const local = useMemo(() => academies ? localTypeExample(code, academies) : null, [academies, code])
  const labels = local?.status === 'local' ? local.labels : undefined
  const typeName = findType(code)?.name ?? ''

  const ready = !schoolId || loaded?.id === schoolId
  const nearbyReady = !schoolId || nearby?.id === schoolId
  const published = loaded?.id === schoolId ? loaded.entries : []
  const loadedName = loaded?.id === schoolId ? loaded.name : undefined
  const plan = plans.plans.find(item => item.schoolId === schoolId)
  const actual = typeDismissal(weekday, plan?.entries ?? [], published)
  const dismissal = actual ?? TYPE_DISMISSAL_FALLBACK
  const candidates = typePresetEntries(code, weekday, dismissal, labels)
  const exampleSchool: ScheduleEntry = {
    id: 'type-example-school', label: '정규수업', kind: 'school', weekdays: [weekday],
    start: null, end: dismissal, evidence: 'estimated', participation: 'confirmed',
  }

  const apply = () => {
    if (!schoolId || !ready || !nearbyReady) return
    const store = readPlans()
    const previous = store.plans.find(item => item.schoolId === schoolId)
    const name = previous?.schoolName ?? readFavorites().find(item => item.kind === 'school' && item.id === schoolId)?.name ?? loadedName
    if (!name) {
      setSelectionOpen(true)
      setNotice({ text: '담을 학교를 골라 주세요.' })
      return
    }
    const existing = previous?.entries ?? []
    const latestDismissal = typeDismissal(weekday, existing, published) ?? TYPE_DISMISSAL_FALLBACK
    const additions = typePresetEntries(code, weekday, latestDismissal, labels).filter(entry => !existing.some(item => item.id === entry.id))
    if (!additions.length) {
      setNotice({ text: '이 요일에 새로 담을 후보 일정이 없어요.', schoolId })
      return
    }
    const starter = previous ? previous.starter : typePresetStarter(code, returnAt)
    const next = {
      ...previous, schoolId, schoolName: name, entryYear: previous ? previous.entryYear : entryYear,
      updatedAt: new Date().toISOString(), entries: [...existing, ...additions], ...(starter && { starter }),
    }
    try {
      funnelMeasurement.write(schoolId, previous ? 'edit' : 'create', () => writePlans(upsertPlan(store, next)))
    } catch {
      setNotice({ text: '시간표를 저장하지 못했어요. 브라우저 설정을 확인해 주세요.' })
      return
    }
    trackTypeResultApply(primary, code, additions.length, schoolId)
    setNotice({
      text: `${DAY_NAMES[weekday - 1]}요일에 후보 일정 ${additions.length}개를 담았어요.`, schoolId,
      undo: () => {
        const current = readPlans()
        const saved = current.plans.find(item => item.schoolId === schoolId)
        if (!saved || saved.updatedAt !== next.updatedAt || JSON.stringify(saved.entries) !== JSON.stringify(next.entries)
          || JSON.stringify(saved.starter) !== JSON.stringify(next.starter)) {
          setNotice({ text: '다른 곳에서 바뀐 일정은 되돌릴 수 없어요.', schoolId })
          return
        }
        try {
          writePlans(previous ? upsertPlan(current, previous) : deletePlan(current, schoolId))
          setNotice({ text: '후보 일정 담기를 되돌렸어요.' })
        } catch {
          setNotice({ text: '되돌리지 못했어요.', schoolId })
        }
      },
    })
  }

  return <section className="type-card type-example" aria-labelledby="type-example-title" data-type={code}>
    <p className="type-example__badge">{code === primary ? '내 결과' : primary ? '골라 본 유형' : '미리보기'}</p>
    <h2 id="type-example-title">{typeName} 예시 하루</h2>
    {!schoolId && <p className="type-example__note type-example__lead">학교를 먼저 골라 주세요. 그 학교 하교 시각과 주변 공개자료 기관으로 예시를 바꿔 보여 드려요.</p>}
    {(!schoolId || selectionOpen) && <SchoolSelection
      schoolId={schoolId} compact onChange={(id) => { onSchoolChange(id); setSelectionOpen(!id); setNotice(null) }} />}
    {schoolId && <div className="type-example__school">
      <span>{plan?.schoolName ?? readFavorites().find(item => item.kind === 'school' && item.id === schoolId)?.name ?? loadedName ?? (ready ? '학교를 다시 골라 주세요.' : '담을 학교 확인 중…')}</span>
      <button type="button" className="type-text-button" aria-expanded={selectionOpen} onClick={() => setSelectionOpen(!selectionOpen)}>
        학교 바꾸기
      </button>
    </div>}
    <div className="type-days" role="group" aria-label="볼 요일">
      {DAY_NAMES.map((day, index) => <button type="button" key={day} aria-pressed={weekday === index + 1}
        aria-label={day + '요일'} onClick={() => setWeekday((index + 1) as Weekday)}>{day}</button>)}
    </div>
    <p className="type-example__note" aria-live="polite">{ready
      ? `하교 ${formatMinutes(dismissal)}${actual === null ? ' · 예시 기준 시각' : ''}`
      : '학교 하교 시각을 확인하고 있어요…'}</p>
    {ready && <SampleWeek sampleDay={{ weekday, entries: [exampleSchool, ...candidates] }} label={`${typeName} 예시`}
      caption={`${typeName} 예시예요. 활동·소요 시간은 예시이고, 학원 수업 시각은 학원에 확인해 주세요.`} />}
    {schoolId && <LocalNote example={local} failed={academies === null} />}
    <button type="button" className="type-primary" onClick={apply} disabled={!schoolId || !ready || !nearbyReady}>
      <CalendarPlus size={19} aria-hidden="true" /> 내 시간표에 예시로 담기
    </button>
    {notice && <div className="type-example__notice">
      <p role="status">{notice.text}</p>
      <div className="type-actions">
        {notice.undo && <button type="button" className="type-text-button" onClick={notice.undo}>되돌리기</button>}
        {notice.schoolId && <a href={timetablePath(notice.schoolId)}>내 시간표 보기 →</a>}
      </div>
    </div>}
  </section>
}
