import { supabase } from '../lib/supabase'
import { currentVoter, ensureVoter } from '../lib/voter'
import type { DemandRequestPayload } from '../utils/demand/options'
import type { DemandRegion } from '../utils/demand/pilot'
import type { DemandReport } from '../utils/demand/report'

/**
 * 희망 시간 알리기(SQL 49). 보낼 때만 익명 로그인(lib/voter.ts ensureVoter, Turnstile)을 만든다 — 보지만 하는 사람은
 * 계정이 생기지 않는다. 실패하면 화면과 GA4가 읽을 코드를 던진다.
 */
export type DemandErrorCode = 'rate_limited' | 'auth' | 'network' | 'invalid' | 'not_deployed'

export class DemandError extends Error {
  constructor(public code: DemandErrorCode, public reason: string = code) { super(reason) }
}

const MISSING = new Set(['PGRST202', 'PGRST205', '42P01', '42883'])

const toError = (error: { code?: string; message?: string }): DemandError => {
  if (MISSING.has(error.code ?? '')) return new DemandError('not_deployed')
  const reason = /demand:[a-z_]+/.exec(error.message ?? '')?.[0] ?? 'unknown'
  if (reason === 'demand:rate_limited' || reason === 'demand:busy') return new DemandError('rate_limited', reason)
  if (reason === 'demand:sign_in_required' || error.code === '42501') return new DemandError('auth', reason)
  if (reason.startsWith('demand:')) return new DemandError('invalid', reason)
  return new DemandError('network', error.message ?? 'unknown')
}

export interface SentDemand {
  request_id: string
  provider_key: string
  provider_name: string
  subject: string
  grade: number
  transport_need: string
  start_when: string
  updated_at: string
  slots: Array<{ weekday: number; start: string; end: string }> | null
}

export const submitDemandRequest = async (payload: DemandRequestPayload): Promise<Array<{ request_id: string; provider_key: string; provider_name: string }>> => {
  try {
    await ensureVoter()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // 익명 로그인이 꺼져 있으면 준비 중으로 본다
    throw new DemandError(/anonymous/i.test(message) ? 'not_deployed' : 'auth', message)
  }
  let result
  try {
    result = await supabase.rpc('submit_demand_request', { p_request: payload })
  } catch (error) {
    throw new DemandError('network', error instanceof Error ? error.message : String(error))
  }
  if (result.error) throw toError(result.error)
  return ((result.data as { requests?: unknown })?.requests ?? []) as Array<{ request_id: string; provider_key: string; provider_name: string }>
}

/** 이 브라우저(익명 계정)가 이 학교로 보낸 살아 있는 희망 시간. 계정이 없으면 서버를 부르지 않는다. */
export const mySentDemands = async (schoolId: string): Promise<SentDemand[]> => {
  if (!(await currentVoter())) return []
  const { data, error } = await supabase.rpc('my_demand_requests', { p_school_id: schoolId })
  if (error) return []
  return (data ?? []) as SentDemand[]
}

export interface ProviderSearchRow {
  provider_key: string
  name: string
  provider_type: string | null
  district: string | null
  distance_m: number | null
  subjects: unknown
}

/** 학원 이름으로 찾기(수원·용인 공개 학원 자료, 최대 20곳). 로그인 없이 부른다. 실패하면 빈 목록. */
export const searchDemandProviders = async (query: string, schoolId: string): Promise<ProviderSearchRow[]> => {
  const text = query.trim()
  if (text.length < 2) return []
  const { data, error } = await supabase.rpc('search_demand_providers', { p_query: text.slice(0, 30), p_school_id: schoolId })
  if (error) return []
  return (data ?? []) as ProviderSearchRow[]
}

export const withdrawDemandRequests = async (requestIds: string[]): Promise<number> => {
  const { data, error } = await supabase.rpc('withdraw_demand_request', { p_request_ids: requestIds })
  if (error) throw toError(error)
  return Number(data ?? 0)
}

export const demandAdminReport = async (region: DemandRegion | 'all', days: number): Promise<DemandReport> => {
  const { data, error } = await supabase.rpc('demand_admin_report', { p_region: region, p_days: days })
  if (error) throw toError(error)
  return data as DemandReport
}

export interface DemandAlert {
  alert_id: number
  kind: 'new' | 'threshold'
  region: DemandRegion
  providers: number | null
  provider_name: string | null
  created_at: string
  seen: boolean
}

/** 운영자 알림(새 희망 시간, 학원이 처음 3명에 닿음). 최근 100건과 안 본 수. */
export const demandAdminAlerts = async (): Promise<{ unseen: number; alerts: DemandAlert[] }> => {
  const { data, error } = await supabase.rpc('demand_admin_alerts')
  if (error) throw toError(error)
  return data as { unseen: number; alerts: DemandAlert[] }
}

export const markDemandAlertsSeen = async (): Promise<number> => {
  const { data, error } = await supabase.rpc('demand_admin_mark_alerts_seen')
  if (error) throw toError(error)
  return Number(data ?? 0)
}
