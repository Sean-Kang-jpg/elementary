import { formatMinutes, mergeBlocks, type ClassBlock } from './grid.ts'

/**
 * 학원 입력(/partner) 초안과 제출 모양. 서버 검사는 SQL 45의 partner_clean_payload·submit_partner_info가
 * 최종이고, 여기 검사는 단계마다 먼저 알려 주기 위한 같은 규칙의 앞부분이다.
 */

export type TransportMode = 'none' | 'walk_escort' | 'vehicle'
export type SubmitterRole = 'director' | 'manager' | 'teacher'

/** 0 = 7세 이하, 1~6 = 초1~초6, 7 = 중학 (SQL 45가 넓힌 grade_min·grade_max) */
export const GRADE_LABELS = ['7세 이하', '초1', '초2', '초3', '초4', '초5', '초6', '중학']
export const ROLE_LABELS: Record<SubmitterRole, string> = { director: '원장', manager: '총무·실장', teacher: '강사' }
export const REALM_OPTIONS = ['어학', '수학', '미술·음악·무용', '체육', '과학·코딩', '독서·논술', '종합', '그 밖']
/** 동의 문구가 바뀌면 올린다. 제출 행에 함께 남는다. */
export const CONSENT_VERSION = '2026-11-29'

export interface PartnerProvider {
  /** 공개 목록에서 고른 기관 키(neis:…, dojo:…). 없으면 새로 입력 */
  key?: string
  name: string
  address?: string
  realm?: string
}

export interface PartnerProgram { title: string; blocks: ClassBlock[] }
export interface PartnerStopRow { schoolId: string; schoolName: string; weekdays: number[]; time: string }

export interface PartnerDraft {
  schoolId?: string
  schoolName?: string
  provider: PartnerProvider | null
  hasGrade1Class: boolean | null
  programs: PartnerProgram[]
  gradeMin: number | null
  gradeMax: number | null
  transport: TransportMode | null
  stops: PartnerStopRow[]
  phone: string
  email: string
  instagram: string
  role: SubmitterRole | null
  consent: boolean
  note: string
}

export const emptyDraft = (): PartnerDraft => ({
  provider: null, hasGrade1Class: null, programs: [{ title: '', blocks: [] }],
  gradeMin: null, gradeMax: null, transport: null, stops: [],
  phone: '', email: '', instagram: '', role: null, consent: false, note: '',
})

/** 학년 칩: 처음과 끝을 누른다. 범위가 이미 있으면 새로 누른 칩부터 다시 시작한다. */
export const tapGrade = (min: number | null, max: number | null, grade: number): { gradeMin: number; gradeMax: number } => {
  if (min === null || max === null || min !== max) return { gradeMin: grade, gradeMax: grade }
  return { gradeMin: Math.min(min, grade), gradeMax: Math.max(min, grade) }
}

export const gradeRangeLabel = (min: number | null, max: number | null): string =>
  min === null || max === null ? '' : min === max ? GRADE_LABELS[min] : `${GRADE_LABELS[min]} ~ ${GRADE_LABELS[max]}`

const PHONE = /^0\d{8,10}$/
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/

