import { useEffect, useMemo, useRef, useState } from 'react'
import { getAcademiesNearSchool } from '../../services/dataService'
import { DemandError, mySentDemands, searchDemandProviders, submitDemandRequest, withdrawDemandRequests, type SentDemand } from '../../services/demandService'
import type { AcademyCategoryKey } from '../../utils/academyCategories'
import { trackDemandRequestFailure, trackDemandRequestOpen, trackDemandRequestSubmit, trackDemandRequestWithdraw, type DemandOpenFrom } from '../../utils/analytics'
import { candidatesFor, demandCandidates, distanceLabel, searchedCandidates, type DemandCandidate } from '../../utils/demand/candidates'
import {
  buildDemandRequest, DEMAND_GRADES, DEMAND_MAX_PROVIDERS, DEMAND_SUBJECTS, DRAFT_PROBLEM_TEXT, END_TIMES, gradeFromEntryYear,
  snapRange, START_TIMES, START_WHENS, TRANSPORT_NEEDS, type StartWhen, type TransportNeed,
} from '../../utils/demand/options'
import { readSavedAcademies } from '../../utils/savedAcademies'
import GapDialog from '../navigation/GapDialog'
import '../../styles/timetable-gap-map.css'
import './demand.css'

const DAYS = ['월', '화', '수', '목', '금']
const SHOWN = 8

const ERROR_TEXT: Record<DemandError['code'], string> = {
  rate_limited: '오늘은 더 보낼 수 없어요. 내일 다시 보내 주세요.',
  auth: '확인 단계에서 막혔어요. 잠시 뒤 다시 눌러 주세요.',
  network: '보내지 못했어요. 연결을 확인하고 다시 눌러 주세요.',
  invalid: '보낼 수 없는 값이 있어요. 학원·시간을 다시 골라 주세요.',
  not_deployed: '아직 준비 중인 기능이에요.',
}

const subjectLabel = (key: string) => DEMAND_SUBJECTS.find((item) => item.key === key)?.label ?? key
const slotLine = (slots: SentDemand['slots']) => {
  if (!slots?.length) return ''
  const sameTime = slots.every((slot) => slot.start === slots[0].start && slot.end === slots[0].end)
  return sameTime
    ? `${slots.map((slot) => DAYS[slot.weekday - 1]).join('·')} ${slots[0].start}–${slots[0].end}`
    : slots.map((slot) => `${DAYS[slot.weekday - 1]} ${slot.start}–${slot.end}`).join(', ')
}

/**
 * 희망 시간 알리기(SQL 49, 강비서 #63 C1). 모두 버튼으로 고른다 — 이름·연락처·메모 칸이 없다.
 * 학원에 언제 전할지는 정해지지 않았으므로(학원 직접 연락 보류) 문구는 전달 시점을 약속하지 않는다.
 */
