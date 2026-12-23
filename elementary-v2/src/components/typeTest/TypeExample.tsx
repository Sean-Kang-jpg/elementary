import { useEffect, useState } from 'react'
import { CalendarPlus, ChevronDown } from 'lucide-react'
import { getSchoolDayEstimate, getSchoolDetail } from '../../services/dataService'
import { funnelMeasurement } from '../../utils/analytics'
import { readFavorites } from '../../utils/favorites'
import { formatMinutes, schoolEntriesFromEstimate } from '../../utils/schedule/fromSchoolData'
import { deletePlan, readPlans, subscribePlans, upsertPlan, writePlans } from '../../utils/schedule/plans'
import type { ReturnAt } from '../../utils/schedule/starter'
import { TYPE_DISMISSAL_FALLBACK, typeDismissal, typePresetEntries, typePresetStarter } from '../../utils/schedule/typePresets'
import type { ScheduleEntry, Weekday } from '../../utils/schedule/types'
import { trackTypeResultApply } from '../../utils/typeTestAnalytics'
import type { TypeCode } from '../../utils/typeTest'
import { timetablePath } from '../../utils/urlState'
import { DAY_NAMES } from '../navigation/MyScheduleDay'
import SampleWeek from '../navigation/SampleWeek'
import SchoolSelection from '../search/SchoolSelection'

export default function TypeExample({ primary, initialSchool, entryYear, returnAt }: {
  primary: TypeCode
  initialSchool: string | null
  entryYear: number | null
  returnAt: ReturnAt | null
}) {
  const [schoolId, setSchoolId] = useState(initialSchool)
  const [selectionOpen, setSelectionOpen] = useState(false)
  const [weekday, setWeekday] = useState<Weekday>(1)
  const [plans, setPlans] = useState(readPlans)
  const [loaded, setLoaded] = useState<{ id: string; name?: string; entries: ScheduleEntry[] } | null>(null)
  const [notice, setNotice] = useState<{ text: string; schoolId?: string; undo?: () => void } | null>(null)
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
    return () => { current = false }
  }, [schoolId])

  const ready = !schoolId || loaded?.id === schoolId
  const published = loaded?.id === schoolId ? loaded.entries : []
  const loadedName = loaded?.id === schoolId ? loaded.name : undefined
  const plan = plans.plans.find(item => item.schoolId === schoolId)
  const actual = typeDismissal(weekday, plan?.entries ?? [], published)
  const dismissal = actual ?? TYPE_DISMISSAL_FALLBACK
  const candidates = typePresetEntries(primary, weekday, dismissal)
  const exampleSchool: ScheduleEntry = {
    id: 'type-example-school', label: '정규수업', kind: 'school', weekdays: [weekday],
    start: null, end: dismissal, evidence: 'estimated', participation: 'confirmed',
  }

  const apply = () => {
    if (!schoolId || !ready) return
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
    const additions = typePresetEntries(primary, weekday, latestDismissal).filter(entry => !existing.some(item => item.id === entry.id))
    if (!additions.length) {
      setNotice({ text: '이 요일에 새로 담을 후보 일정이 없어요.', schoolId })
      return
    }
    const starter = previous ? previous.starter : typePresetStarter(primary, returnAt)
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
    trackTypeResultApply(primary, additions.length, schoolId)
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

  return <section className="type-card type-example" aria-labelledby="type-example-apply">
    <h2 id="type-example-apply">이 유형의 하루를 내 시간표에 담기</h2>
    {(!schoolId || selectionOpen) && <SchoolSelection
      schoolId={schoolId} compact onChange={(id) => { setSchoolId(id); setSelectionOpen(!id); setNotice(null) }} />}
    {schoolId && <div className="type-example__school">
      <span>{plan?.schoolName ?? readFavorites().find(item => item.kind === 'school' && item.id === schoolId)?.name ?? loadedName ?? (ready ? '학교를 다시 골라 주세요.' : '담을 학교 확인 중…')}</span>
      <button type="button" className="type-text-button" aria-expanded={selectionOpen} onClick={() => setSelectionOpen(!selectionOpen)}>
        학교 바꾸기
      </button>
    </div>}
    <p className="type-example__note">학교와 요일을 골라 예시를 후보 일정으로 담아요.</p>
    <div className="type-days" role="group" aria-label="담을 요일">
      {DAY_NAMES.map((day, index) => <button type="button" key={day} aria-pressed={weekday === index + 1}
        aria-label={day + '요일'} onClick={() => setWeekday((index + 1) as Weekday)}>{day}</button>)}
    </div>
    <p className="type-example__note" aria-live="polite">{ready
      ? `하교 ${formatMinutes(dismissal)}${actual === null ? ' · 예시 기준 시각' : ''}`
      : '학교 하교 시각을 확인하고 있어요…'}</p>
    <button type="button" className="type-primary" onClick={apply} disabled={!schoolId || !ready}>
      <CalendarPlus size={19} aria-hidden="true" /> 내 시간표에 예시로 담기
    </button>
    {notice && <div className="type-example__notice">
      <p role="status">{notice.text}</p>
      <div className="type-actions">
        {notice.undo && <button type="button" className="type-text-button" onClick={notice.undo}>되돌리기</button>}
        {notice.schoolId && <a href={timetablePath(notice.schoolId)}>내 시간표 보기 →</a>}
      </div>
    </div>}
    <details>
      <summary>예시 시간표 미리보기 <ChevronDown size={17} aria-hidden="true" /></summary>
      {ready && <SampleWeek sampleDay={{ weekday, entries: [exampleSchool, ...candidates] }}
        caption="후보 일정의 활동·소요 시간은 예시예요." />}
    </details>
  </section>
}
