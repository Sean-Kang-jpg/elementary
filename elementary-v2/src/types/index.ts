import type { FeeDisclosure } from '../utils/feeDisclosure'
// 🏫 학교 관련 타입 (ETL 데이터 구조 기반)
export interface School {
  // 기본 정보
  school_id: string // ETL: school_id (B000025614 형식)
  school_name: string // ETL: school_name
  school_type: string // ETL: school_type (초등학교)

  // 주소 정보
  address: string // ETL: address (도로명주소)
  address_old?: string // ETL: address_old (지번주소)
  region: string // ETL: region (서울특별시, 경기도, 인천광역시)
  province: string // ETL: province
  city?: string
  district?: string
  neighborhood?: string

  // 좌표 정보
  latitude: number // ETL: latitude (string을 number로 변환)
  longitude: number // ETL: longitude (string을 number로 변환)

  // 설립 정보
  establishment_date?: string // ETL: establishment_date
  establishment_type?: string // ETL: establishment_type (공립/사립)
  operation_status?: string // ETL: operation_status

  // 교육청 정보
  education_office?: string // ETL: education_office
  education_support_office?: string // ETL: education_support_office

  // 연락처 정보
  homepage?: string | null // ETL: homepage
  phone?: string | null // ETL: phone
  fax?: string | null // ETL: fax
  postal_code?: string | null // ETL: postal_code
  english_name?: string | null // ETL: english_name

  // 학년별 학급수 (KERIS 데이터)
  grade1_classes: number // ETL: grade1_classes
  grade2_classes: number // ETL: grade2_classes
  grade3_classes: number // ETL: grade3_classes
  grade4_classes: number // ETL: grade4_classes
  grade5_classes: number // ETL: grade5_classes
  grade6_classes: number // ETL: grade6_classes

  // 학년별 학생수 (KERIS 데이터)
  grade1_students: number // ETL: grade1_students
  grade2_students: number // ETL: grade2_students
  grade3_students: number // ETL: grade3_students
  grade4_students: number // ETL: grade4_students
  grade5_students: number // ETL: grade5_students
  grade6_students: number // ETL: grade6_students

  // 학년별 학급당 평균
  grade1_per_class?: number // ETL: grade1_per_class
  grade2_per_class?: number // ETL: grade2_per_class
  grade3_per_class?: number // ETL: grade3_per_class
  grade4_per_class?: number // ETL: grade4_per_class
  grade5_per_class?: number // ETL: grade5_per_class
  grade6_per_class?: number // ETL: grade6_per_class

  // 집계 정보
  total_students: number // ETL: total_students (계산된 값)
  teachers: number // ETL: teachers

  // 매칭 정보
  keris_matched: boolean // ETL: keris_matched
  neis_matched?: boolean // ETL: neis_matched
  neis_school_code?: string | null // ETL: neis_school_code

  // 메타 정보
  reference_date?: string // ETL: reference_date
  student_statistics_year?: number
  student_data_status?: string

  // 계산된 필드들 (프론트엔드 사용)
  school_size_category?: 'large' | 'small' // grade1_students >= 80 기준
  coordinates_valid?: boolean // latitude, longitude null 체크
}

// GradeStats 제거 - 개별 필드로 대체됨 (grade1_students, grade1_classes 등)

// 🏠 아파트 관련 타입  
export interface Apartment {
  id: string
  /**
   * 공개 URL에 쓰는 불변 슬러그. `id`(canonical_complex_id)는 K-apt 매칭
   * 결과에 따라 바뀌므로 주소로 쓸 수 없다. ADR-007 참조.
   * 아직 발급되지 않은 단지는 비어 있다.
   */
  public_key: string
  name: string
  address: string
  district: string
  city: string
  latitude: number
  longitude: number
  
  // 아파트 상세 정보
  households: number // 세대수
  building_count: number // 동 수 (0이면 원천 미확인)
  built_year: number // 건축년도
  age: number // 연식
  
  // 주차 정보
  parking_total: number // 총 주차대수
  parking_per_household: number | null // 세대당 주차대수 (null: 원천 세대수가 의심스러워 숨김, utils/parking.ts)
  underground_parking: number // 지하주차
  ground_parking: number // 지상주차
  
  // 공공임대 정보
  public_rental_units: number // 공공임대 세대수
  public_rental_ratio: number // 공공임대 비율 (%)
  private_rental_units?: number // 민간임대 세대수
  rental_units_total?: number // 전체 임대 세대수
  sale_households?: number // 분양 세대수
  
  // 비정규화: 배정 학교 정보
  assigned_school_id: string
  assigned_school_name: string
  /** serving.review_required: 학구 경계 근처 등 점 배정만으로 확정하지 못한 단지 */
  assignment_review_required?: boolean
}

// 🎛️ 필터 관련 타입
export interface FilterState {
  // 학교 필터
  target_grade: number // 기준 학년 (기본: 1)
  min_students: number // 최소 학생수 (기본: 80)
  school_types: ('public' | 'private' | 'national')[]
  evening_care_only: boolean // 저녁 돌봄 운영 학교만 (SQL 23 school_care_statistics)
  
