import { supabase } from '../lib/supabase'
import { UNLIMITED_APARTMENT_AGE } from '../types'
import type { AcademyAddress, Apartment, ApartmentAcademySummary, ApartmentTransactionSummary, CareCenter, Coordinates, FilterState, MapBounds, School, SchoolAfterschool, SchoolAfterschoolCheck, SchoolAfterschoolOption, SchoolAfterschoolSection, SchoolAfterschoolSlot, SchoolCareHours, SchoolCareStatistics, SchoolDayEstimate, SchoolDayEstimateWeekday, SearchResult } from '../types'
import { regionCenter, regionHasCityLevel, regionsIntersectingBounds } from '../constants/regionRegistry'
import { getSchoolNeighborhoodLabel } from '../utils/clusterUtils'
import { DEFAULT_CENTERS, generateCacheKey, getDisplayMode } from '../utils/mapUtils'
import { distanceKm, type NearbySchool } from '../utils/nearbySchools'
import { plausibleParkingRatio } from '../utils/parking'
import { toFeeDisclosure } from '../utils/feeDisclosure'

export interface RegionData {
  region: string
  region_name: string
  total_schools: number
  total_students: number
  avg_students_per_school: number
  keris_integration_rate: number
  center: Coordinates
}

export interface ReportScatterRow {
  schoolId: string
  schoolName: string
  region: string
  grade1Students: number
  complexName: string
  households: number | null
  builtYear: number | null
  parkingRatio: number | null
  undergroundParking: number | null
}

let reportScatterRowsPromise: Promise<ReportScatterRow[]> | null = null

type SchoolMasterRow = Record<string, unknown>
type ApartmentServingRow = Record<string, unknown>

const SCHOOL_SELECT_FIELDS = [
  'school_id', 'school_name', 'school_type', 'road_address', 'legal_address', 'region',
  'latitude', 'longitude', 'establishment_date', 'establishment_type', 'operation_status',
  'education_office', 'education_support_office', 'homepage', 'phone',
  ...Array.from({ length: 6 }, (_, index) => `grade${index + 1}_students`),
  ...Array.from({ length: 6 }, (_, index) => `grade${index + 1}_classes`),
  ...Array.from({ length: 6 }, (_, index) => `grade${index + 1}_per_class`),
  'total_students', 'teachers', 'reference_date', 'student_statistics_year', 'student_data_status',
].join(',')

const APARTMENT_SELECT_FIELDS = [
  'school_id', 'school_name', 'canonical_complex_id', 'complex_public_key',
  'complex_name', 'road_address',
  'region', 'district', 'latitude', 'longitude', 'households', 'building_count', 'use_approval_year',
  'parking_total', 'parking_ground', 'parking_underground', 'parking_per_household',
  'sale_households', 'rental_units_total', 'public_rental_units', 'private_rental_units',
  'public_rental_ratio', 'assignment_rank', 'review_required',
].join(',')

class DataCache {
  private cache = new Map<string, { data: School[] | RegionData[]; timestamp: number }>()
  private readonly ttl = 30 * 60 * 1000

  get(key: string) {
    const entry = this.cache.get(key)
    if (!entry || Date.now() - entry.timestamp > this.ttl) {
      this.cache.delete(key)
      return null
    }
    return entry.data
  }

  set(key: string, data: School[] | RegionData[]) {
    this.cache.set(key, { data, timestamp: Date.now() })
    if (this.cache.size > 50) this.cache.delete(this.cache.keys().next().value as string)
  }

  clear() {
    this.cache.clear()
  }
}

const dataCache = new DataCache()
const matchingSchoolCache = new Map<string, { ids: Set<string>; count: number; timestamp: number }>()
let crossFilterRpcAvailable: boolean | null = null

// A database without SQL 23 answers "no such table/function"; the care sections
// then render nothing, so the app can ship before the migration.
const CARE_NOT_DEPLOYED = new Set(['PGRST202', 'PGRST205', '42883', '42P01'])

const SCHOOL_TYPE_VALUES: Record<FilterState['school_types'][number], string> = {
  public: '공립',
  private: '사립',
  national: '국립',
}

export const hasApartmentFilters = (filters: FilterState) => (
  filters.min_households > 0
  || filters.min_parking_ratio > 0
  || filters.max_apartment_age < UNLIMITED_APARTMENT_AGE
  || filters.max_public_rental_ratio < 100
)

const matchingSchoolParams = (filters: FilterState) => ({
  p_target_grade: filters.target_grade,
  p_min_students: filters.min_students,
  p_school_types: filters.school_types.map((type) => SCHOOL_TYPE_VALUES[type]),
  p_regions: filters.selected_cities.length ? filters.selected_cities : null,
  p_districts: filters.selected_districts.length ? filters.selected_districts : null,
  p_apply_apartment_filters: hasApartmentFilters(filters),
  p_min_households: filters.min_households,
  p_min_parking_ratio: filters.min_parking_ratio,
  p_min_use_approval_year: filters.max_apartment_age < UNLIMITED_APARTMENT_AGE
    ? new Date().getFullYear() - filters.max_apartment_age
    : null,
  p_max_public_rental_ratio: filters.max_public_rental_ratio,
})

const matchingSchoolKey = (filters: FilterState) => JSON.stringify(matchingSchoolParams(filters))

const needsMatchingSchoolSet = (filters: FilterState) => (
  hasApartmentFilters(filters) || filters.selected_districts.length > 0
)

const isMissingCrossFilterRpc = (error: { code?: string; message?: string }) => (
  error.code === 'PGRST202'
  || error.code === '42883'
  || Boolean(error.message?.includes('filter_school_ids'))
)

const fetchMatchingSchoolSet = async (filters: FilterState) => {
  const cacheKey = matchingSchoolKey(filters)
  const cached = matchingSchoolCache.get(cacheKey)
  if (cached && Date.now() - cached.timestamp < 5 * 60 * 1000) return cached
  if (crossFilterRpcAvailable === false) return null

  const ids = new Set<string>()
  let totalCount = 0
  for (let start = 0; ; start += 1000) {
    const { data, error } = await supabase
      .rpc('filter_school_ids', matchingSchoolParams(filters))
      .range(start, start + 999)
    if (error) {
      if (isMissingCrossFilterRpc(error)) {
        crossFilterRpcAvailable = false
        return null
      }
      throw error
    }
    crossFilterRpcAvailable = true
    const rows = (data || []) as Array<{ school_id: string; total_count: number | string }>
    rows.forEach((row) => ids.add(String(row.school_id)))
    if (rows[0]) totalCount = Number(rows[0].total_count) || 0
    if (rows.length < 1000) break
  }

  const result = { ids, count: totalCount, timestamp: Date.now() }
  matchingSchoolCache.set(cacheKey, result)
  return result
}

