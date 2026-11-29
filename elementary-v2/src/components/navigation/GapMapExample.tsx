import { Bus, Plus } from 'lucide-react'
import homeCopy from '../../content/home.json'

/**
 * 학교를 고르기 전 첫 화면의 예시(C안, 2026-11-27 대표님 의견). 실제 시간표가 어떻게 생기는지 그림으로만 보인다 —
 * 편집·저장과 연결하지 않고(누를 수 있는 요소 없음), 설명 문장 없이 '예시' 표시만 둔다. 시각과 활동은 시연값이다.
 * 홈은 같은 그림에 학원·셔틀·픽업을 더한 하루(HOME_DAY)를 쓴다(2026-11-29 대표님 의견). 학원 이름은 분야명만.
 */
type Kind = 'care' | 'afterschool' | 'academy' | 'personal'
export interface GapDaySample {
  title: string
  label: string
  from: number
  to: number
  hours: number[]
  dismissal: number
  days: Array<{ name: string; dismissal: string; gaps: Array<[number, number]>; label: string }>
  blocks: Array<{ kind: Kind; name: string; start: number; end: number; tag: string; candidate?: boolean }>
  gaps: Array<[number, number]>
  moves?: Array<{ at: number; label: string }>
  home: { at: number; label: string }
}

const h = (hour: number, minute = 0) => hour * 60 + minute

const TIMETABLE_DAY: GapDaySample = {
  title: '윤중초 · 월요일',
  label: '예시 시간표: 월요일 하교 12:50 뒤 돌봄, 건축교실, 30분 빈 시간, 수영, 도서관 읽기, 보호자 귀가 17:00',
  from: 735, to: 1080, hours: [780, 840, 900, 960, 1020], dismissal: 770,
  days: [
    { name: '월', dismissal: '12:50', gaps: [[52, 64]], label: '빈 30분' },
    { name: '화', dismissal: '13:40', gaps: [], label: '채움 ✓' },
    { name: '수', dismissal: '13:40', gaps: [[0, 30]], label: '빈 1시간' },
    { name: '목', dismissal: '13:40', gaps: [], label: '채움 ✓' },
    { name: '금', dismissal: '12:50', gaps: [[20, 40], [70, 100]], label: '빈 2시간' },
  ],
  blocks: [
    { kind: 'care', name: '학교 돌봄', start: 770, end: 840, tag: '돌봄', candidate: true },
    { kind: 'afterschool', name: '건축교실', start: 840, end: 900, tag: '방과후' },
    { kind: 'academy', name: '수영', start: 930, end: 980, tag: '학원' },
    { kind: 'personal', name: '도서관 읽기', start: 980, end: 1020, tag: '개인' },
  ],
  gaps: [[900, 930]],
  home: { at: 1020, label: '보호자 귀가 17:00' },
}

/** 홈 예시: 하교 → 돌봄 → 방과후 → 셔틀 → 영어 → 빈 시간 → 태권도 → 도장 차량 → 보호자 픽업. */
export const HOME_DAY: GapDaySample = {
  title: '초1 월요일',
  label: homeCopy.dayAlt,
  from: h(12, 15), to: h(18, 15), hours: [h(13), h(14), h(15), h(16), h(17), h(18)], dismissal: h(12, 50),
  days: [
    { name: '월', dismissal: '12:50', gaps: [[60, 73]], label: '빈 40분' },
    { name: '화', dismissal: '13:40', gaps: [], label: '채움 ✓' },
    { name: '수', dismissal: '12:50', gaps: [[0, 20]], label: '빈 1시간' },
    { name: '목', dismissal: '13:40', gaps: [], label: '채움 ✓' },
    { name: '금', dismissal: '12:50', gaps: [[55, 95]], label: '빈 2시간' },
  ],
  blocks: [
    { kind: 'care', name: '학교 돌봄', start: h(12, 50), end: h(14), tag: '돌봄', candidate: true },
    { kind: 'afterschool', name: '로봇과학', start: h(14), end: h(14, 40), tag: '방과후' },
    { kind: 'academy', name: '영어', start: h(14, 50), end: h(15, 50), tag: '학원' },
    { kind: 'academy', name: '태권도', start: h(16, 30), end: h(17, 30), tag: '학원' },
  ],
  gaps: [[h(15, 50), h(16, 30)]],
  moves: [{ at: h(14, 45), label: '학원 셔틀 14:40' }, { at: h(17, 40), label: '도장 차량 17:30' }],
  home: { at: h(17, 50), label: '보호자 픽업 17:50' },
}

const fmt = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`

/** `compact`는 홈용 — 칸 높이를 조금 키워 학원·이동까지 읽히게 한다. */
export default function GapMapExample({ sample = TIMETABLE_DAY, compact = false, testId = 'gap-start-preview' }: { sample?: GapDaySample; compact?: boolean; testId?: string }) {
  const { from, to } = sample
  const top = (minute: number) => (minute - from) / (to - from) * 100 + '%'
  const span = (start: number, end: number) => ({ top: top(start), height: (end - start) / (to - from) * 100 + '%' })
  return <figure className={compact ? 'gap-example gap-example--home' : 'gap-example'} data-testid={testId} aria-label={sample.label}>
    <div className="gap-example__head" aria-hidden="true"><span className="gap-example__tag">예시</span><b>{sample.title}</b></div>
    <div className="gap-example__strip" aria-hidden="true">{sample.days.map((day, index) => <span key={day.name} data-active={index === 0 || undefined}>
      <b>{day.name}</b><small>{day.dismissal}</small>
      <i>{day.gaps.map(([gapFrom, gapTo]) => <em key={gapFrom} style={{ left: gapFrom + '%', width: gapTo - gapFrom + '%' }} />)}</i>
      <strong data-filled={!day.gaps.length || undefined}>{day.label}</strong>
    </span>)}</div>
    <div className="gap-example__board" aria-hidden="true">
      <div className="gap-example__axis">{sample.hours.map((minute) => <span key={minute} style={{ top: top(minute) }}>{minute / 60}:00</span>)}</div>
      <div className="gap-example__day">
        <div className="gap-example__school" style={{ height: top(sample.dismissal) }}>수업</div>
        <div className="gap-example__line gap-example__line--school" style={{ top: top(sample.dismissal) }}><span>하교 {fmt(sample.dismissal)} · 예상</span></div>
        {sample.blocks.map((block) => <div key={block.name} className="gap-example__block" data-kind={block.kind} data-candidate={block.candidate || undefined} style={span(block.start, block.end)}>
          <b>{block.name}</b><small>{fmt(block.start)}–{fmt(block.end)} <em>{block.tag}</em></small>
        </div>)}
        {sample.gaps.map(([gapFrom, gapTo]) => <div key={gapFrom} className="gap-example__gap" style={span(gapFrom, gapTo)}><span><Plus size={13} strokeWidth={3} /></span>빈 시간 {gapTo - gapFrom}분</div>)}
        {sample.moves?.map((move) => <div key={move.at} className="gap-example__move" style={{ top: top(move.at) }}><span><Bus size={12} strokeWidth={2.6} />{move.label}</span></div>)}
        <div className="gap-example__home" style={{ top: top(sample.home.at) }} />
        <div className="gap-example__line gap-example__line--home" style={{ top: top(sample.home.at) }}><span>{sample.home.label}</span></div>
      </div>
    </div>
  </figure>
}