  // 아파트 필터
  min_parking_ratio: number // 최소 주차비율 (기본: 0.5)
  max_apartment_age: number // 최대 연식 (기본: 30)
  max_public_rental_ratio: number // 최대 공공임대 비율 (기본: 100)
  min_households: number // 최소 세대수 (기본: 100)
  
  // 지역 필터
  selected_cities: string[] // 선택된 시/도
  selected_districts: string[] // 선택된 구/군
}

// 🗺️ 지도 관련 타입
export interface Coordinates {
  lat: number
  lng: number
}

export interface MapBounds {
  northeast: Coordinates
  southwest: Coordinates
}

export interface MapState {
  center: { lat: number; lng: number }
  zoom: number
  bounds?: MapBounds
}

export interface MapDisplayLevel {
  level: 'city' | 'district' | 'school'
  zoom_range: [number, number]
}

// 📊 집계 데이터 타입 (축척별 표시용)
export interface CityStats {
  city: string
  total_schools: number
  large_schools: number // 기준 이상
  small_schools: number // 기준 미만
  total_apartments: number
}

export interface DistrictStats {
  district: string
  city: string
  total_schools: number
  large_schools: number
  small_schools: number
  total_apartments: number
}

// 🔍 검색 관련 타입
export interface SearchResult {
  type: 'school' | 'apartment'
  id: string
  name: string
  address: string
  district: string
  city: string
  coordinates: { lat: number; lng: number }
  school?: School
  apartment?: Apartment
  assigned_schools?: Array<{ school_id: string; school_name: string; assignment_rank: number }>
}

export interface AcademyAddress {
  address_id: string
  region: string
  district: string
  latitude: number
  longitude: number
  institution_count: number
  institution_type_counts: Record<string, number>
  realm_counts: Record<string, number>
  institutions: Array<{
    name: string
    type: string
    realm: string
    /** Name-derived categories from the ETL (etl/academy_subjects.py). Absent on rows published before it. */
    subjects?: string[]
    /** Institution key (etl/academy_institutions.py: neis:{교육청}-{지정번호}, dojo:…, sports:…). Absent before the 2026-11 refresh. */
    key?: string
    /** Registered a school vehicle with SchoolSafe (etl/mark_shuttle_registration.py). Absent means not confirmed, not "no shuttle". */
    shuttle_registered?: boolean
    /** School levels the NEIS course list names (etl/academy_levels.py: lower, elem, preschool, secondary, adult). Absent when it names none. */
    levels?: string[]
    /** 교육청 신고 교습비 중 이름에 기간이 적힌 항목과 기준일(etl/academy_fees.py). 없으면 공시가 없거나 기간을 알 수 없는 것. */
    fees?: FeeDisclosure
    /** 학원 제공 · 어디초 확인(SQL 45). 학교 상세가 이 학교 기준으로 붙인다. 공개 목록 자체에는 없다. */
    partner?: { servesSchool: boolean; hasClasses: boolean }
  }>
  top_subjects: string
  straight_distance_m: number
  distance_band: 'core' | 'extended'
  distance_origin_type: 'nearest_building_centroid' | 'complex_centroid'
}

export interface ApartmentAcademySummary {
  canonical_complex_id: string
  core_address_count: number
  extended_address_count: number
  core_institution_count: number
  extended_institution_count: number
  distance_origin_type: 'nearest_building_centroid' | 'complex_centroid'
  updated_at?: string
}

// SQL 27 apartment_transaction_monthly_serving: 공개용 월별·면적대별 실거래 집계.
export interface ApartmentTransactionSummary {
  complex_public_key: string
  deal_month: string
  area_band: 'under_60' | '60_to_84_9999' | '85_to_101_9999' | '102_plus'
  transaction_count: number
  median_amount_10k_krw: number
  source_as_of: string
}

// SQL 23 school_care_statistics: 학교알리미 apiType=59 (방과후학교·돌봄교실 공시).
// 신청·대기 인원은 공시되지 않는다.
export interface SchoolCareStatistics {
  school_id: string
  statistics_year: number
  afternoon_care_rooms: number | null
  afternoon_care_students: number | null
  evening_care_rooms: number | null
  evening_care_students: number | null
  linked_care_rooms: number | null
  linked_care_students: number | null
  afterschool_aptitude_programs: number | null
  afterschool_curriculum_programs: number | null
  afterschool_participants: number | null
}

// SQL 26 school_day_estimates / _weekdays: 학교알리미 2-가 시정표 × NEIS 1학년 교시 수.
// 전년도(source_year) 값을 다음 입학생에게 '예상'으로 보여준다.
export interface SchoolDayEstimateWeekday {
  weekday: 1 | 2 | 3 | 4 | 5 // 1 = 월
  periods: number | null
  dismissal: string | null // 'HH:MM:SS' from PostgREST
  note: 'inferred' | 'school_check_needed' | null
}