export const normalizePhone = (value: string): string => value.replace(/\D/g, '')
export const normalizeInstagram = (value: string): string => value.trim()
  .replace(/^(https?:\/\/)?(www\.)?(instagram\.com\/)?@?/i, '').replace(/[/?#].*$/, '')

export type PartnerStep = 'provider' | 'classes' | 'shuttle' | 'contact'
export const PARTNER_STEPS: PartnerStep[] = ['provider', 'classes', 'shuttle', 'contact']

/** 그 단계에서 아직 채워야 할 것. 비어 있으면 다음으로 갈 수 있다. */
export const stepProblems = (draft: PartnerDraft, step: PartnerStep): string[] => {
  const problems: string[] = []
  if (step === 'provider') {
    const provider = draft.provider
    if (!provider) problems.push('학원을 고르거나 새로 입력해 주세요.')
    else if (!provider.key) {
      if (!provider.name.trim()) problems.push('학원 이름을 적어 주세요.')
      if (!provider.address?.trim()) problems.push('학원 주소를 적어 주세요.')
      if (!provider.realm) problems.push('분야를 골라 주세요.')
    }
  }
  if (step === 'classes') {
    if (draft.hasGrade1Class === null) problems.push('초1이 들을 수 있는 반이 있는지 골라 주세요.')
    if (draft.hasGrade1Class) {
      draft.programs.forEach((program, index) => {
        const name = draft.programs.length > 1 ? `${index + 1}번째 반` : '반'
        if (program.title.trim().length < 2) problems.push(`${name} 이름을 두 글자 이상 적어 주세요.`)
        if (!program.blocks.length) problems.push(`${name} 수업 시간을 칸에서 눌러 주세요.`)
      })
    }
    if (draft.gradeMin === null || draft.gradeMax === null) problems.push('받는 학년을 골라 주세요.')
  }
  if (step === 'shuttle') {
    if (!draft.transport) problems.push('초1 아이를 학교에서 어떻게 데려오는지 골라 주세요.')
    if (draft.transport && draft.transport !== 'none') {
      if (!draft.stops.length) problems.push('어느 학교 앞에 몇 시에 가는지 하나 이상 넣어 주세요.')
      draft.stops.forEach((stop) => {
        if (!stop.weekdays.length) problems.push(`${stop.schoolName} 요일을 골라 주세요.`)
        if (!TIME.test(stop.time)) problems.push(`${stop.schoolName} 시각을 넣어 주세요.`)
      })
      const seen = new Set<string>()
      draft.stops.forEach((stop) => stop.weekdays.forEach((day) => {
        const key = `${stop.schoolId}:${day}`
        if (seen.has(key)) problems.push(`${stop.schoolName}에 같은 요일이 두 번 있어요.`)
        seen.add(key)
      }))
    }
  }
  if (step === 'contact') {
    const phone = normalizePhone(draft.phone)
    const instagram = normalizeInstagram(draft.instagram)
    if (!phone && !draft.email.trim() && !instagram) problems.push('확인 연락을 받을 전화, 이메일, 인스타그램 중 하나를 적어 주세요.')
    if (phone && !PHONE.test(phone)) problems.push('전화번호를 다시 확인해 주세요.')
    if (draft.email.trim() && !EMAIL.test(draft.email.trim())) problems.push('이메일 주소를 다시 확인해 주세요.')
    if (instagram && !/^[A-Za-z0-9._]{1,30}$/.test(instagram)) problems.push('인스타그램 아이디를 다시 확인해 주세요.')
    if (!draft.role) problems.push('입력하시는 분의 역할을 골라 주세요.')
    if (!draft.consent) problems.push('개인정보 수집·이용에 동의해 주세요.')
    if (draft.note.length > 300) problems.push('남길 말은 300자까지예요.')
  }
  return [...new Set(problems)]
}

/** submit_partner_info에 보내는 JSON. */
export const buildSubmission = (draft: PartnerDraft) => ({
  provider: draft.provider?.key
    ? { key: draft.provider.key, name: draft.provider.name }
    : { name: draft.provider?.name.trim() ?? '', address: draft.provider?.address?.trim(), realm: draft.provider?.realm },
  school_id: draft.schoolId,
  grade_min: draft.gradeMin,
  grade_max: draft.gradeMax,
  no_grade1_class: draft.hasGrade1Class === false,
  programs: draft.hasGrade1Class ? draft.programs.map((program) => ({
    title: program.title.trim(),
    sessions: mergeBlocks(program.blocks).map((block) => ({
      weekday: block.weekday, start: formatMinutes(block.start), end: formatMinutes(block.end),
    })),
  })) : [],
  transport: {
    mode: draft.transport,
    stops: draft.transport && draft.transport !== 'none'
      ? draft.stops.flatMap((stop) => [...stop.weekdays].sort((a, b) => a - b)
        .map((weekday) => ({ school_id: stop.schoolId, weekday, time: stop.time })))
      : [],
  },
  note: draft.note.trim() || undefined,
  contact: {
    phone: normalizePhone(draft.phone) || undefined,
    email: draft.email.trim() || undefined,
    instagram: normalizeInstagram(draft.instagram) || undefined,
    role: draft.role,
    consent: draft.consent,
    consent_version: CONSENT_VERSION,
  },
})

/** 서버 오류(partner:*)를 사람이 읽을 말로. 모르는 오류는 일반 문구. */
export const submitErrorMessage = (code: string): string => {
  const known: Record<string, string> = {
    'partner:contact_required': '확인 연락을 받을 전화, 이메일, 인스타그램 중 하나를 적어 주세요.',
    'partner:bad_phone': '전화번호를 다시 확인해 주세요.',
    'partner:bad_email': '이메일 주소를 다시 확인해 주세요.',
    'partner:bad_instagram': '인스타그램 아이디를 다시 확인해 주세요.',
    'partner:consent_required': '개인정보 수집·이용에 동의해 주세요.',
    'partner:bad_time': '수업·셔틀 시각을 다시 확인해 주세요(5분 단위, 시작이 끝보다 빨라야 해요).',
    'partner:rate_limited': '오늘은 더 보낼 수 없어요. 고칠 것이 있으면 확인 연락 때 말씀해 주세요.',
    'partner:busy': '지금 입력이 많아 받지 못했어요. 잠시 뒤 다시 보내 주세요.',
    not_deployed: '아직 입력을 받을 준비가 되지 않았어요. 곧 열릴 예정이에요.',
    captcha: '사람 확인을 마치지 못했어요. 잠시 뒤 다시 시도해 주세요.',
  }
  return known[code] ?? '보내지 못했어요. 잠시 뒤 다시 시도해 주세요.'
}
