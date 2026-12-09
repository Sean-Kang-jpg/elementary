import { Bus, CalendarPlus, Megaphone } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { AcademyAddress } from '../../types'
import { getAcademyCategory, getInstitutionCategories } from '../../utils/academyCategories'
import { lacksVehicleData, rankProviders, type ProviderBadge } from '../../utils/providerRanking'
import { useAppContext } from '../../contexts/AppContext'
import { track } from '../../utils/analytics'
import AcademyTimetableForm from '../map/AcademyTimetableForm'
import FeeDisclosureDetails from './FeeDisclosureDetails'
import { followLink } from '../content/contentLinks'
import { NAVER_TITLE, naverMapSearchUrl } from '../../utils/naverMapLink'
import { getPartnerProfiles, type PartnerProfile } from '../../services/partnerService'
import { partnerPath } from '../../utils/partner/links'
import { demandOpenFor } from '../../utils/demand/pilot'
import { readProfile } from '../../utils/profile'
import DemandRequestSheet from '../demand/DemandRequestSheet'
import { PARTNER_BADGE, PARTNER_BADGE_TITLE, TRANSPORT_LABEL, confirmedLabel, gradeLine, sessionsLine, stopsLines } from '../../utils/partner/display'

/**
 * 학원 제공 · 어디초 확인 정보(SQL 45)를 공개자료 목록에 키로 붙인다. 공개 목록에 없는 학원(other:)과 800m 밖이지만
 * 셔틀이 이 학교에 오는 학원은 주소 한 줄로 덧붙인다.
 */
const withPartners = (academies: AcademyAddress[], profiles: PartnerProfile[]): AcademyAddress[] => {
  if (!profiles.length) return academies
  const byKey = new Map(profiles.map((profile) => [profile.provider_key, profile]))
  const signal = (profile: PartnerProfile) => ({ servesSchool: profile.serves_school, hasClasses: profile.programs.length > 0 })
  const known = new Set<string>()
  const decorated = academies.map((address) => ({
    ...address,
    institutions: address.institutions.map((institution) => {
      const profile = institution.key ? byKey.get(institution.key) : undefined
      if (!profile) return institution
      known.add(profile.provider_key)
      return { ...institution, partner: signal(profile) }
    }),
  }))
  const extra = profiles.filter((profile) => !known.has(profile.provider_key)).map((profile) => ({
    address_id: `partner:${profile.provider_key}`, region: '', district: '', latitude: 0, longitude: 0,
    institution_count: 1, institution_type_counts: {}, realm_counts: {},
    straight_distance_m: profile.distance_m ?? Number.POSITIVE_INFINITY,
    institutions: [{ name: profile.name, type: profile.realm ?? '학원', realm: profile.realm ?? undefined, key: profile.provider_key, partner: signal(profile) }],
  })) as unknown as AcademyAddress[]
  return [...decorated, ...extra]
}

/**
 * 학교 주변 기관 목록(ACADEMY_SIGNALS_PLAN.md 7절 S1). 순서는 utils/providerRanking.ts(5절 규칙)이고,
 * 위의 분야 분포에서 고른 분야(state.activityCategory)로 좁혀진다. 배움·돌봄 탭도 같은 목록을 쓸 수 있다.
 */

const BADGES: Record<ProviderBadge, { label: string; title: string; className: string }> = {
  elementary: {
    label: '초등 과정 등록',
    title: '공개자료(NEIS 학원·교습소 정보)의 교습과정에 초등이 적혀 있어요. 1학년 반이 있는지는 기관에 확인하세요.',
    className: 'border-teal-300 bg-teal-50 text-teal-800',
  },
  shuttle: {
    label: '통학차량 등록',
    title: '공개자료(학교안전지원시스템 통학버스 등록현황)에 있는 기관이에요. 어느 학교를 도는지는 기관에 확인하세요.',
    className: 'border-gray-300 bg-white text-gray-700',
  },
  secondary: {
    label: '중·고 과정',
    title: '공개자료의 교습과정에 중·고등 과정만 적혀 있어요.',
    className: 'border-gray-200 bg-gray-50 text-gray-500',
  },
}

const PAGE = 15

interface NearbyProviderListProps {
  academies: AcademyAddress[]
  schoolId: string
  /** 희망 시간 시트 제목 줄에 쓴다 */
  schoolName?: string
  onNavigate: (path: string) => void
}

