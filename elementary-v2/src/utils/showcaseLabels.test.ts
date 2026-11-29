import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanCourseName, laneCourseCount, segmentLabel } from './showcaseLabels.ts'

describe('home showcase course labels', () => {
  it('drops only a trailing weekday tag', () => {
    assert.equal(cleanCourseName('종이접기&비즈&클레이 (수)'), '종이접기&비즈&클레이')
    assert.equal(cleanCourseName('창의로봇(화)'), '창의로봇')
    assert.equal(cleanCourseName('컴박사창의코딩A'), '컴박사창의코딩A')
    assert.equal(cleanCourseName('해리포터 (마술)교실'), '해리포터 (마술)교실', 'non-weekday parentheses stay')
  })

  it('shows up to two names in the wide form and one in the short form, with the rest counted', () => {
    assert.deepEqual(segmentLabel(['신나는축구']), { full: '신나는축구', short: '신나는축구', all: '신나는축구' })
    assert.deepEqual(segmentLabel(['생명과학', '스마트레고블록']), { full: '생명과학·스마트레고블록', short: '생명과학 외 1', all: '생명과학, 스마트레고블록' })
    assert.deepEqual(segmentLabel(['배드민턴', '창의로봇(화)', '독서논술', '방송스피치 성우교실']), {
      full: '배드민턴·창의로봇 외 2', short: '배드민턴 외 3', all: '배드민턴, 창의로봇, 독서논술, 방송스피치 성우교실',
    })
  })

  it('dedupes names that differ only by the weekday tag and returns null without names', () => {
    assert.equal(segmentLabel(['창의로봇(화)', '창의로봇(토)'])?.full, '창의로봇')
    assert.equal(segmentLabel([]), null)
    assert.equal(segmentLabel(undefined), null)
  })

  it('counts distinct courses across a lane, or null for old snapshots without names', () => {
    assert.equal(laneCourseCount([['13:40', '15:00', ['드럼', '청담&SDA 원어민영어']], ['14:30', '15:10', ['청담&SDA 원어민영어']]]), 2)
    assert.equal(laneCourseCount([['13:40', '15:00', []]]), 0)
    assert.equal(laneCourseCount([['13:40', '15:00']]), null)
    assert.equal(laneCourseCount(undefined), null)
  })
})
