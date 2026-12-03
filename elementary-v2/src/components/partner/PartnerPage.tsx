import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Check, Plus, X } from 'lucide-react'
import SchoolSearch from '../search/SchoolNameSearch'
import ClassGrid from './ClassGrid'
import { getAcademiesNearSchool } from '../../services/dataService'
import { PartnerSubmitError, schoolNames, submitPartnerInfo } from '../../services/partnerService'
import { initAnalytics, track, trackPageView } from '../../utils/analytics'
import { readPartnerParams } from '../../utils/partner/links'
import { displaySchoolName } from '../../utils/schoolName'
import { PARTNER_WEEKDAYS, WEEKDAY_LABELS } from '../../utils/partner/grid'
import {
  GRADE_LABELS, PARTNER_STEPS, REALM_OPTIONS, ROLE_LABELS, buildSubmission, emptyDraft, gradeRangeLabel, stepProblems,
  submitErrorMessage, tapGrade, type PartnerDraft, type PartnerStep, type SubmitterRole, type TransportMode,
} from '../../utils/partner/payload'
import type { AcademyAddress } from '../../types'
import './partner.css'

const STEP_TITLES: Record<PartnerStep, string> = {
  provider: '어느 학원인가요?',
  classes: '초1이 들을 수 있는 반',
  shuttle: '학교에서 학원까지',
  contact: '확인 연락처',
}

const TRANSPORT_OPTIONS: Array<{ value: TransportMode; label: string }> = [
  { value: 'vehicle', label: '네, 차량이 학교 앞에 가요' },
  { value: 'walk_escort', label: '선생님이 걸어서 데리러 가요' },
  { value: 'none', label: '아니요, 아이가 직접 와요' },
]

// 개발 모드 StrictMode의 두 번 마운트에서도 진입 이벤트는 한 번만
let viewTracked = false

/**
 * /partner — 학원 정보 입력 1차(강비서 #39, 2026-11-29 대표님 결정). 로그인 없이 받고, 남긴 연락처로 운영자가
 * 확인한 뒤 반영한다(SQL 45). 휴대폰 360px 기준 한 화면 한 질문, 네 단계.
 */
