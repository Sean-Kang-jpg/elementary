import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import { supabase } from '../../lib/supabase'
import { isEtlAdmin } from '../../services/monitoringService'
import {
  listChangeLog, listPartnerSubmissions, publishSubmission, schoolNames, setSubmissionStatus, unpublishProvider,
  type ChangeLogRow, type PartnerSubmissionRow, type SubmissionStatus,
} from '../../services/partnerService'
import { ROLE_LABELS } from '../../utils/partner/payload'
import { TRANSPORT_LABEL, gradeLine, sessionsLine, stopsLines } from '../../utils/partner/display'
import AdminTabs from './AdminTabs'
import PartnerLinkTools from './PartnerLinkTools'
import SchoolSearch from '../search/SchoolNameSearch'
import { getAcademiesNearSchool } from '../../services/dataService'
import type { AcademyAddress } from '../../types'
import { SignIn } from './EtlMonitoringPage'
import './etlMonitoring.css'
import './partnerAdmin.css'

type Access = 'loading' | 'signed-out' | 'forbidden' | 'ready'

const STATUS_LABELS: Record<SubmissionStatus, string> = { pending: '대기', contacted: '연락함', published: '반영', rejected: '반려' }
const ACTION_LABELS: Record<string, string> = { submit: '제출', status: '상태', publish: '반영', unpublish: '내림' }

interface Payload {
  provider?: { key?: string; name?: string; address?: string; realm?: string }
  school_id?: string
  grade_min?: number; grade_max?: number
  no_grade1_class?: boolean
  programs?: Array<{ title: string; sessions: Array<{ weekday: number; start: string; end: string }> }>
  transport?: { mode: keyof typeof TRANSPORT_LABEL; stops?: Array<{ school_id: string; weekday: number; time: string }> }
  note?: string
}

const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date())
const when = (iso: string) => new Intl.DateTimeFormat('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso))

/**
 * /admin/partner — 학원 정보 입력 검토(SQL 45). 대기 → 연락함 → 반영 | 반려. 연락처로 학원에 확인한 뒤 [반영]하면
 * 공개 값이 되고 provider_change_log에 전후가 남는다. 통화로 고친 값은 '고쳐서 반영'의 JSON을 고쳐 반영한다.
 */
export default function PartnerAdminPage() {
  const [session, setSession] = useState<Session | null>(null)
  const [access, setAccess] = useState<Access>('loading')
  const [rows, setRows] = useState<PartnerSubmissionRow[]>([])
  const [names, setNames] = useState<Record<string, string>>({})
  const [filter, setFilter] = useState<SubmissionStatus | 'all'>('pending')
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setError('')
    try {
      if (!(await isEtlAdmin())) { setAccess('forbidden'); return }
      const list = await listPartnerSubmissions()
      setRows(list)
      const ids = list.flatMap((row) => {
        const payload = (row.published_payload ?? row.payload) as Payload
        return [payload.school_id ?? '', ...(payload.transport?.stops ?? []).map((stop) => stop.school_id)]
      })
      setNames(await schoolNames(ids))
      setAccess('ready')
    } catch (loadError) {
      const code = loadError instanceof Error ? loadError.message : String(loadError)
      setError(code === 'not_deployed' ? 'partner_submissions 테이블이 아직 없습니다. SQL 33·45를 적용한 뒤 다시 열어 주세요.' : code)
      setAccess('ready')
    }
  }, [])

  useEffect(() => {
    document.title = '학원 입력 검토 | 어디초'
    void supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      if (data.session) void load()
      else setAccess('signed-out')
    })
    const { data: listener } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next)
      if (!next) setAccess('signed-out')
    })
    return () => listener.subscription.unsubscribe()
  }, [load])

  const counts = useMemo(() => rows.reduce<Record<string, number>>((acc, row) => ({ ...acc, [row.status]: (acc[row.status] ?? 0) + 1 }), {}), [rows])
  const shown = filter === 'all' ? rows : rows.filter((row) => row.status === filter)

  if (access === 'loading') return <main className="etl-center-state">연결 확인 중</main>
  if (access === 'signed-out' || !session) return <SignIn onSuccess={() => void load()} mark="학원" title="학원 입력 검토" />
  if (access === 'forbidden') {
    return <main className="etl-center-state"><div><h1>접근 권한 없음</h1><p>{session.user.email}</p><button type="button" onClick={() => void supabase.auth.signOut()}>로그아웃</button></div></main>
  }

  return (
    <main className="social-admin partner-admin">
      <header className="social-admin__header">
        <div><h1>학원 입력 검토</h1><AdminTabs /></div>
        <div className="partner-admin__top">
          <button type="button" onClick={() => void load()}>새로고침</button>
          <button type="button" onClick={() => void supabase.auth.signOut()}>로그아웃</button>
        </div>
      </header>
      <p className="partner-admin__help">학원이 /partner에 남긴 정보입니다. 남긴 연락처로 확인한 뒤 [반영]하면 학교 주변 기관 목록과 우리집 일정 학원 고르기에
        ‘학원 제공 · 어디초 확인 · 확인일’로 보입니다. 연락처는 처리 1년 뒤 지워집니다.</p>
      {error && <p className="social-admin__error" role="alert">{error}</p>}

      <LinkMaker />

      <div className="partner-admin__filters" role="group" aria-label="상태">
        {(['pending', 'contacted', 'published', 'rejected', 'all'] as const).map((status) => (
          <button key={status} type="button" aria-pressed={filter === status} onClick={() => setFilter(status)}>
            {status === 'all' ? `전체 ${rows.length}` : `${STATUS_LABELS[status]} ${counts[status] ?? 0}`}
          </button>
        ))}
      </div>

      {!shown.length && !error && <p className="partner-admin__help">이 상태의 제출이 없습니다.</p>}
      <div className="partner-admin__list">
        {shown.map((row) => <SubmissionCard key={row.submission_id} row={row} names={names} onChanged={load} onError={setError} />)}
      </div>
    </main>
  )
}

