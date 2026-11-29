/**
 * /partner로 들어오는 길(2026-11-29 대표님 승인). entry는 GA4 partner_view의 진입 경로이고,
 * academy·school을 넘기면 그 학원·학교가 미리 골라진 채로 시작한다. utm_*은 손대지 않는다.
 */
export const PARTNER_ENTRIES = ['link', 'qr', 'card', 'sheet', 'footer'] as const
export type PartnerEntry = (typeof PARTNER_ENTRIES)[number]

const KEY = /^(neis|dojo):[^\s]{1,80}$/
const SCHOOL = /^[A-Z]\d{6,12}$/

export const partnerPath = (options: { entry: PartnerEntry; academy?: string; school?: string; name?: string }): string => {
  const params = new URLSearchParams()
  if (options.academy && KEY.test(options.academy)) params.set('academy', options.academy)
  if (options.school && SCHOOL.test(options.school)) params.set('school', options.school)
  if (options.name && params.has('academy')) params.set('name', options.name.slice(0, 80))
  params.set('from', options.entry)
  return `/partner?${params.toString()}`
}

export interface PartnerLinkParams { entry: PartnerEntry | 'direct'; academy?: string; school?: string; name?: string }

export const readPartnerParams = (search: string): PartnerLinkParams => {
  const params = new URLSearchParams(search)
  const from = params.get('from') ?? ''
  const academy = params.get('academy') ?? ''
  const school = params.get('school') ?? ''
  const name = (params.get('name') ?? '').trim().slice(0, 80)
  return {
    entry: (PARTNER_ENTRIES as readonly string[]).includes(from) ? from as PartnerEntry : 'direct',
    academy: KEY.test(academy) ? academy : undefined,
    school: SCHOOL.test(school) ? school : undefined,
    name: name || undefined,
  }
}
