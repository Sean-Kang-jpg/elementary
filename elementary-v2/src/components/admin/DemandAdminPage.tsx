import { useCallback, useEffect, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import { supabase } from '../../lib/supabase'
import { isEtlAdmin } from '../../services/monitoringService'
import { DemandError, demandAdminAlerts, demandAdminReport, markDemandAlertsSeen, type DemandAlert } from '../../services/demandService'
import { DEMAND_REGION_LABELS, type DemandRegion } from '../../utils/demand/pilot'
import {
  alertText, cellGrid, countText, dayName, DEMAND_HOURS, dimLabel, distanceRange, HIDDEN, regionLabel, reportCsv, valueLabel,
  type DemandBreakdown, type DemandCell, type DemandReport,
} from '../../utils/demand/report'
import AdminTabs from './AdminTabs'
import { SignIn } from './EtlMonitoringPage'
import './etlMonitoring.css'
import './partnerAdmin.css'
import './demandAdmin.css'

type Access = 'loading' | 'signed-out' | 'forbidden' | 'ready'
const REGIONS: Array<DemandRegion | 'all'> = ['all', 'gwanggyo_sanghyeon', 'seongbok']
const PERIODS = [7, 30, 90, 365]

/**
 * /admin/demand — 희망 시간 집계(SQL 49 demand_admin_report). 수는 '서로 다른 익명 계정 수'이고, 3명 미만 칸은
 * 서버가 숫자를 보내지 않는다. 학원에 보여 주는 화면이 아니다(학원 직접 연락 보류 중).
 */
export default function DemandAdminPage() {
  const [session, setSession] = useState<Session | null>(null)
  const [access, setAccess] = useState<Access>('loading')
  const [region, setRegion] = useState<DemandRegion | 'all'>('all')
  const [days, setDays] = useState(30)
  const [report, setReport] = useState<DemandReport | null>(null)
  const [error, setError] = useState('')
  const [alerts, setAlerts] = useState<{ unseen: number; alerts: DemandAlert[] } | null>(null)

  const load = useCallback(async (nextRegion: DemandRegion | 'all', nextDays: number) => {
    setError('')
    try {
      if (!(await isEtlAdmin())) { setAccess('forbidden'); return }
      setReport(await demandAdminReport(nextRegion, nextDays))
      setAlerts(await demandAdminAlerts().catch(() => null))
      setAccess('ready')
    } catch (loadError) {
      setReport(null)
      setError(loadError instanceof DemandError && loadError.code === 'not_deployed'
        ? 'demand_admin_report 함수가 아직 없습니다. SQL 49를 적용한 뒤 다시 열어 주세요.'
        : loadError instanceof Error ? loadError.message : String(loadError))
      setAccess('ready')
    }
  }, [])

  useEffect(() => {
    document.title = '희망 시간 집계 | 어디초'
    void supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      if (data.session) void load('all', 30)
      else setAccess('signed-out')
    })
    const { data: listener } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next)
      if (!next) setAccess('signed-out')
    })
    return () => listener.subscription.unsubscribe()
  }, [load])

  useEffect(() => {
    document.title = alerts?.unseen ? `(${alerts.unseen}) 희망 시간 집계 | 어디초` : '희망 시간 집계 | 어디초'
  }, [alerts])

  const pick = (nextRegion: DemandRegion | 'all', nextDays: number) => {
    setRegion(nextRegion)
    setDays(nextDays)
    void load(nextRegion, nextDays)
  }

  const download = () => {
    if (!report) return
    const blob = new Blob([reportCsv(report)], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `demand-${report.region}-${report.days}d-${report.generated_at.slice(0, 10)}.csv`
    link.click()
    URL.revokeObjectURL(url)
  }

  if (access === 'loading') return <main className="etl-center-state">연결 확인 중</main>
  if (access === 'signed-out' || !session) return <SignIn onSuccess={() => void load(region, days)} mark="수요" title="희망 시간 집계" />
  if (access === 'forbidden') {
    return <main className="etl-center-state"><div><h1>접근 권한 없음</h1><p>{session.user.email}</p><button type="button" onClick={() => void supabase.auth.signOut()}>로그아웃</button></div></main>
  }

  return (
    <main className="social-admin partner-admin demand-admin">
      <header className="social-admin__header">
        <div><h1>희망 시간 집계</h1><AdminTabs /></div>
        <div className="partner-admin__top">
          <button type="button" onClick={() => void load(region, days)}>새로고침</button>
          <button type="button" disabled={!report} onClick={download}>CSV 내려받기</button>
          <button type="button" onClick={() => void supabase.auth.signOut()}>로그아웃</button>
        </div>
      </header>
      <p className="partner-admin__help">부모가 우리집 일정의 빈 시간이나 학교 주변 기관 목록에서 보낸 희망 시간입니다. 수는 서로 다른 익명 계정(브라우저) 수이며
        사람 수와 같지 않습니다. 개인을 짐작하지 못하게 <strong>3명 미만 칸은 서버가 숫자를 보내지 않고 ‘{HIDDEN}’</strong>으로 보입니다. 학원별 카드는 3명 이상인 학원만
        나오고, 나머지는 권역 합계에만 들어갑니다. 하루에 학원 7곳 이상을 고른 계정은 집계에서 뺍니다. 학원은 학교에서 멀어도 받으며(셔틀) ‘학교에서 거리’ 구간으로 나눠 봅니다. 학원 직접 연락이 보류 중이라 학원에 보내는 화면은 없습니다.</p>
      {error && <p className="social-admin__error" role="alert">{error}</p>}

      {alerts && <section className="partner-admin__card demand-admin__alerts" data-testid="demand-admin-alerts" aria-label="알림">
        <div className="partner-admin__card-head">
          <h2>알림 {alerts.unseen > 0 && <span className="partner-admin__status">새 {alerts.unseen}</span>}</h2>
          <button type="button" disabled={!alerts.unseen} onClick={() => void markDemandAlertsSeen().then(() => demandAdminAlerts()).then(setAlerts).catch(() => undefined)}>모두 확인</button>
        </div>
        <p className="partner-admin__help">새 희망 시간이 들어올 때(권역·학원 수만)와 한 학원이 처음 익명 계정 3명에 닿을 때 남습니다. 이 화면을 열거나 새로고침할 때 갱신됩니다.</p>
        {!alerts.alerts.length && <p className="partner-admin__help">아직 알림이 없습니다.</p>}
        <ul className="demand-admin__alert-list">{alerts.alerts.slice(0, 20).map((alert) => <li key={alert.alert_id} data-kind={alert.kind} data-seen={alert.seen}>
          <span>{alertText(alert)}</span><small>{new Date(alert.created_at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</small></li>)}</ul>
      </section>}

      <div className="partner-admin__filters" role="group" aria-label="권역">
        {REGIONS.map((item) => <button key={item} type="button" aria-pressed={region === item} onClick={() => pick(item, days)}>{item === 'all' ? '두 권역 전체' : DEMAND_REGION_LABELS[item]}</button>)}
      </div>
      <div className="partner-admin__filters" role="group" aria-label="기간">
        {PERIODS.map((item) => <button key={item} type="button" aria-pressed={days === item} onClick={() => pick(region, item)}>최근 {item}일</button>)}
      </div>

      {report && <>
        <section className="partner-admin__card demand-admin__summary" data-testid="demand-admin-summary">
          <h2>{regionLabel(report.region)} 합계 · 최근 {report.days}일</h2>
          <dl className="demand-admin__numbers">
            <div><dt>보낸 익명 계정</dt><dd>{countText(report.summary.requesters)}</dd></div>
            <div><dt>카드로 보이는 학원</dt><dd>{report.summary.providers_shown}</dd></div>
            <div><dt>3명 미만이라 숨긴 학원</dt><dd>{report.summary.providers_hidden}</dd></div>
            <div><dt>제외한 계정</dt><dd>{report.flagged}</dd></div>
          </dl>
          <Grid cells={report.summary.cells} />
          <Breakdown items={report.summary.breakdown} />
          <h3>학교별</h3>
          <ul className="demand-admin__schools">{report.schools.map((school) => <li key={school.school_id}>
            <span>{school.school_name} <small>{DEMAND_REGION_LABELS[school.region]}</small></span><strong>{countText(school.count)}</strong></li>)}</ul>
        </section>

        {!report.providers.length && <p className="partner-admin__help">3명 이상이 고른 학원이 아직 없습니다.</p>}
        <div className="partner-admin__list">
          {report.providers.map((provider) => <section key={provider.provider_key} className="partner-admin__card" data-testid="demand-admin-provider">
            <div className="partner-admin__card-head">
              <div><h2>{provider.provider_name}</h2><small>{[provider.provider_key, (provider.schools ?? []).join(' · '), distanceRange(provider.distance_min_m, provider.distance_max_m)].filter(Boolean).join(' · ')}</small></div>
              <span className="partner-admin__status is-published">{provider.count}명</span>
            </div>
            <Grid cells={provider.cells} />
            <Breakdown items={provider.breakdown} />
          </section>)}
        </div>
        <p className="partner-admin__help">만든 때 {new Date(report.generated_at).toLocaleString('ko-KR')}</p>
      </>}
    </main>
  )
}

function Grid({ cells }: { cells: DemandCell[] }) {
  return (
    <div className="demand-admin__grid-wrap">
      <table className="demand-admin__grid">
        <caption>요일 × 시각(그 시간과 겹치는 희망 시간)</caption>
        <thead><tr><th scope="col">요일</th>{DEMAND_HOURS.map((hour) => <th key={hour} scope="col">{hour}시</th>)}</tr></thead>
        <tbody>{cellGrid(cells).map((row) => <tr key={row.weekday}><th scope="row">{dayName(row.weekday)}</th>
          {row.counts.map((count, index) => <td key={index} data-level={count === null ? 'hidden' : count === 0 ? 'zero' : count >= 10 ? 'high' : 'some'}
            title={count === null ? HIDDEN : `${count}명`}>{count === null ? '·' : count || ''}</td>)}</tr>)}</tbody>
      </table>
    </div>
  )
}

function Breakdown({ items }: { items: DemandBreakdown[] }) {
  const dims = [...new Set(items.map((item) => item.dim))]
  if (!dims.length) return null
  return (
    <dl className="demand-admin__breakdown">
      {dims.map((dim) => <div key={dim}><dt>{dimLabel(dim)}</dt><dd>{items.filter((item) => item.dim === dim)
        .map((item) => <span key={item.value}>{valueLabel(dim, item.value)} <strong>{countText(item.count)}</strong></span>)}</dd></div>)}
    </dl>
  )
}
