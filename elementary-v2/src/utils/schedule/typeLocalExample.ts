import type { AcademyAddress } from '../../types'
import { getInstitutionCategories, type AcademyCategoryKey } from '../academyCategories.ts'
import type { TypeCode } from '../typeTest'

/**
 * 유형 예시 하루를 고른 학교 주변 공개자료 기관으로 바꿔 보이는 규칙(2026-12-22 대표님 요청).
 *
 * 고르는 기준은 하나다 — 학교에서 직선거리로 가까운 순(이름순으로 동점 정리). 학원 제공 정보(partner)·배지·
 * 순위 단계는 쓰지 않는다. 특정 학원을 우대하지 않으려는 것이고, 화면이 이 기준을 그대로 적는다.
 * 중·고 과정만 등록한 곳은 1학년 예시에 맞지 않아 뺀다. 수업 시각은 공개자료에 없으므로 칸의 시각은
 * 예시 그대로 두고 이름만 바꾼다.
 */

type Institution = AcademyAddress['institutions'][number]

export interface LocalPick {
  /** 예시 칸 ID(type-presets.json의 entries[].id). */
  slot: string
  role: string
  name: string
  distance: number
}

export type LocalExample =
  | { status: 'local'; labels: Record<string, string>; picks: LocalPick[]; building?: { count: number; distance: number } }
  /** 이 유형에 맞는 기관이 주변에 없다 — 기본 예시로 돌아간다. */
  | { status: 'none' }
  /** 바깥 학원 없이 짜는 유형(집 학습·여유). 주변 기관을 넣지 않는다. */
  | { status: 'not_applicable' }

interface Candidate { institution: Institution; addressId: string; distance: number; categories: AcademyCategoryKey[] }

const SPORTS_TYPES = new Set(['체육도장업', '체육교습업'])
const secondaryOnly = (institution: Institution) =>
  Boolean(institution.levels?.includes('secondary') && !institution.levels.includes('elem'))

export function nearbyCandidates(addresses: readonly AcademyAddress[]): Candidate[] {
  const seen = new Map<string, Candidate>()
  for (const address of addresses) {
    if (address.address_id.startsWith('partner:')) continue
    const distance = Number.isFinite(address.straight_distance_m) ? address.straight_distance_m : Infinity
    for (const institution of address.institutions ?? []) {
      if (!institution.name?.trim() || secondaryOnly(institution)) continue
      const identity = institution.key || `${address.address_id}|${institution.name}|${institution.type}`
      const previous = seen.get(identity)
      if (previous && previous.distance <= distance) continue
      seen.set(identity, {
        institution, addressId: address.address_id, distance,
        categories: getInstitutionCategories(institution).map(category => category.key),
      })
    }
  }
  return [...seen.values()].sort((a, b) => a.distance - b.distance || a.institution.name.localeCompare(b.institution.name, 'ko'))
}

const isTaekwondo = (c: Candidate) => c.institution.name.includes('태권도')
const isSports = (c: Candidate) => SPORTS_TYPES.has(c.institution.type) || c.categories.includes('sports')
const has = (key: AcademyCategoryKey) => (c: Candidate) => c.categories.includes(key)
const isSwimming = (c: Candidate) => c.institution.name.includes('수영')

/** 태권도라는 이름이 있는 곳이 먼저, 없으면 가장 가까운 체육 기관. */
const nearestDojo = (candidates: Candidate[]) => candidates.find(isTaekwondo) ?? candidates.find(isSports)

const pick = (slot: string, role: string, c: Candidate): LocalPick =>
  ({ slot, role, name: c.institution.name.trim(), distance: c.distance })

function result(picks: LocalPick[], labels: Record<string, string>, building?: { count: number; distance: number }): LocalExample {
  return picks.length ? { status: 'local', labels, picks, ...(building && { building }) } : { status: 'none' }
}

export function localTypeExample(code: TypeCode, addresses: readonly AcademyAddress[]): LocalExample {
  if (code === 'home_learning' || code === 'slow_growth') return { status: 'not_applicable' }
  const candidates = nearbyCandidates(addresses)

  if (code === 'taekwondo_hub') {
    const dojo = nearestDojo(candidates)
    if (!dojo) return { status: 'none' }
    const english = candidates.find(c => c !== dojo && has('english')(c))
    const picks = [pick('activity-2', '태권도·체육', dojo)]
    if (english) picks.push(pick('activity-3', '영어', english))
    const name = dojo.institution.name.trim()
    return result(picks, {
      'activity-1': `${name} 픽업`,
      'activity-2': name,
      'activity-3': `${name} 차량으로 ${english ? english.institution.name.trim() : '영어 학원'}`,
    })
  }

  if (code === 'school_centered') {
    const dojo = nearestDojo(candidates)
    return dojo ? result([pick('activity-3', '태권도·체육', dojo)], { 'activity-3': dojo.institution.name.trim() }) : { status: 'none' }
  }

  if (code === 'custom_select') {
    const math = candidates.find(has('math'))
    const swim = candidates.find(isSwimming) ?? candidates.find(c => c !== math && isSports(c))
    const picks: LocalPick[] = []
    const labels: Record<string, string> = {}
    if (math) { picks.push(pick('activity-1', '수학', math)); labels['activity-1'] = math.institution.name.trim() }
    if (swim) { picks.push(pick('activity-3', '수영·체육', swim)); labels['activity-3'] = swim.institution.name.trim() }
    return result(picks, labels)
  }

  // 원스톱 멀티플렉스형: 같은 주소(같은 건물)에 기관이 둘 이상 모인 곳 중 가장 가까운 곳. 셋 이상인 곳이 있으면 그쪽.
  const byAddress = new Map<string, Candidate[]>()
  for (const c of candidates) byAddress.set(c.addressId, [...(byAddress.get(c.addressId) ?? []), c])
  const buildings = [...byAddress.values()].filter(group => group.length >= 2)
  const building = buildings.find(group => group.length >= 3) ?? buildings[0]
  if (!building) return { status: 'none' }
  const slots: Array<[string, string, (c: Candidate) => boolean]> = [
    ['activity-2', '영어', has('english')], ['activity-3', '수학', has('math')], ['activity-4', '미술·예능', has('arts')],
  ]
  const used = new Set<Candidate>()
  const assigned = slots.map(([slot, role, match]) => {
    const found = building.find(c => !used.has(c) && match(c))
    if (found) used.add(found)
    return [slot, role, found] as const
  }).map(([slot, role, found]) => {
    const fill = found ?? building.find(c => !used.has(c))
    if (fill) used.add(fill)
    return fill ? pick(slot, fill === found ? role : '같은 건물', fill) : null
  }).filter((item): item is LocalPick => item !== null)
  return result(assigned, Object.fromEntries(assigned.map(item => [item.slot, item.name])),
    { count: building.length, distance: building[0].distance })
}