export default function PartnerPage() {
  const [draft, setDraft] = useState<PartnerDraft>(emptyDraft)
  const [stepIndex, setStepIndex] = useState(0)
  const [shown, setShown] = useState<string[]>([])
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState('')
  const [done, setDone] = useState(false)
  const honeypot = useRef<HTMLInputElement>(null)
  const top = useRef<HTMLHeadingElement>(null)
  const step = PARTNER_STEPS[stepIndex]
  const update = (patch: Partial<PartnerDraft>) => { setDraft((prev) => ({ ...prev, ...patch })); setShown([]) }
  // 단계를 옮기면 앞 단계의 오류 문구를 지운다 — 그대로 두면 다음 단계 아래에 앞 단계 오류가 남는다.
  const goTo = (index: number) => { setShown([]); setSendError(''); setStepIndex(index) }

  useEffect(() => {
    document.title = '학원 정보 입력 | 어디초'
    const robots = document.createElement('meta')
    robots.name = 'robots'
    robots.content = 'noindex'
    document.head.appendChild(robots)
    const link = readPartnerParams(window.location.search)
    initAnalytics()
    if (!viewTracked) {
      viewTracked = true
      // page_view가 주소(utm_* 포함)를 그대로 싣는다
      trackPageView()
      track('partner_view', { entry: link.entry, prefilled: link.academy ? 'academy' : link.school ? 'school' : 'none' })
    }
    // 운영자가 보낸 링크·QR: 학교와 학원을 미리 고른다. 이름이 링크에 없으면 학교 주변 목록에서 찾는다
    let active = true
    if (link.academy && link.name) setDraft((prev) => ({ ...prev, provider: { key: link.academy, name: link.name! } }))
    if (link.school) {
      const school = link.school
      void schoolNames([school]).then((names) => {
        if (active && names[school]) setDraft((prev) => (prev.schoolId ? prev : { ...prev, schoolId: school, schoolName: displaySchoolName(names[school]) }))
      })
      if (link.academy && !link.name) {
        void getAcademiesNearSchool(school).then((rows) => {
          const found = rows.flatMap((row) => row.institutions).find((item) => item.key === link.academy)
          if (active && found) setDraft((prev) => (prev.provider ? prev : { ...prev, provider: { key: found.key, name: found.name } }))
        }).catch(() => {})
      }
    }
    return () => { active = false; robots.remove() }
  }, [])
  useEffect(() => { top.current?.focus({ preventScroll: false }); window.scrollTo(0, 0) }, [stepIndex, done])

  const next = async () => {
    const problems = stepProblems(draft, step)
    if (problems.length) { setShown(problems); return }
    if (stepIndex < PARTNER_STEPS.length - 1) { goTo(stepIndex + 1); return }
    if (honeypot.current?.value) { setDone(true); return }
    setSending(true)
    setSendError('')
    try {
      await submitPartnerInfo(buildSubmission(draft))
      track('partner_submit', { result: 'success', provider: draft.provider?.key ? 'listed' : 'new',
        has_grade1_class: draft.hasGrade1Class ? 'yes' : 'no', transport: draft.transport ?? 'unknown' })
      setDone(true)
    } catch (error) {
      const code = error instanceof PartnerSubmitError ? error.code : 'unknown'
      track('partner_submit', { result: 'fail', reason: code })
      setSendError(submitErrorMessage(code))
    } finally {
      setSending(false)
    }
  }

  if (done) {
    return (
      <main className="partner-page">
        <header className="partner-header"><a href="/" className="partner-brand">어디초</a><span>학원 정보 입력</span></header>
        <section className="partner-done" aria-labelledby="partner-done-title">
          <Check size={36} aria-hidden="true" className="partner-done__icon" />
          <h1 id="partner-done-title" ref={top} tabIndex={-1}>보내 주셔서 고맙습니다</h1>
          <p><strong>확인 연락 후 반영됩니다.</strong> 남겨 주신 연락처로 어디초가 연락드려 내용을 확인한 뒤, 학부모 화면에
            ‘학원 제공 · 어디초 확인’ 표시와 확인한 날짜를 붙여 보여 드려요.</p>
          <p className="partner-help">보통 영업일 2~3일 안에 연락드려요. 그 사이 바뀐 것이 있으면 연락 때 말씀해 주세요.</p>
          <a className="partner-button partner-button--ghost" href="/">어디초 둘러보기</a>
        </section>
      </main>
    )
  }

  return (
    <main className="partner-page">
      <header className="partner-header">
        <a href="/" className="partner-brand">어디초</a><span>학원 정보 입력</span>
      </header>
      {stepIndex === 0 && (
        <p className="partner-intro">초1 부모님이 하교 뒤 빈 시간을 채울 학원을 찾고 있어요. 초1 반 시간과 셔틀을 알려 주시면 확인 연락 뒤
          학교 주변 학원 목록과 우리집 일정에 보여 드려요. <b>무료 · 3분</b></p>
      )}
      <ol className="partner-progress" aria-label="입력 단계">
        {PARTNER_STEPS.map((item, index) => (
          <li key={item} aria-current={index === stepIndex ? 'step' : undefined} data-done={index < stepIndex || undefined}>
            <span>{index + 1}</span>{['학원', '초1 반', '셔틀', '연락처'][index]}
          </li>
        ))}
      </ol>

      <section className="partner-card" aria-labelledby="partner-step-title">
        <h1 id="partner-step-title" ref={top} tabIndex={-1}>{STEP_TITLES[step]}</h1>
        {step === 'provider' && <ProviderStep draft={draft} update={update} />}
        {step === 'classes' && <ClassesStep draft={draft} update={update} />}
        {step === 'shuttle' && <ShuttleStep draft={draft} update={update} />}
        {step === 'contact' && <ContactStep draft={draft} update={update} honeypot={honeypot} />}

        {shown.length > 0 && (
          <ul className="partner-problems" role="alert">{shown.map((text) => <li key={text}>{text}</li>)}</ul>
        )}
        {sendError && <p className="partner-problems" role="alert">{sendError}</p>}
      </section>

      <nav className="partner-nav" aria-label="단계 이동">
        {stepIndex > 0 && (
          <button type="button" className="partner-button partner-button--ghost" onClick={() => goTo(stepIndex - 1)}>
            <ArrowLeft size={16} aria-hidden="true" /> 이전
          </button>
        )}
        <button type="button" className="partner-button" disabled={sending} onClick={() => { void next() }}>
          {stepIndex === PARTNER_STEPS.length - 1 ? (sending ? '보내는 중…' : '보내기') : '다음'}
        </button>
      </nav>
    </main>
  )
}

type StepProps = { draft: PartnerDraft; update: (patch: Partial<PartnerDraft>) => void }