export const getFilteredSchoolCount = async (filters: FilterState): Promise<number | null> => {
  if (filters.evening_care_only) {
    // The cross-filter RPC does not know about care, so count its ids that also run evening care.
    const [matching, evening] = await Promise.all([fetchMatchingSchoolSet(filters), getEveningCareSchoolIds()])
    if (!matching || !evening) return null
    let count = 0
    matching.ids.forEach((id) => { if (evening.has(id)) count += 1 })
    return count
  }
  const cached = matchingSchoolCache.get(matchingSchoolKey(filters))
  if (cached && Date.now() - cached.timestamp < 5 * 60 * 1000) return cached.count
  if (crossFilterRpcAvailable === false) return null

  try {
    const { data, error } = await supabase
      .rpc('filter_school_ids', matchingSchoolParams(filters))
      .limit(1)
    if (error) {
      if (isMissingCrossFilterRpc(error)) {
        crossFilterRpcAvailable = false
        return null
      }
      throw error
    }
    crossFilterRpcAvailable = true
    const rows = (data || []) as Array<{ total_count: number | string }>
    return rows[0] ? Number(rows[0].total_count) || 0 : 0
  } catch (error) {
    console.warn('교차 필터 결과 수 조회 실패:', error)
    return null
  }
}

let eveningCareRequest: Promise<Set<string> | null> | null = null

/**
 * Schools whose disclosure shows an evening care room (SQL 23, about 900). One
 * read per visit: the disclosure changes yearly. A database without SQL 23
 * yields null, and the filter then leaves the list as it is rather than empty.
 */
const getEveningCareSchoolIds = (): Promise<Set<string> | null> => {
  if (!eveningCareRequest) {
    eveningCareRequest = (async () => {
      const ids = new Set<string>()
      for (let start = 0; ; start += 1000) {
        const { data, error } = await supabase
          .from('school_care_statistics')
          .select('school_id')
          .gt('evening_care_rooms', 0)
          .range(start, start + 999)
        if (error) {
          if (!CARE_NOT_DEPLOYED.has(error.code)) console.warn('저녁 돌봄 학교 조회 실패:', error.message)
          eveningCareRequest = null
          return null
        }
        data?.forEach((row) => ids.add(String(row.school_id)))
        if (!data || data.length < 1000) return ids
      }
    })()
  }
  return eveningCareRequest
}

const applyEveningCareFilter = async (schools: School[], filters: FilterState) => {
  if (!filters.evening_care_only) return schools
  const evening = await getEveningCareSchoolIds()
  return evening ? schools.filter((school) => evening.has(school.school_id)) : schools
}

const applyMatchingSchoolFilter = async (schools: School[], filters: FilterState) => {
  const districtFilteredSchools = await applyEveningCareFilter(
    filters.selected_districts.length
      ? schools.filter((school) => filters.selected_districts.includes(school.district || ''))
      : schools,
    filters,
  )
  if (!needsMatchingSchoolSet(filters)) return districtFilteredSchools
  const matching = await fetchMatchingSchoolSet(filters)
  return matching
    ? districtFilteredSchools.filter((school) => matching.ids.has(school.school_id))
    : districtFilteredSchools
}

const numberValue = (value: unknown): number => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

const addressParts = (address: string) => {
  const parts = address.trim().split(/\s+/)
  // Provinces put a city between region and district (경기도 성남시 분당구);
  // metropolitan cities and Sejong go straight to the district.
  const hasCityLevel = regionHasCityLevel(parts[0] || '')
  const city = hasCityLevel ? parts[1] || '' : parts[0] || ''
  const subDistrict = hasCityLevel && /구$/.test(parts[2] || '') ? parts[2] : ''

  return {
    city,
    district: hasCityLevel
      ? [city, subDistrict].filter(Boolean).join(' ')
      : parts[1] || '',
  }
}

const getNeighborhood = (legalAddress: string) => (
  legalAddress.trim().split(/\s+/).find((part) => /(?:동|읍|면|가)$/.test(part)) || ''
)

const toSchool = (row: SchoolMasterRow): School => {
  const address = String(row.road_address || row.legal_address || '')
  const legalAddress = String(row.legal_address || '')
  const parts = addressParts(address)
  const region = String(row.region || address.split(/\s+/)[0] || '')
  return {
    school_id: String(row.school_id),
    school_name: String(row.school_name || ''),
    school_type: String(row.school_type || '초등학교'),
    address,
    address_old: row.legal_address ? String(row.legal_address) : undefined,
    region,
    province: region,
    city: parts.city,
    district: parts.district,
    neighborhood: getNeighborhood(legalAddress),
    latitude: numberValue(row.latitude),
    longitude: numberValue(row.longitude),
    establishment_date: row.establishment_date ? String(row.establishment_date) : undefined,
    establishment_type: row.establishment_type ? String(row.establishment_type) : undefined,
    operation_status: row.operation_status ? String(row.operation_status) : undefined,
    education_office: row.education_office ? String(row.education_office) : undefined,
    education_support_office: row.education_support_office ? String(row.education_support_office) : undefined,
    homepage: row.homepage ? String(row.homepage) : null,
    phone: row.phone ? String(row.phone) : null,
    grade1_students: numberValue(row.grade1_students),
    grade2_students: numberValue(row.grade2_students),
    grade3_students: numberValue(row.grade3_students),
    grade4_students: numberValue(row.grade4_students),
    grade5_students: numberValue(row.grade5_students),
    grade6_students: numberValue(row.grade6_students),
    grade1_classes: numberValue(row.grade1_classes),
    grade2_classes: numberValue(row.grade2_classes),
    grade3_classes: numberValue(row.grade3_classes),
    grade4_classes: numberValue(row.grade4_classes),
    grade5_classes: numberValue(row.grade5_classes),
    grade6_classes: numberValue(row.grade6_classes),
    grade1_per_class: numberValue(row.grade1_per_class),
    grade2_per_class: numberValue(row.grade2_per_class),
    grade3_per_class: numberValue(row.grade3_per_class),
    grade4_per_class: numberValue(row.grade4_per_class),
    grade5_per_class: numberValue(row.grade5_per_class),
    grade6_per_class: numberValue(row.grade6_per_class),
    total_students: numberValue(row.total_students),
    teachers: numberValue(row.teachers),
    keris_matched: Boolean(row.student_data_status),
    reference_date: row.reference_date ? String(row.reference_date) : undefined,
    student_statistics_year: numberValue(row.student_statistics_year) || undefined,
    student_data_status: row.student_data_status ? String(row.student_data_status) : undefined,
    school_size_category: numberValue(row.grade1_students) >= 80 ? 'large' : 'small',
    coordinates_valid: row.latitude != null && row.longitude != null,
  }
}