export interface SchoolDayEstimate {
  school_id: string
  source_year: number
  applies_to_entry_year: number
  lunch_position: 'after_p4' | 'before_p4'
  lunch_start: string | null
  lunch_end: string | null
  clock_source: string
  periods_source: string
  reviewed_on: string
  weekdays: SchoolDayEstimateWeekday[]
}

// SQL 26 school_care_hours: 학교알리미 15-라 돌봄 운영 시간(기본·연장 분리 표시).
export interface SchoolCareHours {
  school_id: string
  source_year: number
  status: 'stated' | 'school_check_needed'
  afternoon_end: string | null
  extended_end: string | null
  extended_condition: string | null
  morning_hours: string | null
  grades: string | null
  source: string
}

// 1학년이 들을 수 있는 방과후·맞춤형 강좌(학교알리미 15-라 운영계획에서 추출, E05).
// 아직 공개 테이블이 없어 개발 서버의 src/dev-fixtures/에서만 읽는다(시안 단계).
export interface SchoolAfterschoolSection {
  section: string | null
  grade1: 'true' | 'unknown' // 이 반의 값. 같은 강좌라도 반마다 대상 학년이 다를 수 있다
  grade_upper: number | null // 대상 학년 상한('1~6학년' → 6), 모르면 null
  school_wide?: boolean // 반의 학년은 없지만 운영계획이 방과후 대상을 1~6학년으로 밝힌 경우. grade1은 'unknown' 그대로
  days: string | null // '월수' 같이 요일 글자를 붙여 씀, 모르면 null
  start: string | null // 'HH:MM'
  end: string | null
  place?: '돌봄내' | null // SQL 32: 돌봄교실 안에서 운영해 돌봄을 다니는 아이만 참여
  time_source?: 'plan' | 'period_slot' | null // period_slot: '5교시 날' 같은 조건을 요일별 교시 수로 푼 시각
}

export interface SchoolAfterschoolOption {
  kind: '방과후' | '맞춤형'
  name: string
  variant: string | null // 학부모가 수준을 골라야 하는 과정명. 시간만 다른 반이면 null
  category: string
  grade1: 'true' | 'unknown'
  sections: SchoolAfterschoolSection[]
}

// SQL 38 시간대층: 학교·요일별 1학년 시간 창. 같은 창을 쓰는 강좌는 한 행이고 이름은 참고로만 둔다.
export interface SchoolAfterschoolSlot {
  kind: '맞춤형' | '저학년방과후' | '전학년방과후' | '학년미기재방과후'
  weekday: number // 1 = 월
  start: string // 'HH:MM'
  end: string
  courses: string[]
  place: '돌봄내' | null // 돌봄을 다니는 아이만 참여
  time_source: 'plan' | 'period_slot' // period_slot: '5교시 날' 같은 조건을 요일별 교시 수로 풀어 낸 시각
}

// SQL 38 school_afterschool_checks 중 아직 학교 확인을 마치지 않은 항목
export interface SchoolAfterschoolCheck {
  reason: string
  weekday: number | null
}

export interface SchoolAfterschool {
  school_id: string
  source_year: number
  // A·B: 요일·종료 시각을 대부분 읽어 시간 막대를 그린다. C: 강좌 목록만(시각 또는 대상 학년 미기재)
  tier: 'A' | 'B' | 'C'
  term: string | null
  options: SchoolAfterschoolOption[]
  note: string | null
  // SQL 38이 없거나 개발용 예시면 null이고, 카드는 options로 막대를 그린다
  slots?: SchoolAfterschoolSlot[] | null
  checks?: SchoolAfterschoolCheck[]
}

// SQL 23 nearby_care_centers(): 다함께돌봄센터(서울 우리동네키움센터 포함).
export interface CareCenter {
  center_id: string
  center_kind: '다함께돌봄센터' | '우리동네키움센터'
  name: string
  address: string
  address_detail: string | null
  phone: string | null
  capacity: number | null
  term_hours: string | null
  vacation_hours: string | null
  latitude: number
  longitude: number
  source_updated_on: string | null
  straight_distance_m: number
}

// 💾 캐시 관련 타입
export interface CacheEntry<T> {
  data: T
  timestamp: number
  ttl: number // Time To Live (ms)
}

export interface RegionalCache {
  schools: CacheEntry<School[]>
  apartments: CacheEntry<Apartment[]>
  city_stats: CacheEntry<CityStats[]>
  district_stats: CacheEntry<DistrictStats[]>
}

// 🎯 UI 상태 타입
export interface UIState {
  sidebar_open: boolean
  bottom_sheet_open: boolean
  selected_school?: School
  selected_apartment?: Apartment
  loading: boolean
  error?: string
}

// 📱 반응형 관련 타입
export type BreakPoint = 'mobile' | 'tablet' | 'desktop'

export interface ResponsiveState {
  breakpoint: BreakPoint
  is_mobile: boolean
  sidebar_mode: 'overlay' | 'side' // 모바일: overlay, 데스크톱: side
}

export const UNLIMITED_APARTMENT_AGE = 200
