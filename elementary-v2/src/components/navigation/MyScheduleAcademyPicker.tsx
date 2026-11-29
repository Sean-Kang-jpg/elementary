import { useEffect, useState } from 'react'
import { getAcademiesNearSchool } from '../../services/dataService'
import type { AcademyAddress } from '../../types'
import { ACADEMY_CATEGORIES, getInstitutionCategories, type AcademyCategoryKey } from '../../utils/academyCategories'
import { getPartnerProfiles, type PartnerProfile } from '../../services/partnerService'
import { partnerPath } from '../../utils/partner/links'
import { PARTNER_BADGE, PARTNER_BADGE_TITLE, confirmedLabel, sessionsLine } from '../../utils/partner/display'

/** 학원이 알려 주고 어디초가 확인한 반 시간이 이 요일에 있으면 그 시각(첫 반). 시간 칸을 미리 채운다. */
const classTimeOn = (profile: PartnerProfile | undefined, weekday?: number) => {
  if (!profile || !weekday) return undefined
  for (const program of profile.programs) {
    const session = program.sessions.find((item) => item.weekday === weekday)
    if (session) return { start: session.start, end: session.end, title: program.title }
  }
  return undefined
}

export default function MyScheduleAcademyPicker({ schoolId, weekday, onChoose }: {
  schoolId: string
  weekday?: number
  onChoose: (label: string, providerKey?: string, classTime?: { start: string; end: string; title: string }) => void
}) {
  const [category, setCategory] = useState<AcademyCategoryKey | null>(null)
  const [data, setData] = useState<AcademyAddress[] | null>(null)
  const [error, setError] = useState(false)
  const [retry, setRetry] = useState(0)
  const [query, setQuery] = useState('')
  const [profiles, setProfiles] = useState<Map<string, PartnerProfile>>(new Map())
  const enabled = category !== null
  useEffect(() => {
    let active = true
    void getPartnerProfiles(schoolId).then((rows) => { if (active) setProfiles(new Map(rows.map((row) => [row.provider_key, row]))) })
    return () => { active = false }
  }, [schoolId])
  useEffect(() => {
    if (!enabled) return
    let active = true
    setData(null); setError(false)
    void getAcademiesNearSchool(schoolId).then((rows) => { if (active) setData(rows) })
      .catch(() => { if (active) { setError(true); setData(null) } })
    return () => { active = false }
  // Fetch once per school/retry; changing a topic filters the same published dataset.
  }, [schoolId, retry, enabled])
  const rows = (data ?? []).flatMap((address) => address.institutions
    .filter((institution) => institution.name && getInstitutionCategories(institution).some((item) => item.key === category)
      && institution.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
    .map((institution) => ({ ...institution, addressId: address.address_id, distance: address.straight_distance_m })))
    // 학원 제공 · 어디초 확인 학원을 먼저(반 시간이 확인된 곳), 그 안에서 가까운 순
    .sort((a, b) => Number(Boolean(b.key && profiles.get(b.key)?.programs.length)) - Number(Boolean(a.key && profiles.get(a.key)?.programs.length))
      || a.distance - b.distance || a.name.localeCompare(b.name, 'ko'))
  return <section className="my-academy-picker" aria-label="주변 학원 선택">
    <p className="my-help">선택한 학교의 배정 아파트 생활권에서 찾아요. 가까운 배정 아파트 기준 직선거리 800m 이내이며, 학교 건물과의 거리는 아니에요.</p>
    <div className="my-academy-topics" role="group" aria-label="학원 분야">
      {ACADEMY_CATEGORIES.map((item) => <button type="button" key={item.key} aria-pressed={category === item.key}
        onClick={() => { setCategory(item.key); onChoose('') }}>{item.key === 'arts' ? '미술·음악·무용' : item.label}</button>)}
    </div>
    {category && <>
      <label className="my-field">학원 이름으로 좁히기<input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="학원 이름" /></label>
      {error ? <div role="alert"><p className="my-help">주변 학원 자료를 불러오지 못했어요.</p><button className="my-button" type="button" onClick={() => setRetry((n) => n + 1)}>학원 다시 불러오기</button></div>
        : data === null ? <p role="status" className="my-help">근처 학원을 찾고 있어요…</p>
          : <ul className="my-academy-results" aria-label="선택 분야 근처 학원 목록">
            {rows.map((item, index) => {
              const profile = item.key ? profiles.get(item.key) : undefined
              return <li key={`${item.addressId}-${item.name}-${index}`}><button type="button" onClick={() => onChoose(`${ACADEMY_CATEGORIES.find((item) => item.key === category)!.label} · ${item.name}`.slice(0, 80), item.key, classTimeOn(profile, weekday))}>
                <b>{item.name}</b><span>{item.type} · 가까운 배정 아파트에서 {Math.round(item.distance).toLocaleString()}m</span>
                {profile && <span className="my-partner-note" title={PARTNER_BADGE_TITLE} data-testid="partner-badge">{PARTNER_BADGE} · {confirmedLabel(profile.confirmed_on)}</span>}
                {profile?.programs.map((program) => <span key={program.program_id} className="my-partner-class">{program.title} {sessionsLine(program.sessions)}</span>)}
              </button></li>
            })}
            {!rows.length && <li className="my-help">조건에 맞는 학원이 조회되지 않았어요. 분야·검색어를 바꾸거나 직접 입력할 수 있어요.</li>}
          </ul>}
      <p className="my-help" data-testid="partner-entry-sheet">찾는 학원이 없어요?{' '}
        <a href={partnerPath({ entry: 'sheet', school: schoolId })}>학원 원장님이라면 직접 등록해 주세요</a></p>
      <p className="my-help">분야는 상호명 기반 분류예요. 실제 수업·대상학년·운영요일·시간·이동 가능 여부는 학원에 확인해 주세요.</p>
    </>}
  </section>
}