function ProviderStep({ draft, update }: StepProps) {
  const [academies, setAcademies] = useState<AcademyAddress[] | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [query, setQuery] = useState('')
  const [manual, setManual] = useState(Boolean(draft.provider && !draft.provider.key))

  useEffect(() => {
    if (!draft.schoolId) return
    let active = true
    setAcademies(null); setLoadError(false)
    getAcademiesNearSchool(draft.schoolId)
      .then((rows) => { if (active) setAcademies(rows) })
      .catch(() => { if (active) setLoadError(true) })
    return () => { active = false }
  }, [draft.schoolId])

  const rows = useMemo(() => {
    const seen = new Set<string>()
    const term = query.trim().toLocaleLowerCase()
    return (academies ?? []).flatMap((address) => address.institutions.map((institution) => ({ ...institution, distance: address.straight_distance_m })))
      .filter((item) => item.key && item.name && (!term || item.name.toLocaleLowerCase().includes(term)))
      .filter((item) => (seen.has(item.key!) ? false : (seen.add(item.key!), true)))
      .sort((a, b) => a.name.localeCompare(b.name, 'ko'))
  }, [academies, query])

  const picked = draft.provider?.key ? draft.provider : null
  if (picked) {
    return (
      <div className="partner-picked">
        <p className="partner-help">고른 학원</p>
        <div className="partner-chosen"><strong>{picked.name}</strong>{draft.schoolName && <small>{draft.schoolName} 근처</small>}
          <button type="button" className="partner-link" onClick={() => update({ provider: null })}>다시 고르기</button></div>
      </div>
    )
  }

  return (
    <div>
      {!draft.schoolId ? (
        <>
          <p className="partner-help">학원과 가까운 초등학교를 먼저 찾아 주세요. 그 주변 학원 목록에서 고를 수 있어요.</p>
          <SchoolSearch placeholder="가까운 초등학교 (예: 심곡초)"
            onPick={(schoolId, school) => update({ schoolId, schoolName: displaySchoolName(school.school_name, school.address) })} />
        </>
      ) : (
        <p className="partner-chosen"><strong>{draft.schoolName}</strong> 주변
          <button type="button" className="partner-link" onClick={() => { update({ schoolId: undefined, schoolName: undefined, provider: null }); setManual(false) }}>학교 바꾸기</button></p>
      )}

      {draft.schoolId && !manual && (
        <>
          <label className="partner-field">학원 이름
            <input type="search" value={query} placeholder="이름 일부만 적어도 돼요" onChange={(event) => setQuery(event.target.value)} />
          </label>
          {loadError ? <p className="partner-help">주변 학원 목록을 불러오지 못했어요. ‘목록에 없어요’로 직접 적어 주세요.</p>
            : academies === null ? <p className="partner-help" role="status">주변 학원을 찾고 있어요…</p>
              : (
                <ul className="partner-results" aria-label="주변 학원">
                  {rows.slice(0, 30).map((item) => (
                    <li key={item.key}>
                      <button type="button" onClick={() => update({ provider: { key: item.key, name: item.name } })}>
                        <strong>{item.name}</strong><small>{item.type}</small>
                      </button>
                    </li>
                  ))}
                  {!rows.length && <li className="partner-help">‘{query}’ 학원을 찾지 못했어요.</li>}
                </ul>
              )}
        </>
      )}

      {(draft.schoolId || manual) && !manual && (
        <button type="button" className="partner-link partner-link--block" onClick={() => { setManual(true); update({ provider: { name: '' } }) }}>
          목록에 없어요 · 직접 입력할게요
        </button>
      )}
      {!draft.schoolId && !manual && (
        <button type="button" className="partner-link partner-link--block" onClick={() => { setManual(true); update({ provider: { name: '' } }) }}>
          학교로 찾지 않고 직접 입력할게요
        </button>
      )}
      {manual && (
        <div className="partner-manual">
          <label className="partner-field">학원 이름
            <input value={draft.provider?.name ?? ''} maxLength={80} autoComplete="organization"
              onChange={(event) => update({ provider: { ...draft.provider, name: event.target.value } })} />
          </label>
          <label className="partner-field">주소 (도로명)
            <input value={draft.provider?.address ?? ''} maxLength={160} placeholder="예: 용인시 수지구 수지로 70-1"
              onChange={(event) => update({ provider: { name: draft.provider?.name ?? '', ...draft.provider, address: event.target.value } })} />
          </label>
          <fieldset className="partner-chips">
            <legend>분야</legend>
            {REALM_OPTIONS.map((realm) => (
              <button key={realm} type="button" aria-pressed={draft.provider?.realm === realm}
                onClick={() => update({ provider: { name: draft.provider?.name ?? '', ...draft.provider, realm } })}>{realm}</button>
            ))}
          </fieldset>
          <button type="button" className="partner-link" onClick={() => { setManual(false); update({ provider: null }) }}>목록에서 고를게요</button>
        </div>
      )}
    </div>
  )
}

