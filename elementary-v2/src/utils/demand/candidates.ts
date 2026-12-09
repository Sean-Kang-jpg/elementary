import type { AcademyAddress } from '../../types'
import { getInstitutionCategories, type AcademyCategoryKey } from '../academyCategories.ts'
import { rankProviders } from '../providerRanking.ts'

export interface DemandCandidate {
  key: string
  name: string
  type: string
  distance: number
  subjects: AcademyCategoryKey[]
  saved: boolean
  /** 이름 찾기로 고른 학원의 시·군(주변 목록 밖) */
  district?: string
}

/**
 * 희망 시간을 보낼 수 있는 학원: 학교 주변 공개 학원 자료 중 기관 키(neis:·dojo:)가 있는 곳. 순서는 주변 기관 목록과 같고
 * (providerRanking.ts), 관심 학원은 앞으로 당긴다. 중·고 과정만 있는 곳은 뺀다.
 */
export const demandCandidates = (academies: AcademyAddress[], savedKeys: ReadonlySet<string> = new Set()): DemandCandidate[] => {
  const ranked = rankProviders(academies, (institution) => getInstitutionCategories(institution).map(({ key }) => key))
  const rows = ranked
    .filter((row) => row.institution.key && /^(neis|dojo):.+$/.test(row.institution.key) && !(row.badges.includes('secondary') && row.badges.length === 1))
    .map((row) => ({
      key: row.institution.key!,
      name: row.institution.name,
      type: row.institution.type,
      distance: row.distance,
      subjects: row.categories as AcademyCategoryKey[],
      saved: savedKeys.has(row.institution.key!),
    }))
  return [...rows.filter((row) => row.saved), ...rows.filter((row) => !row.saved)]
}

/** 고른 과목의 학원만(이미 고른 학원은 남긴다). 과목을 안 골랐으면 모두. */
export const candidatesFor = (candidates: DemandCandidate[], subject: AcademyCategoryKey | null, picked: readonly string[]) =>
  subject ? candidates.filter((row) => picked.includes(row.key) || row.subjects.includes(subject)) : candidates

/** 학교에서 학원까지 거리 표시: 1km 안은 m, 밖은 소수 한 자리 km. */
export const distanceLabel = (meters: number): string =>
  !Number.isFinite(meters) ? '' : meters < 1000 ? `${Math.round(meters).toLocaleString()}m` : `${(meters / 1000).toFixed(1)}km`

/** 이름 찾기 결과(SQL 49 search_demand_providers)를 후보 모양으로. 주변 목록에 이미 있는 학원은 그 줄을 쓴다. */
export const searchedCandidates = (
  rows: Array<{ provider_key: string; name: string; provider_type: string | null; district: string | null; distance_m: number | null; subjects: unknown }>,
  nearby: readonly DemandCandidate[],
): DemandCandidate[] => rows.map((row) => nearby.find((item) => item.key === row.provider_key) ?? {
  key: row.provider_key,
  name: row.name,
  type: row.provider_type ?? '학원',
  distance: row.distance_m ?? Number.POSITIVE_INFINITY,
  subjects: (Array.isArray(row.subjects) ? row.subjects : []) as AcademyCategoryKey[],
  saved: false,
  district: row.district ?? undefined,
})