const establishmentTypeAllowed = (school: School, filters: FilterState) => {
  const typeMap: Record<string, FilterState['school_types'][number]> = {
    공립: 'public',
    사립: 'private',
    국립: 'national',
  }
  const type = typeMap[school.establishment_type || '']
  return !type || filters.school_types.includes(type)
}

export const fetchRegionData = async (
  bounds: MapBounds,
  zoomLevel: number,
  filters: FilterState,
): Promise<School[] | RegionData[]> => {
  const cacheKey = generateCacheKey(
    bounds,
    zoomLevel,
    filters.target_grade,
    filters.min_students,
    JSON.stringify({
      schoolTypes: filters.school_types,
      eveningCare: filters.evening_care_only,
      cities: filters.selected_cities,
      districts: filters.selected_districts,
      apartments: {
        minHouseholds: filters.min_households,
        minParkingRatio: filters.min_parking_ratio,
        maxAge: filters.max_apartment_age,
        maxPublicRentalRatio: filters.max_public_rental_ratio,
      },
    }),
  )
  const cached = dataCache.get(cacheKey)
  if (cached) return cached

  const data = getDisplayMode(zoomLevel) === 'SCHOOLS'
    ? await fetchSchoolDetailData(bounds, filters)
    : await fetchRegionAggregatedData(filters)
  dataCache.set(cacheKey, data)
  return data
}

export const fetchRegionAggregatedData = async (filters: FilterState): Promise<RegionData[]> => {
  // Region totals do not depend on the viewport, so panning must not re-read the whole table.
  const cacheKey = `region-aggregate_${JSON.stringify({
    cities: filters.selected_cities,
    schoolTypes: filters.school_types,
    eveningCare: filters.evening_care_only,
  })}`
  const cached = dataCache.get(cacheKey)
  if (cached) return cached as RegionData[]

  const rows: SchoolMasterRow[] = []
  for (let start = 0; ; start += 1000) {
    let query = supabase
      .from('school_master')
      .select('school_id,road_address,legal_address,region,total_students,student_data_status,establishment_type')

    if (filters.selected_cities.length) query = query.in('region', filters.selected_cities)
    const { data, error } = await query.range(start, start + 999)
    if (error) throw error
    rows.push(...(data || []))
    if (!data || data.length < 1000) break
  }

  const stats = new Map<string, { schools: number; students: number; observed: number }>()
  const regionSchools = await applyEveningCareFilter(rows.map(toSchool).filter((school) => establishmentTypeAllowed(school, filters)), filters)
  regionSchools.forEach((school) => {
    const current = stats.get(school.region) || { schools: 0, students: 0, observed: 0 }
    current.schools += 1
    current.students += school.total_students
    if (school.student_data_status) current.observed += 1
    stats.set(school.region, current)
  })

  const regions = Array.from(stats, ([region, value]) => ({
    region,
    region_name: region,
    total_schools: value.schools,
    total_students: value.students,
    avg_students_per_school: value.schools ? value.students / value.schools : 0,
    keris_integration_rate: value.schools ? value.observed / value.schools * 100 : 0,
    center: getRegionCenter(region),
  }))
  dataCache.set(cacheKey, regions)
  return regions
}

export const fetchSchoolDetailData = async (bounds: MapBounds, filters: FilterState): Promise<School[]> => {
  const gradeColumn = `grade${filters.target_grade}_students`
  let query = supabase
    .from('school_master')
    .select(SCHOOL_SELECT_FIELDS)
    .gte('latitude', bounds.southwest.lat)
    .lte('latitude', bounds.northeast.lat)
    .gte('longitude', bounds.southwest.lng)
    .lte('longitude', bounds.northeast.lng)
    .gte(gradeColumn, filters.min_students)

  if (filters.selected_cities.length) query = query.in('region', filters.selected_cities)
  const { data, error } = await query.limit(1000)
  if (error) throw error
  const rows = (data || []) as unknown as SchoolMasterRow[]
  const schools = rows.map(toSchool).filter((school) => establishmentTypeAllowed(school, filters))
  return applyMatchingSchoolFilter(schools, filters)
}

/**
 * Regions to read for a viewport: the selected regions narrowed to those whose
 * registry envelope is actually on screen.
 *
 * District and neighborhood totals must stay full-area rather than
 * viewport-clipped, so this scopes by region rather than by bounds. A district
 * never spans two regions, so every total the map can show stays complete.
 */
const regionsInView = (bounds: MapBounds, filters: FilterState): string[] => {
  const visible = regionsIntersectingBounds(bounds)
  const selected = filters.selected_cities.length ? filters.selected_cities : visible
  const scoped = selected.filter((region) => visible.includes(region))
  return scoped.length ? scoped : selected
}

export const fetchDistrictOverviewData = async (
  bounds: MapBounds,
  filters: FilterState,
): Promise<School[]> => {
  const gradeColumn = `grade${filters.target_grade}_students`
  const regions = regionsInView(bounds, filters)
  const cacheKey = `district-overview_${JSON.stringify({
    grade: filters.target_grade,
    minStudents: filters.min_students,
    schoolTypes: filters.school_types,
    eveningCare: filters.evening_care_only,
    cities: regions,
    districts: filters.selected_districts,
    minHouseholds: filters.min_households,
    minParkingRatio: filters.min_parking_ratio,
    maxApartmentAge: filters.max_apartment_age,
    maxPublicRentalRatio: filters.max_public_rental_ratio,
  })}`
  const cached = dataCache.get(cacheKey)
  if (cached) return cached as School[]

  const rows: SchoolMasterRow[] = []
  for (let start = 0; ; start += 1000) {
    let query = supabase
      .from('school_master')
      .select([
        'school_id', 'school_name', 'school_type', 'road_address', 'legal_address', 'region',
        'latitude', 'longitude', 'establishment_type', gradeColumn,
      ].join(','))
      .gte(gradeColumn, filters.min_students)

    if (regions.length) query = query.in('region', regions)
    const { data, error } = await query.range(start, start + 999)
    if (error) throw error
    rows.push(...((data || []) as unknown as SchoolMasterRow[]))
    if (!data || data.length < 1000) break
  }

  const schoolCandidates = rows
    .map(toSchool)
    .filter((school) => establishmentTypeAllowed(school, filters))
    .filter((school) => filters.selected_districts.length === 0 || filters.selected_districts.includes(school.district || ''))
  const schools = await applyMatchingSchoolFilter(schoolCandidates, filters)
  dataCache.set(cacheKey, schools)
  return schools
}

