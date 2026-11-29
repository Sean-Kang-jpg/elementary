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
