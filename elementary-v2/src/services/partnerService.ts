import { supabase } from '../lib/supabase'
import { ensureVoter } from '../lib/voter'
import type { buildSubmission } from '../utils/partner/payload'

/**
 * 학원 입력 제출(SQL 45 submit_partner_info). 익명 로그인(Turnstile 캡차가 붙는다, lib/voter.ts) 뒤 함수를 부른다.
 * 실패하면 화면이 읽을 코드(partner:*, not_deployed, captcha, unknown)를 던진다.
 */
export class PartnerSubmitError extends Error {
  constructor(public code: string) { super(code) }
}

const MISSING = new Set(['PGRST202', 'PGRST205', '42P01', '42883'])

export const submitPartnerInfo = async (submission: ReturnType<typeof buildSubmission>): Promise<string> => {
  try {
    await ensureVoter()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // 익명 로그인이 꺼져 있으면(SQL 45 적용 전 상태) 준비 중으로 본다
    throw new PartnerSubmitError(/anonymous/i.test(message) ? 'not_deployed' : /turnstile|captcha/i.test(message) ? 'captcha' : 'unknown')
  }
  const { data, error } = await supabase.rpc('submit_partner_info', { p_submission: submission })
  if (error) {
    if (MISSING.has(error.code ?? '')) throw new PartnerSubmitError('not_deployed')
    const code = /partner:[a-z_0-9]+/.exec(error.message ?? '')?.[0]
    throw new PartnerSubmitError(code ?? 'unknown')
  }
  return String(data)
}

// ---------------------------------------------------------------------------
// 부모 화면: 반영된 학원 (SQL 45 partner_profiles_near_school)
// ---------------------------------------------------------------------------

export interface PartnerSession { weekday: number; start: string; end: string }
export interface PartnerProgramView { program_id: string; title: string; grade_min: number | null; grade_max: number | null; sessions: PartnerSession[] }
export interface PartnerStopView { school_id: string; school_name: string; weekday: number; time: string }
export interface PartnerProfile {
  provider_key: string
  name: string
  provider_type: string
  realm: string | null
  distance_m: number | null
  confirmed_on: string
  serves_school: boolean
  grade_min: number | null
  grade_max: number | null
  programs: PartnerProgramView[]
  transport: { mode: 'none' | 'walk_escort' | 'vehicle'; confirmed_on: string; stops: PartnerStopView[] } | null
}

const profileRequests = new Map<string, Promise<PartnerProfile[]>>()

/** 학교 주변 반영된 학원. SQL 45 적용 전이거나 실패하면 빈 목록(화면은 공개자료만 보인다). */
export const getPartnerProfiles = (schoolId: string): Promise<PartnerProfile[]> => {
  const cached = profileRequests.get(schoolId)
  if (cached) return cached
  const request = Promise.resolve(supabase.rpc('partner_profiles_near_school', { p_school_id: schoolId }))
    .then(({ data, error }) => (error ? [] : ((data ?? []) as PartnerProfile[])))
    .catch(() => [] as PartnerProfile[])
  profileRequests.set(schoolId, request)
  return request
}

// ---------------------------------------------------------------------------
// 운영자 검토 (/admin/partner)
// ---------------------------------------------------------------------------

export type SubmissionStatus = 'pending' | 'contacted' | 'published' | 'rejected'
export interface PartnerSubmissionRow {
  submission_id: string
  provider_key: string | null
  provider_name: string
  payload: Record<string, unknown>
  contact_phone: string | null
  contact_email: string | null
  contact_instagram: string | null
  contacts_purged_at: string | null
  submitter_role: 'director' | 'manager' | 'teacher'
  status: SubmissionStatus
  operator_note: string | null
  reviewed_at: string | null
  published_provider_key: string | null
  published_payload: Record<string, unknown> | null
  created_at: string
}
export interface ChangeLogRow { log_id: number; provider_key: string | null; submission_id: string | null; action: string; before: unknown; after: unknown; note: string | null; changed_at: string }

const adminError = (error: { code?: string; message?: string }) =>
  new PartnerSubmitError(MISSING.has(error.code ?? '') ? 'not_deployed' : /partner:[a-z_0-9]+/.exec(error.message ?? '')?.[0] ?? (error.message || 'unknown'))

export const listPartnerSubmissions = async (): Promise<PartnerSubmissionRow[]> => {
  const { data, error } = await supabase.from('partner_submissions')
    .select('submission_id, provider_key, provider_name, payload, contact_phone, contact_email, contact_instagram, contacts_purged_at, submitter_role, status, operator_note, reviewed_at, published_provider_key, published_payload, created_at')
    .order('created_at', { ascending: false }).limit(300)
  if (error) throw adminError(error)
  return (data ?? []) as PartnerSubmissionRow[]
}

export const listChangeLog = async (submissionId: string, providerKey: string | null): Promise<ChangeLogRow[]> => {
  const filter = providerKey ? `submission_id.eq.${submissionId},provider_key.eq.${providerKey}` : `submission_id.eq.${submissionId}`
  const { data, error } = await supabase.from('provider_change_log').select('*').or(filter).order('changed_at', { ascending: false }).limit(50)
  if (error) throw adminError(error)
  return (data ?? []) as ChangeLogRow[]
}

export const setSubmissionStatus = async (submissionId: string, status: Exclude<SubmissionStatus, 'published'>, note: string | null): Promise<void> => {
  const { error } = await supabase.rpc('partner_admin_set_status', { p_submission_id: submissionId, p_status: status, p_note: note })
  if (error) throw adminError(error)
}

export const publishSubmission = async (submissionId: string, payload: Record<string, unknown> | null, confirmedOn: string, note: string | null): Promise<string> => {
  const { data, error } = await supabase.rpc('partner_admin_publish', {
    p_submission_id: submissionId, p_payload: payload, p_confirmed_on: confirmedOn, p_note: note,
  })
  if (error) throw adminError(error)
  return String(data)
}

export const unpublishProvider = async (providerKey: string, note: string | null): Promise<void> => {
  const { error } = await supabase.rpc('partner_admin_unpublish', { p_provider_key: providerKey, p_note: note })
  if (error) throw adminError(error)
}

export const schoolNames = async (ids: string[]): Promise<Record<string, string>> => {
  const unique = [...new Set(ids.filter(Boolean))]
  if (!unique.length) return {}
  const { data } = await supabase.from('school_master').select('school_id, school_name').in('school_id', unique)
  return Object.fromEntries(((data ?? []) as Array<{ school_id: string; school_name: string }>).map((row) => [row.school_id, row.school_name]))
}