export const fetchSchoolsByAdministrativeArea = async (
  region: string,
  district: string,
  neighborhood: string | null,
  filters: FilterState,
): Promise<School[]> => {
  const gradeColumn = `grade${filters.target_grade}_students`
  let query = supabase
    .from('school_master')
    .select(SCHOOL_SELECT_FIELDS)
    .eq('region', region)
    .or(`legal_address.ilike.%${district}%,road_address.ilike.%${district}%`)
    .gte(gradeColumn, filters.min_students)

  const { data, error } = await query.limit(1000)
  if (error) throw error
  const schools = ((data || []) as unknown as SchoolMasterRow[])
    .map(toSchool)
    .filter((school) => establishmentTypeAllowed(school, filters))
    .filter((school) => school.district === district)
    .filter((school) => !neighborhood || getSchoolNeighborhoodLabel(school) === neighborhood)
  return applyMatchingSchoolFilter(schools, filters)
}

export const fetchSchoolsByIds = async (
  schoolIds: string[],
  filters: FilterState,
): Promise<School[]> => {
  if (schoolIds.length === 0) return []

  const gradeColumn = `grade${filters.target_grade}_students`
  const { data, error } = await supabase
    .from('school_master')
    .select(SCHOOL_SELECT_FIELDS)
    .in('school_id', schoolIds)
    .gte(gradeColumn, filters.min_students)
    .limit(1000)

  if (error) throw error
  const schools = ((data || []) as unknown as SchoolMasterRow[])
    .map(toSchool)
    .filter((school) => establishmentTypeAllowed(school, filters))
  return applyMatchingSchoolFilter(schools, filters)
}

export const searchSchoolsByName = async (searchTerm: string, region?: string): Promise<School[]> => {
  let query = supabase.from('school_master').select(SCHOOL_SELECT_FIELDS).ilike('school_name', `%${searchTerm}%`)
  if (region) query = query.eq('region', region)
  const { data, error } = await query.limit(20)
  if (error) throw error
  return ((data || []) as unknown as SchoolMasterRow[]).map(toSchool)
}

const toApartment = (row: ApartmentServingRow): Apartment => {
  const currentYear = new Date().getFullYear()
  const households = numberValue(row.households)
  const builtYear = numberValue(row.use_approval_year)
  return {
    id: String(row.canonical_complex_id),
    public_key: String(row.complex_public_key || ''),
    name: String(row.complex_name || ''),
    address: String(row.road_address || ''),
    district: String(row.district || ''),
    city: String(row.region || ''),
    latitude: numberValue(row.latitude),
    longitude: numberValue(row.longitude),
    households,
    building_count: numberValue(row.building_count),
    built_year: builtYear,
    age: builtYear ? currentYear - builtYear : 0,
    parking_total: numberValue(row.parking_total),
    parking_per_household: plausibleParkingRatio(numberValue(row.parking_per_household)),
    underground_parking: numberValue(row.parking_underground),
    ground_parking: numberValue(row.parking_ground),
    public_rental_units: numberValue(row.public_rental_units),
    public_rental_ratio: numberValue(row.public_rental_ratio),
    private_rental_units: numberValue(row.private_rental_units),
    rental_units_total: numberValue(row.rental_units_total),
    sale_households: numberValue(row.sale_households),
    assigned_school_id: String(row.school_id || ''),
    assigned_school_name: String(row.school_name || ''),
    assignment_review_required: row.review_required === true,
  }
}

export const searchMapEntities = async (searchTerm: string): Promise<SearchResult[]> => {
  const term = searchTerm.trim()
  if (term.length < 2) return []

  const [schoolResponse, apartmentResponse] = await Promise.all([
    supabase
      .from('school_master')
      .select(SCHOOL_SELECT_FIELDS)
      .ilike('school_name', `%${term}%`)
      .order('school_name')
      .limit(8),
    supabase
      .from('school_apartment_serving')
      .select(APARTMENT_SELECT_FIELDS)
      .ilike('complex_name', `%${term}%`)
      .order('assignment_rank')
      .order('households', { ascending: false, nullsFirst: false })
      .limit(40),
  ])

  if (schoolResponse.error) throw schoolResponse.error
  if (apartmentResponse.error) throw apartmentResponse.error

  const schools = ((schoolResponse.data || []) as unknown as SchoolMasterRow[])
    .map(toSchool)
    .map((school): SearchResult => ({
      type: 'school',
      id: school.school_id,
      name: school.school_name,
      address: school.address,
      district: school.district || '',
      city: school.city || school.region,
      coordinates: { lat: school.latitude, lng: school.longitude },
      school,
    }))

  const apartmentsById = new Map<string, SearchResult>()
  ;((apartmentResponse.data || []) as unknown as ApartmentServingRow[]).forEach((row) => {
    const apartment = toApartment(row)
    const assignment = {
      school_id: apartment.assigned_school_id,
      school_name: apartment.assigned_school_name,
      assignment_rank: numberValue(row.assignment_rank) || 1,
    }
    const existing = apartmentsById.get(apartment.id)
    if (existing) {
      if (!existing.assigned_schools?.some((school) => school.school_id === assignment.school_id)) {
        existing.assigned_schools?.push(assignment)
      }
    } else {
      apartmentsById.set(apartment.id, {
        type: 'apartment',
        id: apartment.id,
        name: apartment.name,
        address: apartment.address,
        district: apartment.district,
        city: apartment.city,
        coordinates: { lat: apartment.latitude, lng: apartment.longitude },
        apartment,
        assigned_schools: [assignment],
      })
    }
  })

  return [...schools, ...Array.from(apartmentsById.values()).slice(0, 8)]
}

export const getSchoolDetail = async (schoolId: string): Promise<School | null> => {
  const { data, error } = await supabase.from('school_master').select(SCHOOL_SELECT_FIELDS).eq('school_id', schoolId).maybeSingle()
  if (error) throw error
  return data ? toSchool(data as unknown as SchoolMasterRow) : null
}

const NEARBY_SCHOOL_FIELDS = 'school_id,school_name,school_type,region,road_address,legal_address,establishment_type,'
  + 'latitude,longitude,grade1_students,grade1_classes,grade1_per_class,total_students'