function ClassesStep({ draft, update }: StepProps) {
  const [active, setActive] = useState(0)
  const program = draft.programs[Math.min(active, draft.programs.length - 1)]
  const setProgram = (patch: Partial<PartnerDraft['programs'][number]>) =>
    update({ programs: draft.programs.map((item, index) => (index === active ? { ...item, ...patch } : item)) })

  return (
    <div>
      <div className="partner-choice" role="radiogroup" aria-label="초1 반 여부">
        <label><input type="radio" name="grade1" checked={draft.hasGrade1Class === true} onChange={() => update({ hasGrade1Class: true })} /> 있어요</label>
        <label><input type="radio" name="grade1" checked={draft.hasGrade1Class === false} onChange={() => update({ hasGrade1Class: false })} /> 초1 반은 없어요</label>
      </div>

      {draft.hasGrade1Class && (
        <>
          {draft.programs.length > 1 && (
            <div className="partner-tabs" role="tablist" aria-label="반">
              {draft.programs.map((item, index) => (
                <button key={index} type="button" role="tab" aria-selected={index === active} onClick={() => setActive(index)}>
                  {item.title.trim() || `${index + 1}번째 반`}
                </button>
              ))}
            </div>
          )}
          <label className="partner-field">반 이름
            <input value={program.title} maxLength={60} placeholder="예: 초1 파닉스 A" onChange={(event) => setProgram({ title: event.target.value })} />
          </label>
          <p className="partner-help">칸을 눌러 수업 시간을 채우세요. 다시 누르면 빠져요.</p>
          <ClassGrid label={program.title || '이 반'} blocks={program.blocks} onChange={(blocks) => setProgram({ blocks })} />
          <div className="partner-row">
            <button type="button" className="partner-link" onClick={() => { update({ programs: [...draft.programs, { title: '', blocks: [] }] }); setActive(draft.programs.length) }}>
              <Plus size={14} aria-hidden="true" /> 반 하나 더</button>
            {draft.programs.length > 1 && (
              <button type="button" className="partner-link" onClick={() => { update({ programs: draft.programs.filter((_, index) => index !== active) }); setActive(0) }}>
                <X size={14} aria-hidden="true" /> 이 반 빼기</button>
            )}
          </div>
        </>
      )}

      <fieldset className="partner-chips partner-grades">
        <legend>받는 학년 <small>처음과 끝을 눌러 주세요</small></legend>
        {GRADE_LABELS.map((label, grade) => {
          const inRange = draft.gradeMin !== null && draft.gradeMax !== null && grade >= draft.gradeMin && grade <= draft.gradeMax
          return <button key={label} type="button" aria-pressed={inRange} onClick={() => update(tapGrade(draft.gradeMin, draft.gradeMax, grade))}>{label}</button>
        })}
        {draft.gradeMin !== null && <p className="partner-summary">{gradeRangeLabel(draft.gradeMin, draft.gradeMax)}</p>}
      </fieldset>
    </div>
  )
}

