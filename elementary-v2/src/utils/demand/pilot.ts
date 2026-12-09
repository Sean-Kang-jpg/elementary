/**
 * 희망 시간 알리기(SQL 49)를 켜는 학교. 1차는 광교·상현역과 성복역 두 권역(2026-12-09 대표님 결정).
 * 서버의 demand_pilot_schools와 같아야 한다 — pilot.test.ts가 SQL 49 파일과 비교한다.
 * 고르는 근거는 docs/product/DEMAND_REQUEST_PLAN.md 2절. 학교를 더하거나 빼면 둘 다 고친다.
 * 목록을 비우면 화면에서 기능이 모두 사라진다(되돌리기 1단계).
 */
export type DemandRegion = 'gwanggyo_sanghyeon' | 'seongbok'

export const DEMAND_REGION_LABELS: Record<DemandRegion, string> = {
  gwanggyo_sanghyeon: '광교·상현역',
  seongbok: '성복역',
}

export const DEMAND_PILOT_SCHOOLS: Readonly<Record<string, DemandRegion>> = {
  B000003937: 'gwanggyo_sanghyeon', // 새빛초
  B000003618: 'gwanggyo_sanghyeon', // 이의초
  B000003980: 'gwanggyo_sanghyeon', // 서원초
  B000003683: 'gwanggyo_sanghyeon', // 산의초
  B000024045: 'gwanggyo_sanghyeon', // 신풍초
  B000025978: 'gwanggyo_sanghyeon', // 광교호수초
  B000003979: 'seongbok', // 용인심곡초
  B000025542: 'seongbok', // 매봉초
}

export const demandOpenFor = (schoolId: string | null | undefined): boolean =>
  Boolean(schoolId && Object.prototype.hasOwnProperty.call(DEMAND_PILOT_SCHOOLS, schoolId))

/**
 * 희망 시간을 받는 학원 자료의 범위(SQL 49 demand_provider_in_scope). 거리 제한은 없고(셔틀, 2026-12-09 대표님),
 * 이름 찾기와 서버 검사 모두 이 시·군의 공개 학원 자료만 본다. 시범 학교가 있는 두 시다.
 */
export const DEMAND_PROVIDER_DISTRICTS: ReadonlyArray<string> = ['수원시', '용인시']
