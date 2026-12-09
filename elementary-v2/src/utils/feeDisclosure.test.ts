import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { formatFeeDate, formatWon, toFeeDisclosure } from './feeDisclosure.ts'

describe('toFeeDisclosure', () => {
  it('keeps items whose period is stated', () => {
    const value = { as_of: '2026-11-22', items: [{ name: '초등영어A(4주)', won: 80000, per: '4주' }, { name: '코딩', won: 90000, per: '8회' }], hidden: 2 }
    assert.deepEqual(toFeeDisclosure(value), value)
  })

  it('drops items with an unclear period or amount and counts them as hidden', () => {
    const value = {
      as_of: '2026-11-22',
      items: [
        { name: '초등영어A', won: 80000, per: '' },
        { name: '특강', won: 7000, per: '4주' },
        { name: '수학', won: 200000, per: '월' },
        { name: '코딩 4주', won: 112000, per: '4주' },
      ],
      hidden: 1,
    }
    assert.deepEqual(toFeeDisclosure(value), { as_of: '2026-11-22', items: [{ name: '코딩 4주', won: 112000, per: '4주' }], hidden: 4 })
  })

  it('returns nothing without a date or without a shown item', () => {
    assert.equal(toFeeDisclosure({ items: [{ name: '코딩 4주', won: 112000, per: '4주' }] }), undefined)
    assert.equal(toFeeDisclosure({ as_of: '2026-11-22', items: [{ name: '초등A', won: 190000, per: '' }] }), undefined)
    assert.equal(toFeeDisclosure(null), undefined)
    assert.equal(toFeeDisclosure('x'), undefined)
  })
})

describe('format', () => {
  it('writes won and dates the way the screen shows them', () => {
    assert.equal(formatWon(1120000), '1,120,000원')
    assert.equal(formatFeeDate('2025-04-13'), '2025.04.13')
  })
})