const nearbySchoolCache = new Map<string, NearbySchool[]>()

/**
 * 가장 가까운 학교 몇 곳. 프리렌더의 `nearbySchools()`(api/detail.js)와 같은
 * 범위·개수다. PostgREST는 거리로 정렬하지 못하므로 사방 약 5km 상자를 읽어
 * 여기서 정렬한다 — 서울에서도 백 곳 남짓이다.
 */
export const getNearbySchools = async (school: School, count = 5): Promise<NearbySchool[]> => {
  const cached = nearbySchoolCache.get(school.school_id)
  if (cached) return cached
  if (!school.latitude || !school.longitude) return []
  const { data, error } = await supabase
    .from('school_master')
    .select(NEARBY_SCHOOL_FIELDS)
    .gte('latitude', school.latitude - 0.05)
    .lte('latitude', school.latitude + 0.05)
    .gte('longitude', school.longitude - 0.06)
    .lte('longitude', school.longitude + 0.06)
    .limit(400)
  if (error) throw error
  const nearby = ((data || []) as unknown as SchoolMasterRow[])
    .map(toSchool)
    .filter((other) => other.school_id !== school.school_id && other.latitude && other.longitude)
    .map((other) => ({ school: other, distanceKm: distanceKm(school, other) }))
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, count)
  nearbySchoolCache.set(school.school_id, nearby)
  return nearby
}

/**
 * 공개 슬러그로 단지를 찾는다. 외부 링크나 검색 결과로 들어온 사람이 처음
 * 도달하는 경로다.
 *
 * 한 단지가 여러 학교에 배정되면 serving에 행이 여러 개이므로, 대표 배정
 * (`assignment_rank`가 가장 작은 행)을 아파트 정보의 출처로 삼고 나머지
 * 학교는 함께 돌려준다. 배정이 하나뿐인 것처럼 보여주면 그 자체가 오해다.
 */
export const getApartmentByPublicKey = async (
  publicKey: string,
): Promise<{ apartment: Apartment; schoolIds: string[] } | null> => {
  const { data, error } = await supabase
    .from('school_apartment_serving')
    .select(APARTMENT_SELECT_FIELDS)
    .eq('complex_public_key', publicKey.toUpperCase())
    .order('assignment_rank', { ascending: true })
  if (error) throw error

  const rows = (data || []) as unknown as ApartmentServingRow[]
  if (!rows.length) return null
  return {
    apartment: toApartment(rows[0]),
    schoolIds: [...new Set(rows.map((row) => String(row.school_id)).filter(Boolean))],
  }
}

export interface ResolvedApartmentKey {
  status: 'served' | 'moved' | 'pending'
  current_key: string
  complex_name: string | null
  road_address: string | null
  region: string | null
  households: number | null
  latitude: number | null
  longitude: number | null
}

/**
 * serving에 없는 공개 키가 무엇을 가리키는지 묻는다(SQL 43). 합쳐진 단지의 옛 키는
 * 지금 키(`moved`)를, 배정 학교가 아직 없는 단지의 키는 이름과 위치(`pending`)를 돌려준다.
 * 발급된 적 없는 키이거나 함수가 아직 없으면 null이다.
 */
export const resolveApartmentPublicKey = async (publicKey: string): Promise<ResolvedApartmentKey | null> => {
  const { data, error } = await supabase.rpc('resolve_apartment_public_key', { p_key: publicKey.toUpperCase() })
  if (error) {
    if (error.code !== 'PGRST202' && error.code !== '42883') console.warn('apartment key lookup unavailable', error.message)
    return null
  }
  const row = (data as ResolvedApartmentKey[] | null)?.[0]
  return row ?? null
}

/**
 * 단지의 공개 실거래 집계 중 각 면적대의 최신 월 한 건만 돌려준다.
 * 계약일 원문은 UI 계약에 포함하지 않는다.
 */
export const getApartmentTransactionSummaries = async (
  publicKey: string,
): Promise<ApartmentTransactionSummary[]> => {
  if (!publicKey) return []
  const { data, error } = await supabase
    .from('apartment_transaction_monthly_serving')
    .select('complex_public_key,deal_month,area_band,transaction_count,median_amount_10k_krw,source_as_of')
    .eq('complex_public_key', publicKey.toUpperCase())
    .order('deal_month', { ascending: false })
    .limit(48)
  if (error) throw error

  const latestByBand = new Map<string, ApartmentTransactionSummary>()
  for (const row of (data || []) as unknown as Array<Record<string, unknown>>) {
    const areaBand = String(row.area_band) as ApartmentTransactionSummary['area_band']
    if (latestByBand.has(areaBand)) continue
    latestByBand.set(areaBand, {
      complex_public_key: String(row.complex_public_key),
      deal_month: String(row.deal_month),
      area_band: areaBand,
      transaction_count: numberValue(row.transaction_count),
      median_amount_10k_krw: numberValue(row.median_amount_10k_krw),
      source_as_of: String(row.source_as_of),
    })
  }
  return [...latestByBand.values()]
}

const loadReportScatterRows = async (): Promise<ReportScatterRow[]> => {
  const fetchAll = async (table: 'school_master' | 'school_apartment_serving', fields: string) => {
    const rows: Array<Record<string, unknown>> = []
    for (let start = 0; ; start += 1000) {
      const { data, error } = await supabase.from(table).select(fields).range(start, start + 999)
      if (error) throw error
      rows.push(...((data || []) as unknown as Array<Record<string, unknown>>))
      if (!data || data.length < 1000) break
    }
    return rows
  }
  const [schoolRows, servingRows] = await Promise.all([
    fetchAll('school_master', 'school_id,school_name,region,grade1_students'),
    fetchAll('school_apartment_serving', 'school_id,complex_name,households,use_approval_year,parking_per_household,parking_underground'),
  ])

  const schools = new Map(
    schoolRows.map((row) => [
      String(row.school_id),
      {
        name: String(row.school_name || ''),
        region: String(row.region || ''),
        grade1Students: numberValue(row.grade1_students),
      },
    ]),
  )
  return servingRows.flatMap((row) => {
    const school = schools.get(String(row.school_id))
    if (!school) return []
    const households = row.households == null || row.households === '' ? null : numberValue(row.households)
    const builtYear = row.use_approval_year == null || row.use_approval_year === '' ? null : numberValue(row.use_approval_year)
    const parkingRatio = row.parking_per_household == null || row.parking_per_household === '' ? null : plausibleParkingRatio(numberValue(row.parking_per_household))
    const undergroundParking = row.parking_underground == null || row.parking_underground === '' ? null : numberValue(row.parking_underground)
    return [{
      schoolId: String(row.school_id),
      schoolName: school.name,
      region: school.region,
      grade1Students: school.grade1Students,
      complexName: String(row.complex_name || ''),
      households,
      builtYear,
      parkingRatio,
      undergroundParking,
    }]
  })
}