export default function DemandRequestSheet({ school, entryYear, from, providerKey, initial, onClose }: {
  school: { id: string; name: string }
  entryYear: number | null
  from: DemandOpenFrom
  /** 학원 줄에서 열었으면 그 학원 키(미리 고름) */
  providerKey?: string
  /** 빈 시간에서 열었으면 그 요일·시각 */
  initial?: { weekday?: number; start?: string; end?: string }
  onClose: () => void
}) {
  const [candidates, setCandidates] = useState<DemandCandidate[] | null>(null)
  const [sent, setSent] = useState<SentDemand[]>([])
  const preset = providerKey ? [providerKey] : []
  const [providers, setProviders] = useState<string[]>(preset)
  const [subject, setSubject] = useState<AcademyCategoryKey | null>(null)
  const [grade, setGrade] = useState<number | null>(() => gradeFromEntryYear(entryYear))
  const [weekdays, setWeekdays] = useState<number[]>(initial?.weekday && initial.weekday <= 5 ? [initial.weekday] : [])
  const [range, setRange] = useState(() => snapRange(initial?.start ?? '14:00', initial?.end ?? (initial?.start ? initial.start : '15:00')))
  const [transport, setTransport] = useState<TransportNeed | null>(null)
  const [startWhen, setStartWhen] = useState<StartWhen | null>(null)
  const [limit, setLimit] = useState(SHOWN)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<DemandCandidate[] | null>(null)
  const [found, setFound] = useState<DemandCandidate[]>([])
  const opened = useRef(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<string[] | null>(null)

  useEffect(() => {
    // StrictMode(개발)의 두 번 실행에도 한 번만
    if (!opened.current) trackDemandRequestOpen({ from, school_id: school.id })
    opened.current = true
    let active = true
    const savedKeys = new Set(readSavedAcademies().map((item) => item.providerKey).filter((key): key is string => Boolean(key)))
    getAcademiesNearSchool(school.id)
      .then((academies) => {
        if (!active) return
        const list = demandCandidates(academies, savedKeys)
        setCandidates(list)
        // 학원 줄에서 열었고 그 학원 과목이 하나면 과목도 미리 고른다
        const picked = list.find((row) => row.key === providerKey)
        if (picked?.subjects.length === 1) setSubject(picked.subjects[0])
      })
      .catch(() => { if (active) setCandidates([]) })
    void mySentDemands(school.id).then((rows) => { if (active) setSent(rows) })
    return () => { active = false }
    // 시트가 열릴 때 한 번
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 이름 찾기: 2글자부터, 입력이 멈추고 0.3초 뒤. 검색어는 저장하지 않는다(찾기에만 쓴다)
  useEffect(() => {
    const text = query.trim()
    if (text.length < 2) { setResults(null); return }
    let active = true
    const timer = window.setTimeout(() => {
      void searchDemandProviders(text, school.id).then((rows) => { if (active) setResults(searchedCandidates(rows, candidates ?? [])) })
    }, 300)
    return () => { active = false; window.clearTimeout(timer) }
  }, [query, school.id, candidates])

  const shown = useMemo(() => {
    const nearby = candidatesFor(candidates ?? [], subject, providers)
    // 이름 찾기로 고른 주변 밖 학원은 목록 맨 앞에 남긴다
    return [...found.filter((row) => providers.includes(row.key) && !nearby.some((item) => item.key === row.key)), ...nearby]
  }, [candidates, subject, providers, found])
  const visible = shown.slice(0, limit)
  const nameOf = (key: string) => candidates?.find((row) => row.key === key)?.name ?? found.find((row) => row.key === key)?.name ?? key

  const toggleProvider = (key: string) => {
    setError('')
    setProviders((list) => list.includes(key) ? list.filter((item) => item !== key)
      : list.length >= DEMAND_MAX_PROVIDERS ? list : [...list, key])
  }

  const submit = async () => {
    const built = buildDemandRequest({ schoolId: school.id, providers, subject, grade, weekdays, start: range.start, end: range.end, transport, startWhen })
    if (!built.ok) { setError(DRAFT_PROBLEM_TEXT[built.problem]); return }
    setBusy(true)
    setError('')
    try {
      const rows = await submitDemandRequest(built.payload)
      const p = built.payload
      trackDemandRequestSubmit({ school_id: school.id, subject: p.subject, grade: p.grade, transport_need: p.transport_need,
        start_when: p.start_when, weekdays: p.slots.length, providers: p.providers.length, from })
      setDone(rows.map((row) => row.provider_name))
      setSent(await mySentDemands(school.id))
    } catch (submitError) {
      const code = submitError instanceof DemandError ? submitError.code : 'network'
      trackDemandRequestFailure({ error_code: code, from })
      setError(ERROR_TEXT[code])
    } finally {
      setBusy(false)
    }
  }

  const withdraw = async (rows: SentDemand[]) => {
    setBusy(true)
    setError('')
    try {
      const count = await withdrawDemandRequests(rows.map((row) => row.request_id))
      if (count) trackDemandRequestWithdraw({ school_id: school.id, providers: count })
      setSent(await mySentDemands(school.id))
    } catch {
      setError('취소하지 못했어요. 다시 눌러 주세요.')
    } finally {
      setBusy(false)
    }
  }

  const sentList = sent.length > 0 && <section className="demand-sent" data-testid="demand-sent" aria-label="이미 알린 희망 시간">
    <p><strong>이 브라우저에서 알린 희망 시간 {sent.length}</strong></p>
    <ul>{sent.map((row) => <li key={row.request_id}>
      <span><strong>{row.provider_name}</strong> · {subjectLabel(row.subject)}<br /><small>{slotLine(row.slots)}</small></span>
      <button type="button" disabled={busy} onClick={() => void withdraw([row])}>취소</button>
    </li>)}</ul>
  </section>

  if (done) {
    return <GapDialog title="희망 시간을 알렸어요" hint={school.name || undefined} onClose={onClose}>
      <div className="demand-done" data-testid="demand-done" role="status">
        <p>✓ {done.join(', ')}</p>
        <p>같은 시간을 원하는 가족 수를 어디초가 모아, 학원에 전할 자료로 써요. 학원이 답을 주거나 반을 연다는 약속은 아니에요.</p>
      </div>
      {sentList}
      {error && <p role="alert" className="demand-error">{error}</p>}
      <div className="gap-actions"><button type="button" className="gap-primary" onClick={onClose}>닫기</button></div>
    </GapDialog>
  }

  return <GapDialog title="희망 시간 알리기" hint={school.name || undefined} onClose={onClose}>
    <div className="gap-form demand-form" data-testid="demand-form">
      <p className="demand-lead">다니고 싶은 학원과 시간을 골라 주세요. 버튼만 고르면 돼요.</p>
      <fieldset><legend>과목</legend><div className="gap-chips">{DEMAND_SUBJECTS.map((item) => <button type="button" key={item.key}
        aria-pressed={subject === item.key} onClick={() => { setError(''); setSubject(subject === item.key ? null : item.key) }}>{item.label}</button>)}</div></fieldset>

      <fieldset><legend>학원 <small>· 최대 {DEMAND_MAX_PROVIDERS}곳 · {providers.length}곳 고름</small></legend>
        {candidates === null && <p className="demand-muted">주변 학원을 불러오는 중…</p>}
        {candidates !== null && !shown.length && <p className="demand-muted">{subject ? '이 과목으로 등록된 주변 학원이 없어요. 다른 과목을 골라 보세요.' : '주변 학원 자료가 없어요.'}</p>}
        <div className="demand-providers">{visible.map((row) => <button type="button" key={row.key} aria-pressed={providers.includes(row.key)}
          disabled={!providers.includes(row.key) && providers.length >= DEMAND_MAX_PROVIDERS} onClick={() => toggleProvider(row.key)}>
          <strong>{row.name}</strong>
          <span>{[row.saved ? '관심 학원' : '', row.district ?? '', row.type, distanceLabel(row.distance)].filter(Boolean).join(' · ')}</span>
        </button>)}</div>
        {shown.length > limit && <button type="button" className="demand-more" onClick={() => setLimit(limit + SHOWN)}>더 보기 ({Math.min(SHOWN, shown.length - limit)}곳 · 남은 {shown.length - limit}곳)</button>}
        <label className="demand-search">다른 학원 이름으로 찾기 <small>· 멀어도 돼요(셔틀) · 수원·용인</small>
          <input type="search" value={query} maxLength={30} placeholder="예: 태권도, 수학" autoComplete="off" enterKeyHint="search"
            data-testid="demand-search" onChange={(event) => setQuery(event.target.value)} /></label>
        {results !== null && !results.length && <p className="demand-muted">이 이름의 학원을 찾지 못했어요.</p>}
        {results !== null && results.length > 0 && <div className="demand-providers" data-testid="demand-search-results">{results.map((row) => <button type="button" key={row.key}
          aria-pressed={providers.includes(row.key)} disabled={!providers.includes(row.key) && providers.length >= DEMAND_MAX_PROVIDERS}
          onClick={() => { setFound((list) => list.some((item) => item.key === row.key) ? list : [...list, row]); toggleProvider(row.key) }}>
          <strong>{row.name}</strong>
          <span>{[row.district ?? '', row.type, distanceLabel(row.distance)].filter(Boolean).join(' · ')}</span>
        </button>)}</div>}
      </fieldset>

      <fieldset><legend>요일</legend><div className="gap-choices">{DAYS.map((day, index) => <button type="button" key={day}
        aria-pressed={weekdays.includes(index + 1)} aria-label={day + '요일'}
        onClick={() => setWeekdays((list) => list.includes(index + 1) ? list.filter((item) => item !== index + 1) : [...list, index + 1].sort())}>{day}</button>)}</div></fieldset>

      <div className="gap-form-row">
        <label>시작<select aria-label="시작" value={range.start} onChange={(event) => setRange(snapRange(event.target.value, range.end > event.target.value ? range.end : event.target.value))}>
          {START_TIMES.map((time) => <option key={time} value={time}>{time}</option>)}</select></label>
        <label>끝<select aria-label="끝" value={range.end} onChange={(event) => setRange({ ...range, end: event.target.value })}>
          {END_TIMES.filter((time) => time > range.start).map((time) => <option key={time} value={time}>{time}</option>)}</select></label>
      </div>

      <fieldset><legend>학년 <small>{entryYear ? '· 입학연도로 골라 뒀어요' : ''}</small></legend><div className="gap-chips">{DEMAND_GRADES.map((item) => <button type="button" key={item.key}
        aria-pressed={grade === item.key} onClick={() => setGrade(item.key)}>{item.label}</button>)}</div></fieldset>

      <fieldset><legend>오가는 방법</legend><div className="gap-chips">{TRANSPORT_NEEDS.map((item) => <button type="button" key={item.key}
        aria-pressed={transport === item.key} onClick={() => setTransport(item.key)}>{item.label}</button>)}</div></fieldset>

      <fieldset><legend>언제부터</legend><div className="gap-chips">{START_WHENS.map((item) => <button type="button" key={item.key}
        aria-pressed={startWhen === item.key} onClick={() => setStartWhen(item.key)}>{item.label}</button>)}</div></fieldset>

      <div className="gap-explanation demand-notice" data-testid="demand-notice">
        아이 이름·연락처는 받지 않아요. 같은 시간을 원하는 가족 수를 어디초가 모아, 학원에 전할 자료로 써요.
        학원이 답을 주거나 반을 연다는 약속은 아니에요. 고른 학교·학년·과목·요일·시간은 익명으로 1년 보관해요.{' '}
        <a href="/privacy" target="_blank" rel="noopener">개인정보처리방침 9항</a>
      </div>
      {providers.length > 0 && <p className="demand-muted">고른 학원: {providers.map(nameOf).join(', ')}</p>}
      {error && <p role="alert" className="demand-error">{error}</p>}
      <div className="gap-actions"><button type="button" className="gap-primary" data-testid="demand-submit" disabled={busy} onClick={() => void submit()}>
        {busy ? '보내는 중…' : '알리기'}</button></div>
    </div>
    {sentList}
  </GapDialog>
}