function SubmissionCard({ row, names, onChanged, onError }: {
  row: PartnerSubmissionRow; names: Record<string, string>; onChanged: () => Promise<void>; onError: (message: string) => void
}) {
  const payload = (row.published_payload ?? row.payload) as Payload
  const [note, setNote] = useState(row.operator_note ?? '')
  const [publishing, setPublishing] = useState(false)
  const [confirmedOn, setConfirmedOn] = useState(today())
  const [json, setJson] = useState(() => JSON.stringify(row.payload, null, 2))
  const [busy, setBusy] = useState(false)
  const [log, setLog] = useState<ChangeLogRow[] | null>(null)
  const schoolName = (id: string) => names[id] ?? id
  const stops = (payload.transport?.stops ?? []).map((stop) => ({ ...stop, school_name: schoolName(stop.school_id) }))

  const act = async (work: () => Promise<unknown>) => {
    setBusy(true)
    onError('')
    try { await work(); await onChanged() } catch (actError) {
      onError(`${row.provider_name}: ${actError instanceof Error ? actError.message : String(actError)}`)
    } finally { setBusy(false) }
  }
  const publish = () => act(async () => {
    let edited: Record<string, unknown> | null = null
    const original = JSON.stringify(row.payload, null, 2)
    if (json.trim() !== original.trim()) {
      try { edited = JSON.parse(json) } catch { throw new Error('고친 JSON을 읽지 못했습니다.') }
    }
    await publishSubmission(row.submission_id, edited, confirmedOn, note.trim() || null)
  })

  return (
    <article className="partner-admin__card" data-status={row.status}>
      <div className="partner-admin__card-head">
        <div>
          <h2>{row.provider_name}</h2>
          <small>{row.provider_key ?? `목록에 없음 · ${payload.provider?.realm ?? ''} · ${payload.provider?.address ?? ''}`}</small>
        </div>
        <span className={`partner-admin__status is-${row.status}`}>{STATUS_LABELS[row.status]}</span>
      </div>
      <dl className="partner-admin__facts">
        <dt>제출</dt><dd>{when(row.created_at)} · {ROLE_LABELS[row.submitter_role]}{payload.school_id ? ` · ${schoolName(payload.school_id)} 근처에서 찾음` : ''}</dd>
        <dt>연락처</dt>
        <dd>{row.contacts_purged_at ? '보관 기간이 지나 지웠습니다' : <>
          {row.contact_phone && <a href={`tel:${row.contact_phone}`}>{row.contact_phone.replace(/^(\d{2,3})(\d{3,4})(\d{4})$/, '$1-$2-$3')}</a>}
          {row.contact_email && <a href={`mailto:${row.contact_email}`}>{row.contact_email}</a>}
          {row.contact_instagram && <a href={`https://www.instagram.com/${row.contact_instagram}/`} target="_blank" rel="noopener noreferrer">@{row.contact_instagram}</a>}
        </>}</dd>
        <dt>초1 반</dt>
        <dd>{payload.no_grade1_class ? '초1 반은 없어요' : (payload.programs ?? []).map((program) => <span key={program.title}>{program.title} · {sessionsLine(program.sessions)}</span>)}</dd>
        <dt>대상</dt><dd>{gradeLine(payload.grade_min ?? null, payload.grade_max ?? null)}</dd>
        <dt>셔틀</dt>
        <dd>{payload.transport ? TRANSPORT_LABEL[payload.transport.mode] : '-'}{stopsLines(stops, payload.school_id).map((line) => <span key={line}>{line}</span>)}</dd>
        {payload.note && <><dt>남긴 말</dt><dd>{payload.note}</dd></>}
      </dl>

      {row.provider_key && <PartnerLinkTools academy={row.provider_key} school={payload.school_id} name={row.provider_name} />}

      <label className="partner-admin__note">운영 메모 (통화 내용, 1000자)
        <textarea value={note} maxLength={1000} rows={2} onChange={(event) => setNote(event.target.value)} />
      </label>

      {row.status === 'published' ? (
        <div className="partner-admin__actions">
          <span>반영됨 · {row.published_provider_key} · {row.reviewed_at ? when(row.reviewed_at) : ''}</span>
          <button type="button" disabled={busy || !row.published_provider_key} onClick={() => {
            if (window.confirm('이 학원의 학원 제공 정보를 부모 화면에서 내릴까요? 기록은 남습니다.')) void act(() => unpublishProvider(row.published_provider_key!, note.trim() || null))
          }}>반영 내리기</button>
        </div>
      ) : (
        <div className="partner-admin__actions">
          {row.status !== 'contacted' && <button type="button" disabled={busy} onClick={() => void act(() => setSubmissionStatus(row.submission_id, 'contacted', note.trim() || null))}>연락함</button>}
          {row.status !== 'pending' && <button type="button" disabled={busy} onClick={() => void act(() => setSubmissionStatus(row.submission_id, 'pending', note.trim() || null))}>대기로</button>}
          {row.status !== 'rejected' && <button type="button" disabled={busy} onClick={() => void act(() => setSubmissionStatus(row.submission_id, 'rejected', note.trim() || null))}>반려</button>}
          <button type="button" disabled={busy} onClick={() => void act(() => setSubmissionStatus(row.submission_id, row.status as Exclude<SubmissionStatus, 'published'>, note.trim() || null))}>메모 저장</button>
          {row.status !== 'rejected' && <button type="button" className="is-primary" disabled={busy} onClick={() => setPublishing(!publishing)} aria-expanded={publishing}>반영…</button>}
        </div>
      )}

      {publishing && row.status !== 'published' && (
        <div className="partner-admin__publish">
          <label>확인일 (부모 화면에 ‘M월 D일 확인’)
            <input type="date" value={confirmedOn} max={today()} onChange={(event) => setConfirmedOn(event.target.value)} />
          </label>
          <details>
            <summary>고쳐서 반영 (통화로 바뀐 값)</summary>
            <p>시각은 'HH:MM'(5분 단위), 요일 1=월. 목록에 없는 학원은 provider에 latitude·longitude를 넣어야 학교 주변에 보입니다.</p>
            <textarea value={json} rows={14} spellCheck={false} onChange={(event) => setJson(event.target.value)} />
          </details>
          <button type="button" className="is-primary" disabled={busy} onClick={() => void publish()}>{busy ? '반영 중' : '이대로 반영'}</button>
        </div>
      )}

      <button type="button" className="partner-admin__log-toggle" onClick={() => {
        if (log) { setLog(null); return }
        void listChangeLog(row.submission_id, row.published_provider_key ?? row.provider_key).then(setLog).catch((logError) => onError(String(logError)))
      }}>{log ? '기록 닫기' : '기록 보기'}</button>
      {log && (
        <ol className="partner-admin__log">
          {log.map((item) => (
            <li key={item.log_id}><b>{when(item.changed_at)} {ACTION_LABELS[item.action] ?? item.action}</b>{item.note ? ` · ${item.note}` : ''}
              {item.action === 'status' && <span> {JSON.stringify(item.before)} → {JSON.stringify(item.after)}</span>}
              {(item.action === 'publish' || item.action === 'unpublish') && (
                <details><summary>전후 보기</summary><pre>{JSON.stringify({ before: item.before, after: item.after }, null, 2)}</pre></details>
              )}
            </li>
          ))}
          {!log.length && <li>기록이 없습니다.</li>}
        </ol>
      )}
    </article>
  )
}