function ShuttleStep({ draft, update }: StepProps) {
  const [adding, setAdding] = useState(false)
  const setStop = (index: number, patch: Partial<PartnerDraft['stops'][number]>) =>
    update({ stops: draft.stops.map((stop, i) => (i === index ? { ...stop, ...patch } : stop)) })
  const choose = (mode: TransportMode) => {
    const stops = mode !== 'none' && !draft.stops.length && draft.schoolId
      ? [{ schoolId: draft.schoolId, schoolName: draft.schoolName ?? '', weekdays: [1, 2, 3, 4, 5], time: '' }]
      : draft.stops
    update({ transport: mode, stops })
  }

  return (
    <div>
      <p className="partner-help">초1 아이를 학교에서 학원까지 어떻게 데려오나요?</p>
      <div className="partner-choice partner-choice--stack" role="radiogroup" aria-label="셔틀">
        {TRANSPORT_OPTIONS.map((option) => (
          <label key={option.value}><input type="radio" name="transport" checked={draft.transport === option.value} onChange={() => choose(option.value)} /> {option.label}</label>
        ))}
      </div>

      {draft.transport && draft.transport !== 'none' && (
        <>
          <p className="partner-label">어느 학교 앞, 몇 시?</p>
          <ul className="partner-stops">
            {draft.stops.map((stop, index) => (
              <li key={`${stop.schoolId}-${index}`}>
                <div className="partner-stop__head"><strong>{stop.schoolName}</strong>
                  <button type="button" className="partner-icon" aria-label={`${stop.schoolName} 빼기`}
                    onClick={() => update({ stops: draft.stops.filter((_, i) => i !== index) })}><X size={16} aria-hidden="true" /></button></div>
                <div className="partner-days" role="group" aria-label={`${stop.schoolName} 요일`}>
                  {PARTNER_WEEKDAYS.slice(0, 5).map((day) => (
                    <button key={day} type="button" aria-pressed={stop.weekdays.includes(day)}
                      onClick={() => setStop(index, { weekdays: stop.weekdays.includes(day) ? stop.weekdays.filter((d) => d !== day) : [...stop.weekdays, day] })}>
                      {WEEKDAY_LABELS[day - 1]}</button>
                  ))}
                </div>
                <label className="partner-field partner-field--inline">학교 앞 시각
                  <input type="time" step={300} value={stop.time} onChange={(event) => setStop(index, { time: event.target.value })} />
                </label>
              </li>
            ))}
          </ul>
          <p className="partner-help">요일마다 시각이 다르면 같은 학교를 한 번 더 넣어 주세요.</p>
          {adding ? (
            <SchoolSearch placeholder="학교 이름" onPick={(schoolId, school) => {
              update({ stops: [...draft.stops, { schoolId, schoolName: displaySchoolName(school.school_name, school.address), weekdays: [], time: '' }] })
              setAdding(false)
            }} />
          ) : (
            <div className="partner-row">
              {draft.stops.length > 0 && (
                <button type="button" className="partner-link" onClick={() => update({ stops: [...draft.stops, { ...draft.stops[draft.stops.length - 1], weekdays: [], time: '' }] })}>
                  <Plus size={14} aria-hidden="true" /> 같은 학교 다른 시각</button>
              )}
              <button type="button" className="partner-link" onClick={() => setAdding(true)}><Plus size={14} aria-hidden="true" /> 다른 학교</button>
            </div>
          )}
          <p className="partner-help">노선·경유지·실시간 위치는 받지 않아요. 학교 앞 시각만 부모님께 보여요.</p>
        </>
      )}
    </div>
  )
}

function ContactStep({ draft, update, honeypot }: StepProps & { honeypot: React.RefObject<HTMLInputElement> }) {
  return (
    <div>
      <p className="partner-help">어디초가 직접 연락해 내용을 확인한 뒤 반영해요. <b>하나 이상</b> 남겨 주세요. 연락처는 부모님께 보이지 않아요.</p>
      <label className="partner-field">전화
        <input type="tel" inputMode="tel" autoComplete="tel" value={draft.phone} placeholder="010-0000-0000 또는 학원 대표번호"
          onChange={(event) => update({ phone: event.target.value })} />
      </label>
      <label className="partner-field">이메일
        <input type="email" autoComplete="email" value={draft.email} onChange={(event) => update({ email: event.target.value })} />
      </label>
      <label className="partner-field">인스타그램
        <input value={draft.instagram} placeholder="@아이디 또는 주소" autoCapitalize="none" onChange={(event) => update({ instagram: event.target.value })} />
      </label>
      {/* 사람에게는 보이지 않는 칸. 채워져 있으면 봇으로 보고 보내지 않는다 */}
      <input ref={honeypot} className="partner-trap" tabIndex={-1} autoComplete="off" aria-hidden="true" name="website" />

      <fieldset className="partner-chips">
        <legend>입력하시는 분</legend>
        {(Object.keys(ROLE_LABELS) as SubmitterRole[]).map((role) => (
          <button key={role} type="button" aria-pressed={draft.role === role} onClick={() => update({ role })}>{ROLE_LABELS[role]}</button>
        ))}
      </fieldset>

      <label className="partner-field">더 알릴 말 (선택)
        <textarea value={draft.note} maxLength={300} rows={2} placeholder="방학 시간표, 자리 여유 등" onChange={(event) => update({ note: event.target.value })} />
      </label>

      <div className="partner-consent">
        <p><b>개인정보 수집·이용 안내</b></p>
        <ul>
          <li>항목: 전화번호·이메일·인스타그램 중 남긴 것, 입력자 역할</li>
          <li>목적: 입력 내용 확인 연락, 반영 결과 안내</li>
          <li>보관: 반영·반려 처리 후 1년 뒤 삭제</li>
          <li>동의하지 않으실 수 있지만, 그러면 확인 연락을 할 수 없어 입력을 받을 수 없어요.</li>
        </ul>
        <label><input type="checkbox" checked={draft.consent} onChange={(event) => update({ consent: event.target.checked })} /> 위 내용에 동의해요</label>
        <a href="/privacy" target="_blank" rel="noopener">개인정보처리방침</a>
      </div>
    </div>
  )
}
