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