export const fetchReportScatterRows = (): Promise<ReportScatterRow[]> => {
  if (!reportScatterRowsPromise) {
    reportScatterRowsPromise = loadReportScatterRows().catch((error) => {
      reportScatterRowsPromise = null
      throw error
    })
  }
  return reportScatterRowsPromise
}

export const getAllRegionsSummary = async (): Promise<RegionData[]> => fetchRegionAggregatedData({
  target_grade: 1,
  min_students: 0,
  school_types: ['public', 'private', 'national'],
  evening_care_only: false,
  min_parking_ratio: 0,
  max_apartment_age: UNLIMITED_APARTMENT_AGE,
  max_public_rental_ratio: 100,
  min_households: 0,
  selected_cities: [],
  selected_districts: [],
})

export const getApartmentsNearSchool = async (
  schoolId: string,
  filters?: FilterState,
): Promise<Apartment[]> => {
  const currentYear = new Date().getFullYear()
  let query = supabase
    .from('school_apartment_serving')
    .select(APARTMENT_SELECT_FIELDS)
    .eq('school_id', schoolId)
    .order('households', { ascending: false, nullsFirst: false })
    .order('complex_name')
  if (filters) {
    if (filters.min_households > 0) {
      query = query.gte('households', filters.min_households)
    }
    if (filters.min_parking_ratio > 0) {
      query = query.gte('parking_per_household', filters.min_parking_ratio)
    }
    if (filters.max_apartment_age < UNLIMITED_APARTMENT_AGE) {
      query = query.gte('use_approval_year', currentYear - filters.max_apartment_age)
    }
    if (filters.max_public_rental_ratio < 100) {
      query = query.lte('public_rental_ratio', filters.max_public_rental_ratio)
    }
  }
  const { data, error } = await query.limit(1000)
  if (error) throw error

  return ((data || []) as unknown as ApartmentServingRow[]).map(toApartment)
}

// NEIS realm '직업기술' is adult vocational training (nursing, grooming, certificates,
// online job courses), not something an elementary-school family looks for. Dropped
// here rather than in the RPCs so it applies without waiting for the next academy ETL;
// apartment_academy_summary counts still include them until that run.
const EXCLUDED_ACADEMY_REALMS = new Set(['직업기술'])

const withoutExcludedRealms = (academy: AcademyAddress): AcademyAddress => {
  const excludedCount = Object.entries(academy.realm_counts)
    .filter(([realm]) => EXCLUDED_ACADEMY_REALMS.has(realm))
    .reduce((sum, [, count]) => sum + Number(count || 0), 0)
  if (!excludedCount) return academy
  const institutions = academy.institutions.filter((item) => !EXCLUDED_ACADEMY_REALMS.has(item.realm))
  return {
    ...academy,
    institution_count: Math.max(0, academy.institution_count - excludedCount),
    realm_counts: Object.fromEntries(Object.entries(academy.realm_counts).filter(([realm]) => !EXCLUDED_ACADEMY_REALMS.has(realm))),
    institution_type_counts: academy.institutions.length
      ? institutions.reduce<Record<string, number>>((counts, item) => {
        counts[item.type] = (counts[item.type] || 0) + 1
        return counts
      }, {})
      : academy.institution_type_counts,
    institutions,
  }
}

const toAcademyAddress = (row: Record<string, unknown>): AcademyAddress => ({
  address_id: String(row.address_id),
  region: String(row.region || ''),
  district: String(row.district || ''),
  latitude: numberValue(row.latitude),
  longitude: numberValue(row.longitude),
  institution_count: numberValue(row.institution_count),
  institution_type_counts: (row.institution_type_counts || {}) as Record<string, number>,
  realm_counts: (row.realm_counts || {}) as Record<string, number>,
  institutions: Array.isArray(row.institutions)
    ? row.institutions.map((institution) => {
      const item = institution as Record<string, unknown>
      // subjects: the ETL's name-derived categories (etl/academy_subjects.py).
      const subjects = Array.isArray(item.subjects) ? item.subjects.filter((value): value is string => typeof value === 'string') : undefined
      const key = typeof item.key === 'string' && item.key ? item.key : undefined
      const levels = Array.isArray(item.levels) ? item.levels.filter((value): value is string => typeof value === 'string') : []
      // 교육청 신고 교습비: 기간이 적힌 항목만(utils/feeDisclosure.ts가 다시 거른다).
      const fees = toFeeDisclosure(item.fees)
      return {
        name: String(item.name || ''), type: String(item.type || ''), realm: String(item.realm || ''), subjects, key,
        ...(item.shuttle_registered === true ? { shuttle_registered: true } : {}),
        ...(levels.length ? { levels } : {}),
        ...(fees ? { fees } : {}),
      }
    })
    : [],
  top_subjects: String(row.top_subjects || ''),
  straight_distance_m: numberValue(row.straight_distance_m),
  distance_band: row.distance_band === 'core' ? 'core' : 'extended',
  distance_origin_type: row.distance_origin_type === 'nearest_building_centroid'
    ? 'nearest_building_centroid'
    : 'complex_centroid',
})

const toPublishedAcademies = (data: unknown): AcademyAddress[] => ((data || []) as Array<Record<string, unknown>>)
  .map(toAcademyAddress)
  .map(withoutExcludedRealms)
  .filter((academy) => academy.institution_count > 0)

export const getAcademiesNearApartment = async (canonicalComplexId: string): Promise<AcademyAddress[]> => {
  const { data, error } = await supabase.rpc('nearby_academy_addresses', {
    p_canonical_complex_id: canonicalComplexId,
    p_max_distance_m: 800,
  })
  if (error) throw error
  return toPublishedAcademies(data)
}

export const getAcademiesNearSchool = async (schoolId: string): Promise<AcademyAddress[]> => {
  const { data, error } = await supabase.rpc('nearby_academy_addresses_for_school', {
    p_school_id: schoolId,
    p_max_distance_m: 800,
  })
  if (error) throw error
  return toPublishedAcademies(data)
}

