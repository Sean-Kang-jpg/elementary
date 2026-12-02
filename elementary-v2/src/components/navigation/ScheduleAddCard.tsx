import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import type { ScheduleEntry, Weekday } from '../../utils/schedule/types'
import type { CalendarChange, CalendarRange } from '../../utils/schedule/editing'
import { formatMinutes } from '../../utils/schedule/fromSchoolData'
import MyAfterschoolPicker, { type EntryDraft } from './MyAfterschoolPicker'
import MyScheduleAcademyPicker from './MyScheduleAcademyPicker'
import RepeatDays from './RepeatDays'
import { CalendarEntryForm } from './CalendarEntryDialog'
import { followLink } from '../content/contentLinks'
import { FRONTYARD_ENABLED } from '../../utils/features'
import { frontyardPath } from '../../utils/urlState'

export default function ScheduleAddCard({ schoolId, manualOnly, entries, range, onAdd, onRemove, onToggleDay, onSave, onChangeDay, onClose, onNavigate, onRepeat, onRemoveDay }: {
  manualOnly?: boolean
  schoolId: string; entries: ScheduleEntry[]; range: CalendarRange
  onNavigate?: (path: string) => void
  onAdd: (entry: ScheduleEntry) => boolean; onRemove: (id: string) => boolean
  onToggleDay: (entry: ScheduleEntry, weekday: Weekday) => boolean
  onSave: (change: CalendarChange) => ScheduleEntry | null
  onChangeDay: (weekday: Weekday) => void; onClose: () => void
  onRepeat: (id: string, from: Weekday, targets: Weekday[]) => boolean
  onRemoveDay: (id: string, weekday: Weekday) => boolean
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  const [mode, setMode] = useState<'school' | 'academy' | 'manual'>(manualOnly ? 'manual' : 'school')
  const [academy, setAcademy] = useState('')
  const [academyKey, setAcademyKey] = useState<string | undefined>()
  const [academyTime, setAcademyTime] = useState<{ start: string; end: string; title: string } | undefined>()
  const [feedback, setFeedback] = useState('')
  const [manualDraft, setManualDraft] = useState<EntryDraft | null>(null)
  // 학원·직접 입력은 저장한 뒤 카드를 닫지 않고 '다른 요일에도 넣기'를 보인다(2026-10-24).
  const [savedId, setSavedId] = useState<string | null>(null)
  // 폼은 저장 직후 onClose를 부른다. 그때는 아직 state가 옛값이라 ref로 본다.
  const justSaved = useRef(false)
  const markSaved = (id: string) => { justSaved.current = true; setSavedId(id) }
  const formClose = () => { if (!justSaved.current) onClose() }
  // 같은 요일에서 새 구간을 고르면 저장 완료 화면을 닫고 다시 고르게 한다.
  useEffect(() => { justSaved.current = false; setSavedId(null) }, [range.start, range.end])
  useEffect(() => { heading.current?.focus({ preventScroll: true }); heading.current?.scrollIntoView({ block: 'nearest' }) }, [])
  const save = (change: CalendarChange) => {
    if (mode === 'manual' && manualDraft) {
      const entry: ScheduleEntry = { id: manualDraft.id, label: change.label, kind: change.kind, weekdays: [change.weekday],
        start: change.start, end: change.end, evidence: 'estimated', participation: 'planned', transitionIn: 'unknown', term: 'semester',
        ...(manualDraft.requiresCare ? { requiresCare: true } : {}) }
      if (!onAdd(entry)) return null
      markSaved(entry.id); return entry
    }
    const saved = onSave(mode === 'academy' && academyKey ? { ...change, providerKey: academyKey } : change); if (saved) markSaved(saved.id); return saved
  }
  return <section className="my-add-card" aria-label={`${'월화수목금'[range.weekday - 1]}요일 일정 선택 카드`} onKeyDown={(event) => {
    if (event.key === 'Escape') { event.stopPropagation(); onClose() }
  }}>
    <div className="my-add-card__heading"><div><span>{formatMinutes(range.start)}–{formatMinutes(range.end)} · 선택한 구간</span><h4 ref={heading} tabIndex={-1}>{'월화수목금'[range.weekday - 1]}요일에 무엇을 할까요?</h4></div>
      <button type="button" className="my-button" aria-label="일정 선택 카드 닫기" onClick={onClose}><X size={18} aria-hidden="true" /></button></div>
    <label className="my-field">선택 요일<select value={range.weekday} onChange={(event) => onChangeDay(Number(event.target.value) as Weekday)}>{[1,2,3,4,5].map((day) => <option key={day} value={day}>{'월화수목금'[day - 1]}요일</option>)}</select></label>
    {onNavigate && FRONTYARD_ENABLED && <FrontyardLinks schoolId={schoolId} range={range} onNavigate={onNavigate} />}
    {!manualOnly && <div className="my-add-card__tabs" role="group" aria-label="추가할 일정 종류">
      <button type="button" aria-pressed={mode === 'school'} onClick={() => setMode('school')}>방과후·돌봄</button>
      <button type="button" aria-pressed={mode === 'academy'} onClick={() => setMode('academy')}>외부 학원</button>
      <button type="button" aria-pressed={mode === 'manual'} onClick={() => { setManualDraft(null); setMode('manual') }}>직접 입력</button>
    </div>}
    {savedId ? <div className="my-add-card__saved">
      <p><b>{entries.find((entry) => entry.id === savedId)?.label ?? '일정'}</b>을(를) {'월화수목금'[range.weekday - 1]}요일에 넣었어요.</p>
      <RepeatDays entry={entries.find((entry) => entry.id === savedId)} weekday={range.weekday} onRepeat={onRepeat} onRemoveDay={onRemoveDay} />
      <button type="button" className="my-button my-button--primary" onClick={onClose}>완료</button>
    </div> : <>
    {mode === 'school' && <MyAfterschoolPicker schoolId={schoolId} entries={entries} onAdd={onAdd} onRemove={onRemove}
      weekday={range.weekday} onToggleDay={(entry, weekday) => { const saved = onToggleDay(entry, weekday); setFeedback(saved ? '선택한 요일의 시간표에 반영했어요. 다른 과목·돌봄도 함께 선택할 수 있어요.' : '저장하지 못했어요. 다시 확인해 주세요.'); return saved }}
      onDraft={(draft) => { setManualDraft(draft); setMode('manual') }} onRepeat={onRepeat} onRemoveDay={onRemoveDay} />}
    {mode === 'academy' && <>
      <MyScheduleAcademyPicker schoolId={schoolId} weekday={range.weekday} onChoose={(label, key, time) => { setAcademy(label); setAcademyKey(key); setAcademyTime(time) }} />
      {academy && <div className="my-add-card__academy-time"><h5>{academy}</h5><p className="my-help">{academyTime
        ? `학원이 알려 준 '${academyTime.title}' 시간을 넣어 두었어요. 다니는 반이 다르면 고쳐 주세요.`
        : '학원을 골랐어요. 확인한 수업 시간을 직접 입력해 주세요.'}</p><CalendarEntryForm key={`${academy}-${range.weekday}-${academyTime?.start ?? ''}`} unknownTimes
        initialTimes={academyTime ? { start: academyTime.start, end: academyTime.end } : undefined} draft={{ ...range, label: academy, kind: 'personal' }} onSave={save} onClose={formClose} /></div>}
    </>}
    {mode === 'manual' && <CalendarEntryForm key={`${range.weekday}-${manualDraft?.id ?? ''}`} draft={{ ...range, label: manualDraft?.label ?? (manualOnly ? '픽업' : ''), kind: manualDraft?.kind ?? (manualDraft ? 'afterschool' : 'personal') }}
      initialTimes={manualDraft ? { start: manualDraft.start, end: manualDraft.end } : undefined} planningSelection={Boolean(manualDraft)} onSave={save} onClose={formClose} />}
    </>}
    <p className="my-help" role="status">{feedback}</p>
  </section>
}

/**
 * 빈 시간에서 배움·돌봄으로(인수인계서 5절). 둘러보기는 그 요일·시간과 겹치는 글만 보이고,
 * 알리기는 [찾아요] 쓰기를 같은 시간으로 채워 연다. 시간표는 건드리지 않는다.
 */
function FrontyardLinks({ schoolId, range, onNavigate }: { schoolId: string; range: CalendarRange; onNavigate: (path: string) => void }) {
  const slot = { weekday: range.weekday, start: formatMinutes(range.start), end: formatMinutes(range.end) }
  const browse = frontyardPath(schoolId, slot)
  const ask = frontyardPath(schoolId, slot, { write: true })
  return <div className="my-add-card__frontyard" aria-label="배움·돌봄에서 찾기">
    <p className="my-help">이 시간에 맞는 수업·돌봄을 배움·돌봄에서 찾거나 알릴 수 있어요.</p>
    <a className="my-button" href={browse} onClick={(event) => followLink(event, browse, onNavigate)}>주변 활동 둘러보기</a>
    <a className="my-button" href={ask} onClick={(event) => followLink(event, ask, onNavigate)}>원하는 활동 알리기</a>
  </div>
}