export default function NearbyProviderList({ academies, schoolId, schoolName = '', onNavigate }: NearbyProviderListProps) {
  const { state, dispatch } = useAppContext()
  const category = state.activityCategory
  const [shown, setShown] = useState(PAGE)
  const [adding, setAdding] = useState<string | null>(null)
  const [done, setDone] = useState<{ id: string; message: string; path?: string } | null>(null)
  const [profiles, setProfiles] = useState<PartnerProfile[]>([])
  const [demandKey, setDemandKey] = useState<string | null>(null)
  const demandOpen = demandOpenFor(schoolId)
  useEffect(() => {
    let active = true
    setProfiles([])
    void getPartnerProfiles(schoolId).then((rows) => { if (active) setProfiles(rows) })
    return () => { active = false }
  }, [schoolId])
  const profileByKey = useMemo(() => new Map(profiles.map((profile) => [profile.provider_key, profile])), [profiles])
  const ranked = useMemo(
    () => rankProviders(withPartners(academies, profiles), (institution) => getInstitutionCategories(institution).map(({ key }) => key)),
    [academies, profiles],
  )
  const rows = useMemo(() => (category ? ranked.filter((row) => row.categories.includes(category)) : ranked), [ranked, category])
  const districts = useMemo(() => new Map(academies.map((address) => [address.address_id, address.district])), [academies])
  const viewed = useRef<string | null>(null)

  useEffect(() => { setShown(PAGE) }, [category, schoolId])
  useEffect(() => {
    if (!ranked.length || viewed.current === schoolId) return
    viewed.current = schoolId
    track('view_nearby_providers', {
      school_id: schoolId, providers: ranked.length,
      elementary: ranked.filter((row) => row.badges.includes('elementary')).length,
      shuttle: ranked.filter((row) => row.badges.includes('shuttle')).length,
      partner: ranked.filter((row) => row.institution.partner).length,
      fees: ranked.filter((row) => row.institution.fees).length,
    })
  }, [ranked, schoolId])

  if (!ranked.length) return null
  const id = (row: (typeof rows)[number]) => row.institution.key || `${row.addressId}|${row.institution.name}`

  return (
    <section aria-labelledby="nearby-providers-title" className="space-y-2" data-testid="nearby-provider-list">
      <h3 id="nearby-providers-title" className="font-semibold text-gray-950">주변 기관 <span className="text-xs font-normal text-gray-500">· {rows.length.toLocaleString()}곳</span></h3>
      <p className="text-[11px] leading-4 text-gray-500">
        학원이 알려 주고 어디초가 확인한 셔틀·초1 반, 초등 과정 등록, 통학차량 등록·체육시설 순으로 먼저 보이고 같은 단계 안에서는 가까운 곳부터예요. 표시는 공개자료에서 확인한 것이라
        1학년 반이 있는지, 우리 학교로 셔틀이 오는지는 기관에 확인하세요. '네이버 지도에서 찾기'로 업체가 올린 차량·시간 정보를 볼 수 있어요(네이버에 없거나 이름이 다른 곳도 있어요). 태권도장·수영 등 체육시설은 차량 공개자료가 없어 통학차량을 표시하지 못해요.
      </p>
      {category && (
        <p className="text-xs text-gray-600">분야: <strong>{getAcademyCategory(category).label}</strong>{' '}
          <button type="button" className="text-blue-700 underline" onClick={() => {
            dispatch({ type: 'SET_ACTIVITY_CATEGORY', payload: null })
            window.dispatchEvent(new CustomEvent('joinmap:filter-academies', { detail: { category: null } }))
          }}>전체 보기</button>
        </p>
      )}
      <ul className="divide-y divide-gray-100 rounded-md border border-gray-200">
        {rows.slice(0, shown).map((row, index) => {
          const rowId = id(row)
          const categories = getInstitutionCategories(row.institution)
          const profile = row.institution.key ? profileByKey.get(row.institution.key) : undefined
          const firstClass = profile?.programs[0]
          return (
            <li key={rowId} className="space-y-1 px-3 py-2.5" data-rank={row.rank}>
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <strong className="block text-sm text-gray-900">{row.institution.name}</strong>
                  <small className="text-gray-500">{[row.institution.type, Number.isFinite(row.distance) ? `${Math.round(row.distance).toLocaleString()}m` : ''].filter(Boolean).join(' · ')}
                    {' · '}<a className="text-blue-700 underline" href={naverMapSearchUrl(row.institution.name, districts.get(row.addressId))}
                      target="_blank" rel="noopener noreferrer" title={NAVER_TITLE}
                      onClick={() => track('open_naver_map', { school_id: schoolId, position: index + 1, rank: row.rank, badges: row.badges.join(',') || 'none' })}>
                      네이버 지도에서 찾기</a></small>
                </div>
                {demandOpen && row.institution.key && /^(neis|dojo):/.test(row.institution.key) && (
                  <button type="button" className="map-academy-icon" data-testid="demand-open-provider"
                    aria-label={`${row.institution.name}에 희망 시간 알리기`} title="희망 시간 알리기"
                    onClick={() => setDemandKey(row.institution.key!)}>
                    <Megaphone size={18} aria-hidden="true" />
                  </button>
                )}
                <button type="button" className="map-academy-icon" aria-expanded={adding === rowId}
                  aria-label={`${row.institution.name} 내 시간표에 추가`} title="내 시간표에 추가"
                  onClick={() => {
                    setDone(null)
                    const opening = adding !== rowId
                    setAdding(opening ? rowId : null)
                    if (opening) track('click_provider', { school_id: schoolId, position: index + 1, rank: row.rank, badges: row.badges.join(',') || 'none' })
                  }}>
                  <CalendarPlus size={18} aria-hidden="true" />
                </button>
              </div>
              {profile && (
                <div className="space-y-0.5 rounded-md bg-emerald-50 px-2 py-1.5 text-xs text-gray-800" data-testid="partner-info">
                  <p title={PARTNER_BADGE_TITLE} className="font-semibold text-emerald-800">✔ {PARTNER_BADGE} · {confirmedLabel(profile.confirmed_on)}</p>
                  {!profile.programs.length && <p className="text-gray-600">초1 반은 없어요</p>}
                  {profile.programs.map((program) => <p key={program.program_id}>{program.title} <span className="text-gray-600">{sessionsLine(program.sessions)}</span></p>)}
                  {profile.transport && profile.transport.mode !== 'none' && stopsLines(profile.transport.stops, schoolId).map((line) => (
                    <p key={line} className="flex items-center gap-1"><Bus size={13} aria-hidden="true" /><span className="sr-only">{TRANSPORT_LABEL[profile.transport!.mode]}</span>{line}</p>
                  ))}
                  {profile.transport?.mode === 'none' && <p className="text-gray-600">셔틀 없음</p>}
                  {gradeLine(profile.grade_min, profile.grade_max) && <p className="text-gray-600">대상 {gradeLine(profile.grade_min, profile.grade_max)}</p>}
                  {/^(neis|dojo):/.test(profile.provider_key) && <a className="text-[11px] text-gray-500 underline" data-testid="partner-entry-card"
                    href={partnerPath({ entry: 'card', academy: profile.provider_key, school: schoolId, name: profile.name })}>이 학원 관계자세요? 정보 등록·수정</a>}
                </div>
              )}
              <div className="flex flex-wrap gap-1">
                {row.badges.map((badge) => (
                  <span key={badge} title={BADGES[badge].title} className={`rounded-full border px-2 py-0.5 text-xs ${BADGES[badge].className}`}>{BADGES[badge].label}</span>
                ))}
                {lacksVehicleData(row.institution) && (
                  <span title="체육시설은 통학버스를 경찰서에 신고해 공개자료로 확인할 수 없어요. 운행 여부는 기관에 확인하세요."
                    className="rounded-full border border-dashed border-gray-300 px-2 py-0.5 text-xs text-gray-500">차량 정보 없음</span>
                )}
                {categories.map((item) => (
                  <span key={item.key} className="rounded-full px-2 py-0.5 text-xs" style={{ color: item.color, backgroundColor: item.softColor }}>{item.label}</span>
                ))}
              </div>
              {row.institution.fees && (
                <FeeDisclosureDetails fees={row.institution.fees}
                  onOpen={() => track('open_provider_fees', { school_id: schoolId, position: index + 1, rank: row.rank, fee_items: row.institution.fees!.items.length })} />
              )}
              {adding === rowId && (
                <AcademyTimetableForm label={`${categories[0]?.label ?? '학원'} · ${row.institution.name}`}
                  providerKey={row.institution.key} onNavigate={onNavigate}
                  preset={firstClass && firstClass.sessions.length ? {
                    weekdays: [...new Set(firstClass.sessions.filter((item) => item.start === firstClass.sessions[0].start).map((item) => item.weekday))],
                    start: firstClass.sessions[0].start, end: firstClass.sessions[0].end, title: firstClass.title,
                  } : undefined}
                  onDone={(message, path) => {
                    setAdding(null)
                    setDone({ id: rowId, message, path })
                    track('add_provider_to_timetable', { school_id: schoolId, position: index + 1, rank: row.rank, badges: row.badges.join(',') || 'none' })
                  }} />
              )}
              {done?.id === rowId && <p className="map-academy-form__done" role="status">{done.message}
                {done.path && <> <a href={done.path} onClick={(event) => followLink(event, done.path!, onNavigate)}>우리집 일정에서 보기·빼기</a></>}</p>}
            </li>
          )
        })}
      </ul>
      {rows.length > shown && (
        <button type="button" className="w-full rounded-md border border-gray-200 py-2 text-sm text-gray-700" onClick={() => setShown(shown + PAGE)}>
          더 보기 ({Math.min(PAGE, rows.length - shown)}곳)
        </button>
      )}
      {demandOpen && <p className="text-[11px] leading-4 text-gray-500" data-testid="demand-list-hint">
        확성기 버튼으로 다니고 싶은 요일·시간을 알릴 수 있어요. 이름·연락처 없이, 어디초가 모아 학원에 전할 자료로 써요.</p>}
      {demandKey && <DemandRequestSheet school={{ id: schoolId, name: schoolName }} entryYear={readProfile().entryYear} from="nearby_list"
        providerKey={demandKey} onClose={() => setDemandKey(null)} />}
      <p className="text-right text-[11px] text-gray-500">
        <a className="underline" data-testid="partner-entry-list" href={partnerPath({ entry: 'card', school: schoolId })}>이 학원 관계자세요? 정보 등록·수정</a>
      </p>
    </section>
  )
}