export const getApartmentAcademySummaries = async (
  canonicalComplexIds: string[],
): Promise<Record<string, ApartmentAcademySummary>> => {
  const ids = [...new Set(canonicalComplexIds.filter(Boolean))]
  if (!ids.length) return {}

  const { data, error } = await supabase
    .from('apartment_academy_summary')
    .select('canonical_complex_id,core_address_count,extended_address_count,core_institution_count,extended_institution_count,distance_origin_type,updated_at')
    .in('canonical_complex_id', ids)
  if (error) throw error

  return ((data || []) as ApartmentAcademySummary[]).reduce<Record<string, ApartmentAcademySummary>>((result, row) => {
    result[row.canonical_complex_id] = row
    return result
  }, {})
}

export const getSchoolCareStatistics = async (schoolId: string): Promise<SchoolCareStatistics | null> => {
  const { data, error } = await supabase
    .from('school_care_statistics')
    .select('school_id,statistics_year,afternoon_care_rooms,afternoon_care_students,evening_care_rooms,evening_care_students,linked_care_rooms,linked_care_students,afterschool_aptitude_programs,afterschool_curriculum_programs,afterschool_participants')
    .eq('school_id', schoolId)
    .maybeSingle()
  if (error) {
    if (CARE_NOT_DEPLOYED.has(error.code)) return null
    throw error
  }
  return data as SchoolCareStatistics | null
}

// Dev only: before SQL 26 exists, `python -m etl.load_school_day_estimates --write-fixture`
// writes the reviewed rows to src/dev-fixtures/ (git-ignored) so the card can be checked
// locally. import.meta.glob yields nothing when the file is absent, and production never calls it.
// Typed by inline casts like src/lib/supabase.ts. They must stay inline: esbuild drops the cast and
// leaves the literal `import.meta.glob(...)` / `import.meta.env.DEV` that Vite rewrites. Aliasing
// import.meta to a variable would hide them and break the production build at runtime.
type ViteMeta = ImportMeta & {
  env: { DEV?: boolean }
  glob: (pattern: string, options: { import: string }) => Record<string, () => Promise<unknown>>
}
const devFixtures = (import.meta as ViteMeta).glob('../dev-fixtures/school-day-estimates.json', { import: 'default' })
const devSchoolDayFixture = async (schoolId: string): Promise<{ day: SchoolDayEstimate | null; care: SchoolCareHours | null }> => {
  const load = Object.values(devFixtures)[0]
  if (!load) return { day: null, care: null }
  const rows = await load() as {
    school_day_estimates: Array<Omit<SchoolDayEstimate, 'weekdays'>>
    school_day_estimate_weekdays: Array<SchoolDayEstimateWeekday & { school_id: string }>
    school_care_hours: SchoolCareHours[]
  }
  const row = rows.school_day_estimates.find((item) => item.school_id === schoolId)
  return {
    day: row ? { ...row, weekdays: rows.school_day_estimate_weekdays.filter((item) => item.school_id === schoolId).sort((a, b) => a.weekday - b.weekday) } : null,
    care: rows.school_care_hours.find((item) => item.school_id === schoolId) ?? null,
  }
}

/**
 * "초1 하루 예상" (SQL 26): reviewed grade-1 day and school care hours for one school.
 * Either part may be missing; a database without SQL 26 yields both null, so the card
 * simply does not render — the same graceful path as the care tables before SQL 23.
 */
export const getSchoolDayEstimate = async (schoolId: string, options: { allowDevFixture?: boolean } = {}): Promise<{ day: SchoolDayEstimate | null; care: SchoolCareHours | null }> => {
  const [day, care] = await Promise.all([
    supabase
      .from('school_day_estimates')
      .select('school_id,source_year,applies_to_entry_year,lunch_position,lunch_start,lunch_end,clock_source,periods_source,reviewed_on,school_day_estimate_weekdays(weekday,periods,dismissal,note)')
      .eq('school_id', schoolId)
      .maybeSingle(),
    supabase
      .from('school_care_hours')
      .select('school_id,source_year,status,afternoon_end,extended_end,extended_condition,morning_hours,grades,source')
      .eq('school_id', schoolId)
      .maybeSingle(),
  ])
  for (const result of [day, care]) {
    if (result.error && !CARE_NOT_DEPLOYED.has(result.error.code)) throw result.error
  }
  if (options.allowDevFixture !== false && (import.meta as ViteMeta).env.DEV && day.error && care.error) return devSchoolDayFixture(schoolId)
  const dayRow = day.error ? null : (day.data as (Omit<SchoolDayEstimate, 'weekdays'> & { school_day_estimate_weekdays: SchoolDayEstimateWeekday[] }) | null)
  let dayEstimate: SchoolDayEstimate | null = null
  if (dayRow) {
    const { school_day_estimate_weekdays: weekdays, ...rest } = dayRow
    dayEstimate = { ...rest, weekdays: [...(weekdays || [])].sort((a, b) => a.weekday - b.weekday) }
  }
  return {
    day: dayEstimate,
    care: care.error ? null : (care.data as SchoolCareHours | null),
  }
}

const devAfterschoolFixtures = (import.meta as ViteMeta).glob('../dev-fixtures/school-afterschool.json', { import: 'default' })

const devAfterschoolFixture = async (schoolId: string): Promise<SchoolAfterschool | null> => {
  const load = Object.values(devAfterschoolFixtures)[0]
  if (!load) return null
  const rows = await load() as Record<string, SchoolAfterschool>
  return rows[schoolId] ?? null
}

// SQL 30이 없는 동안 학교마다 404를 내지 않도록, 한 번 없다고 확인되면 이후로는 묻지 않는다.
let afterschoolTablesAvailable = true

/**
 * 1학년이 들을 수 있는 방과후·맞춤형 강좌 (SQL 30, 학교알리미 15-라 운영계획 추출).
 * 요일·종료 시각을 대부분 읽은 학교(A·B 등급)만 공개 테이블에 있다. 테이블이 아직 없으면
 * null이고 카드는 이 부분 없이 그려진다. 개발 서버에서는 그때 src/dev-fixtures/를 읽는다.
 */