/** 아직 제출하지 않은 학원에 보낼 링크·QR: 학교를 고르고 주변 학원을 고른다(기획 3-0 '운영자가 먼저 연락'). */
function LinkMaker() {
  const [open, setOpen] = useState(false)
  const [school, setSchool] = useState<{ id: string; name: string } | null>(null)
  const [academies, setAcademies] = useState<AcademyAddress[] | null>(null)
  const [query, setQuery] = useState('')
  const [academy, setAcademy] = useState<{ key: string; name: string } | null>(null)
  const pickSchool = (id: string, name: string) => {
    setSchool({ id, name }); setAcademy(null); setAcademies(null)
    getAcademiesNearSchool(id).then(setAcademies).catch(() => setAcademies([]))
  }
  const seen = new Set<string>()
  const rows = (academies ?? []).flatMap((address) => address.institutions)
    .filter((item) => item.key && /^(neis|dojo):/.test(item.key) && item.name.includes(query.trim()))
    .filter((item) => (seen.has(item.key!) ? false : (seen.add(item.key!), true)))
    .sort((a, b) => a.name.localeCompare(b.name, 'ko')).slice(0, 40)
  return (
    <details className="partner-admin__maker" open={open} onToggle={(event) => setOpen((event.target as HTMLDetailsElement).open)}>
      <summary>학원에 보낼 링크·QR 만들기</summary>
      {!school ? <SchoolSearch onPick={(id, item) => pickSchool(id, item.school_name)} placeholder="학원 근처 초등학교" />
        : <p>{school.name} 주변 <button type="button" onClick={() => { setSchool(null); setAcademy(null) }}>학교 바꾸기</button></p>}
      {school && !academy && (
        <>
          <input value={query} placeholder="학원 이름 일부" onChange={(event) => setQuery(event.target.value)} />
          {academies === null ? <p>불러오는 중</p> : (
            <ul>{rows.map((item) => <li key={item.key}><button type="button" onClick={() => setAcademy({ key: item.key!, name: item.name })}>{item.name} <small>{item.type}</small></button></li>)}</ul>
          )}
        </>
      )}
      {school && (
        <>
          {academy && <p><b>{academy.name}</b> <button type="button" onClick={() => setAcademy(null)}>다시 고르기</button></p>}
          <PartnerLinkTools academy={academy?.key} school={school.id} name={academy?.name} />
        </>
      )}
    </details>
  )
}
