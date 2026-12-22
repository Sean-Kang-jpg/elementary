import { CalendarPlus, Heart } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useAppContext } from '../../contexts/AppContext'
import type { SelectedMapPlace } from '../../utils/mapTopics'
import { getInstitutionCategories } from '../../utils/academyCategories'
import { partnerPath } from '../../utils/partner/links'
import BottomSheet from '../ui/BottomSheet'
import DetailTabs from '../ui/DetailTabs'
import DataFreshness from '../ui/DataFreshness'
import CareCenterMorningInfo from '../care/CareCenterMorningInfo'
import AcademyTimetableForm from './AcademyTimetableForm'
import FeeDisclosureDetails from '../academy/FeeDisclosureDetails'
import { followLink } from '../content/contentLinks'
import { NAVER_TITLE, naverMapSearchUrl } from '../../utils/naverMapLink'
import { readSavedAcademies, sameAcademy, subscribeSavedAcademies, toggleSavedAcademy } from '../../utils/savedAcademies'

export default function MapPlaceDetail({ place, onNavigate }: { place: SelectedMapPlace; onNavigate: (path: string) => void }) {
  const { dispatch } = useAppContext()
  const [tab, setTab] = useState<'overview' | 'source'>('overview')
  const [snap, setSnap] = useState(1)
  // 시간표에 담는 양식을 연 학원(목록 순번)과 담은 뒤의 안내.
  const [adding, setAdding] = useState<number | null>(null)
  const [added, setAdded] = useState<{ index: number; message: string; path?: string } | null>(null)
  const [saved, setSaved] = useState(readSavedAcademies)
  useEffect(() => subscribeSavedAcademies(() => setSaved(readSavedAcademies())), [])
  const isCare = place.kind === 'care'
  const title = isCare ? place.data.name : `배움·활동 시설 ${place.data.institution_count}곳`
  return (
    <BottomSheet isOpen onClose={() => dispatch({ type: 'SET_SELECTED_MAP_PLACE', payload: null })}
      title={title} historyKey="map-place" snapPoints={[0.11, 0.45, 0.7, 0.88]} defaultSnap={1}
      swipeDownBehavior="minimize" onSnapChange={setSnap}>
      {snap !== 0 && <div className="space-y-4 px-4 py-3" data-testid="map-place-detail">
        <DetailTabs label={isCare ? '돌봄센터 상세 메뉴' : '활동시설 상세 메뉴'} value={tab} onChange={setTab}
          tabs={[{ key: 'overview', label: isCare ? '운영·이용 안내' : '시설·분야' }, { key: 'source', label: '출처·확인' }]} />
        {place.kind === 'care' ? tab === 'overview' ? <>
          <p className="text-sm text-gray-600">{place.data.center_kind} · 학교 기준 직선거리 {place.data.straight_distance_m.toLocaleString()}m</p>
          <p className="text-sm">{place.data.address} {place.data.address_detail}</p>
          <dl className="space-y-2 rounded-md border border-gray-200 p-3 text-sm">
            <div><dt className="text-gray-500">시설 정원</dt><dd>{place.data.capacity == null ? '미확인' : `${place.data.capacity}명`}</dd></div>
            <div><dt className="text-gray-500">학기 중 운영시간</dt><dd>{place.data.term_hours?.replace('~', ' ~ ') ?? '미확인'}</dd></div>
            <div><dt className="text-gray-500">방학 중 운영시간</dt><dd>{place.data.vacation_hours?.replace('~', ' ~ ') ?? '미확인'}</dd></div>
          </dl>
          <CareCenterMorningInfo />
          <p className="text-xs text-gray-600">시설 정원은 현재 여석을 뜻하지 않습니다. 모집·예약기간과 신청 경로는 센터에 확인해 주세요.</p>
          {place.data.phone && <a href={`tel:${place.data.phone}`} className="inline-block rounded-md border border-rose-200 px-3 py-2 text-sm font-semibold text-rose-900">센터 전화 {place.data.phone}</a>}
        </> : <>
          <p className="text-sm">출처: 다함께돌봄사업 지원단 센터 현황 · 센터가 직접 입력한 정보</p>
          <p className="text-sm">원천 정보 수정일: {place.data.source_updated_on ?? '미확인'}</p>
          <p className="text-sm">별도 운영 확인일: 미확인</p>
          <p className="text-xs text-gray-600">원천 수정일은 이번에 운영 여부를 검증한 날짜와 다릅니다. 이용 전 최신 정보를 확인해 주세요.</p>
          <a className="text-sm text-blue-700 underline" href="https://dadol.or.kr/board/center/list" target="_blank" rel="noopener noreferrer">공식 센터 현황 확인</a>
        </> : tab === 'overview' ? <>
          <p className="text-sm text-gray-600">{place.data.region} {place.data.district} · 직선거리 {place.data.straight_distance_m.toLocaleString()}m</p>
          <ul className="divide-y divide-gray-100 rounded-md border border-gray-200">
            {place.data.institutions.map((institution, index) => (
              <li key={`${institution.name}-${index}`} className="space-y-1 px-3 py-2.5">
                <div className="map-academy-head">
                  <strong className="min-w-0 flex-1 text-sm">{institution.name || '기관명 미확인'}</strong>
                  {institution.name && place.kind === 'activity' && (() => {
                    const identity = { name: institution.name, addressId: place.data.address_id, providerKey: institution.key }
                    const isSaved = saved.some((item) => sameAcademy(item, identity))
                    return (
                      <div className="map-academy-actions">
                        <button type="button" className="map-academy-icon" aria-expanded={adding === index}
                          aria-label={`${institution.name} 내 시간표에 추가`} title="내 시간표에 추가"
                          onClick={() => { setAdded(null); setAdding(adding === index ? null : index) }}>
                          <CalendarPlus size={18} aria-hidden="true" />
                        </button>
                        <button type="button" className="map-academy-icon" aria-pressed={isSaved}
                          aria-label={`${institution.name} 관심 학원 ${isSaved ? '저장됨' : '저장'}`} title={isSaved ? '관심 학원 저장됨' : '관심 학원 저장'}
                          onClick={() => {
                            try {
                              const on = toggleSavedAcademy({ ...identity, category: getInstitutionCategories(institution)[0]?.label ?? '학원', area: `${place.data.region} ${place.data.district}` })
                              setAdded({ index, message: on ? '관심 학원에 저장했어요. MY에서 볼 수 있어요.' : '관심 학원에서 뺐어요.' })
                            } catch (error) {
                              setAdded({ index, message: error instanceof Error && error.message.includes('까지') ? error.message : '이 브라우저에 저장하지 못했어요.' })
                            }
                          }}>
                          <Heart size={18} fill={isSaved ? 'currentColor' : 'none'} aria-hidden="true" />
                        </button>
                      </div>
                    )
                  })()}
                </div>
                <div className="flex flex-wrap gap-1">{getInstitutionCategories(institution).map((category) => (
                  <span key={category.key} className="rounded-full px-2 py-0.5 text-xs" style={{ color: category.color, backgroundColor: category.softColor }}>{category.label}</span>
                ))}{institution.shuttle_registered && (
                  <span className="rounded-full border border-gray-300 px-2 py-0.5 text-xs text-gray-700"
                    title="학교안전지원시스템 통학버스 등록현황에 있는 기관이에요. 어느 학교를 도는지는 기관에 확인하세요.">통학차량 등록</span>
                )}</div>
                <small className="text-gray-500">{[institution.type, institution.realm].filter(Boolean).join(' · ')}
                  {institution.name && <>{' · '}<a className="text-blue-700 underline" href={naverMapSearchUrl(institution.name, place.data.district)}
                    target="_blank" rel="noopener noreferrer" title={NAVER_TITLE}>네이버 지도에서 찾기</a></>}</small>
                {institution.fees && <FeeDisclosureDetails fees={institution.fees} />}
                {place.kind === 'activity' && institution.key && /^(neis|dojo):/.test(institution.key) && (
                  <a className="block text-[11px] text-gray-500 underline" data-testid="partner-entry-card"
                    href={partnerPath({ entry: 'card', academy: institution.key, name: institution.name })}>이 학원 관계자세요? 정보 등록·수정</a>
                )}
                {adding === index && (
                  <AcademyTimetableForm label={`${getInstitutionCategories(institution)[0]?.label ?? '학원'} · ${institution.name}`}
                    providerKey={institution.key} onNavigate={onNavigate}
                    onDone={(message, path) => { setAdding(null); setAdded({ index, message, path }) }} />
                )}
                {added?.index === index && <p className="map-academy-form__done" role="status">{added.message}
                  {added.path && <> <a href={added.path} onClick={(event) => followLink(event, added.path!, onNavigate)}>우리집 일정에서 보기·빼기</a></>}</p>}
              </li>
            ))}
          </ul>
          {!place.data.institutions.length && <p className="text-sm text-gray-600">기관명 정보 확인 중입니다.</p>}
          <p className="text-xs text-gray-600">초등학생 대상 강좌와 모집 여부는 기관에 확인하세요. 시간표에 담아도 학원 신청이 되지는 않아요.</p>
        </> : <>
          <p className="text-sm">출처: NEIS 학원·교습소정보, 체육도장업 인허가, 전국체육시설 정보, 학교안전지원시스템 통학버스 등록현황</p>
          <p className="text-xs text-gray-600">교육청 신고 교습비는 NEIS 학원·교습소정보의 교습비 공시 중 항목 이름에 기간(4주·8회·3개월 등)이 적힌 것만 보여요. 신고 금액이라 실제 청구액과 다를 수 있어요. 기준일은 NEIS에 교육청 등록 정보가 반영된 날이에요.</p>
          <p className="text-xs text-gray-600">분야는 기관명·공시 분류를 바탕으로 나눈 참고 정보이며 초등 대상 강좌의 확정 분류가 아닙니다. 직선거리는 단지 중심 또는 동별 좌표를 기준으로 계산합니다.</p>
          <DataFreshness sources={['neis-academy']} />
        </>}
      </div>}
    </BottomSheet>
  )
}