export const getSchoolAfterschool = async (schoolId: string, fetchOptions: { allowDevFixture?: boolean } = {}): Promise<SchoolAfterschool | null> => {
  // MY 시간표에 저장될 자료는 개발용 예시를 쓰지 않는다(getSchoolDayEstimate와 같은 규칙).
  const dev = (import.meta as ViteMeta).env.DEV && fetchOptions.allowDevFixture !== false
  if (!afterschoolTablesAvailable) return dev ? devAfterschoolFixture(schoolId) : null
  const [summary, programs] = await Promise.all([
    supabase.from('school_afterschool_summary').select('school_id,source_year,tier,term_label').eq('school_id', schoolId).maybeSingle(),
    supabase
      .from('school_afterschool_programs')
      .select('seq,kind,name,variant,section,category,grade1,grades_raw,grade_upper,weekdays,start_time,end_time,place,time_source')
      .eq('school_id', schoolId)
      .order('seq'),
  ])
  for (const result of [summary, programs]) {
    if (result.error) {
      if (!CARE_NOT_DEPLOYED.has(result.error.code)) throw result.error
      afterschoolTablesAvailable = false
      return dev ? devAfterschoolFixture(schoolId) : null
    }
  }
  if (!summary.data) return null
  const { slots, checks } = await getAfterschoolSlots(schoolId)
  const options = new Map<string, SchoolAfterschoolOption>()
  for (const row of (programs.data || []) as Array<Record<string, string | null> & { grade_upper: number | null }>) {
    const key = `${row.kind}|${row.name}|${row.variant ?? ''}`
    const option = options.get(key) ?? {
      kind: row.kind as SchoolAfterschoolOption['kind'],
      name: String(row.name),
      variant: row.variant,
      category: String(row.category),
      grade1: row.grade1 as SchoolAfterschoolOption['grade1'],
      sections: [],
    }
    // 강좌는 반 하나라도 1학년 대상이면 1학년 강좌다. 반마다의 값은 따로 둔다.
    if (row.grade1 === 'true') option.grade1 = 'true'
    option.sections.push({
      section: row.section,
      grade1: row.grade1 as SchoolAfterschoolSection['grade1'],
      grade_upper: row.grade_upper,
      // 적재가 강좌 학년 대신 운영계획의 방과후 대상(1~6학년)을 붙인 반 (load_school_afterschool.SCHOOL_WIDE)
      school_wide: row.grades_raw?.startsWith('학교 안내') ?? false,
      days: row.weekdays,
      start: row.start_time?.slice(0, 5) ?? null,
      end: row.end_time?.slice(0, 5) ?? null,
      place: row.place === '돌봄내' ? '돌봄내' : null,
      time_source: row.time_source === 'plan' || row.time_source === 'period_slot' ? row.time_source : null,
    })
    options.set(key, option)
  }
  const head = summary.data as { school_id: string; source_year: number; tier: SchoolAfterschool['tier']; term_label: string | null }
  return { school_id: head.school_id, source_year: head.source_year, tier: head.tier, term: head.term_label, note: null, options: [...options.values()], slots, checks }
}

let afterschoolSlotsAvailable = true

/** SQL 38 시간대와 미해결 확인 항목. 테이블이 없으면 slots는 null이고 카드는 강좌 행으로 그린다. */
const getAfterschoolSlots = async (schoolId: string): Promise<{ slots: SchoolAfterschoolSlot[] | null; checks: SchoolAfterschoolCheck[] }> => {
  if (!afterschoolSlotsAvailable) return { slots: null, checks: [] }
  const [slots, checks] = await Promise.all([
    supabase.from('school_afterschool_slots').select('kind,weekday,start_time,end_time,courses,place,time_source').eq('school_id', schoolId),
    supabase.from('school_afterschool_checks').select('seq,reason,weekday').eq('school_id', schoolId).is('resolved_on', null).order('seq'),
  ])
  for (const result of [slots, checks]) {
    if (result.error) {
      if (!CARE_NOT_DEPLOYED.has(result.error.code)) throw result.error
      afterschoolSlotsAvailable = false
      return { slots: null, checks: [] }
    }
  }
  return {
    slots: ((slots.data || []) as Array<Record<string, string | number | string[] | null>>).map((row) => ({
      kind: row.kind as SchoolAfterschoolSlot['kind'],
      weekday: Number(row.weekday),
      start: String(row.start_time).slice(0, 5),
      end: String(row.end_time).slice(0, 5),
      courses: (row.courses as string[] | null) ?? [],
      place: row.place === '돌봄내' ? '돌봄내' : null,
      time_source: row.time_source === 'period_slot' ? 'period_slot' : 'plan',
    })),
    checks: ((checks.data || []) as Array<{ reason: string; weekday: number | null }>).map(({ reason, weekday }) => ({ reason, weekday })),
  }
}

export const getCareCentersNear = async (latitude: number, longitude: number, maxDistanceM = 1000): Promise<CareCenter[]> => {
  const { data, error } = await supabase.rpc('nearby_care_centers', {
    p_latitude: latitude,
    p_longitude: longitude,
    p_max_distance_m: maxDistanceM,
  })
  if (error) {
    if (CARE_NOT_DEPLOYED.has(error.code)) return []
    throw error
  }
  return ((data || []) as Array<Record<string, unknown>>).map((row) => ({
    center_id: String(row.center_id),
    center_kind: row.center_kind === '우리동네키움센터' ? '우리동네키움센터' : '다함께돌봄센터',
    name: String(row.name || ''),
    address: String(row.address || ''),
    address_detail: row.address_detail ? String(row.address_detail) : null,
    phone: row.phone ? String(row.phone) : null,
    capacity: row.capacity == null ? null : numberValue(row.capacity),
    term_hours: row.term_hours ? String(row.term_hours) : null,
    vacation_hours: row.vacation_hours ? String(row.vacation_hours) : null,
    latitude: numberValue(row.latitude),
    longitude: numberValue(row.longitude),
    source_updated_on: row.source_updated_on ? String(row.source_updated_on) : null,
    straight_distance_m: numberValue(row.straight_distance_m),
  }))
}

const getRegionCenter = (region: string): Coordinates =>
  regionCenter(region) || DEFAULT_CENTERS.ALL

export interface DataFreshness {
  source_name: string
  source_as_of: string | null
  refreshed_at: string | null
}

let freshnessRequest: Promise<DataFreshness[]> | null = null

/**
 * When each source was last refreshed (SQL 22). One request per visit: the dates
 * move monthly at most. A database without the function yields no dates, and
 * the detail screens simply omit the line - the same graceful path as the
 * cross-filter RPC.
 */
export const getDataFreshness = (): Promise<DataFreshness[]> => {
  if (!freshnessRequest) {
    freshnessRequest = Promise.resolve(supabase.rpc('public_data_freshness')).then(({ data, error }) => {
      if (error) {
        if (error.code !== 'PGRST202' && error.code !== '42883') console.warn('data freshness unavailable', error.message)
        return []
      }
      return (data ?? []) as DataFreshness[]
    }, () => [])
  }
  return freshnessRequest
}

export const clearDataCache = () => {
  dataCache.clear()
  matchingSchoolCache.clear()
}
