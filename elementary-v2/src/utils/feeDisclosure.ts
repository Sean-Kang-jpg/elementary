/**
 * 교육청 신고 교습비(NEIS PSNBY_THCC_CNTNT). ETL(etl/academy_fees.py)이 이름에 기간이 적힌 항목
 * ('(4주)', '8회', '3개월')만 남겨 academy_address_serving.institutions의 `fees`에 싣는다. 기간이
 * 없는 항목은 월인지 분기인지 알 수 없어 싣지 않고 개수(`hidden`)만 둔다.
 *
 * 화면은 늘 세 가지를 함께 보인다: '교육청 신고 교습비'라는 이름, 기준일(NEIS 적재일), 실제 청구액과
 * 다를 수 있다는 안내. 표본 조사: docs/research/academy-fees/FEE_DISCLOSURE_SAMPLE_20261209.md.
 */

export interface FeeItem {
  name: string
  won: number
  /** 금액이 덮는 기간. 항목 이름에 적힌 그대로('4주', '4.2주', '8회', '3개월'). */
  per: string
}

export interface FeeDisclosure {
  /** NEIS 적재일(YYYY-MM-DD). 교육청 등록 정보가 마지막으로 반영된 날. */
  as_of: string
  items: FeeItem[]
  /** 기간이 적히지 않아 뺀 항목 수. */
  hidden: number
}

export const FEE_LABEL = '교육청 신고 교습비'
export const FEE_NOTICE = '교육청에 신고한 금액이라 실제 청구액과 다를 수 있어요.'

const PERIOD = /^\d{1,3}(?:\.\d)?(?:주|회|개월)$/
const DATE = /^\d{4}-\d{2}-\d{2}$/
const MIN_WON = 10_000
const MAX_WON = 5_000_000

/** 서버 JSON을 믿지 않고 다시 거른다. 기간이 불명확한 항목은 여기서도 버린다. */
export const toFeeDisclosure = (value: unknown): FeeDisclosure | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  if (typeof raw.as_of !== 'string' || !DATE.test(raw.as_of) || !Array.isArray(raw.items)) return undefined
  let dropped = 0
  const items: FeeItem[] = []
  raw.items.forEach((entry) => {
    const item = (entry ?? {}) as Record<string, unknown>
    const name = typeof item.name === 'string' ? item.name.trim() : ''
    const won = typeof item.won === 'number' ? item.won : NaN
    const per = typeof item.per === 'string' ? item.per : ''
    if (!name || !Number.isInteger(won) || won < MIN_WON || won > MAX_WON || !PERIOD.test(per)) {
      dropped += 1
      return
    }
    items.push({ name: name.slice(0, 40), won, per })
  })
  if (!items.length) return undefined
  const hidden = (typeof raw.hidden === 'number' && Number.isInteger(raw.hidden) && raw.hidden > 0 ? raw.hidden : 0) + dropped
  return { as_of: raw.as_of, items, hidden }
}

export const formatWon = (won: number): string => `${won.toLocaleString('ko-KR')}원`

/** '2026-11-22' → '2026.11.22' */
export const formatFeeDate = (isoDate: string): string => isoDate.replace(/-/g, '.')
