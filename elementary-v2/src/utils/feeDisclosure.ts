/**
 * 교육청 신고 교습비(NEIS PSNBY_THCC_CNTNT). ETL(etl/academy_fees.py)이 이름에 기간이 적힌 항목
 * ('(4주)', '8회', '3개월')만 남겨 academy_address_serving.institutions의 `fees`에 싣는다. 기간이
 * 없는 항목은 월인지 분기인지 알 수 없어 싣지 않고 개수(`hidden`)만 둔다.
 *
 * 화면은 늘 세 가지를 함께 보인다: '교육청 신고 교습비'라는 이름, 기준일(NEIS 적재일), 실제 청구액과
 * 다를 수 있다는 안내. 표본 조사: docs/research/academy-fees/FEE_DISCLOSURE_SAMPLE_20261209.md.
 *
 * 기준일이 오늘로부터 2년 넘게 지난 교습비는 숨긴다(대표 결정 2026-12-09). ETL(academy_fees.stale_before)도
 * 실행일 기준으로 같은 선을 긋고, 화면은 보는 날 기준으로 한 번 더 긋는다 — 갱신 사이에 2년을 넘긴 기관도 숨는다.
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
export const MAX_AGE_YEARS = 2

const pad = (value: number) => String(value).padStart(2, '0')

/** `today`(기기 날짜)에 아직 보이는 가장 오래된 기준일. 2년 전 같은 날, 2월 29일은 28일. */
export const staleBefore = (today: Date): string => {
  const year = today.getFullYear() - MAX_AGE_YEARS
  const month = today.getMonth() + 1
  const day = month === 2 && today.getDate() === 29 ? 28 : today.getDate()
  return `${year}-${pad(month)}-${pad(day)}`
}

/** 서버 JSON을 믿지 않고 다시 거른다. 기간이 불명확한 항목과 2년 넘은 기준일은 여기서도 버린다. */
export const toFeeDisclosure = (value: unknown, today: Date = new Date()): FeeDisclosure | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  if (typeof raw.as_of !== 'string' || !DATE.test(raw.as_of) || !Array.isArray(raw.items)) return undefined
  if (raw.as_of < staleBefore(today)) return undefined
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
