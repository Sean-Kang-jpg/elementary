import { X } from 'lucide-react'
import {
  PARTNER_WEEKDAYS, WEEKDAY_LABELS, cellFilled, formatMinutes, gridRows, mergeBlocks, removeBlock, retimeBlock,
  summarizeBlocks, toMinutes, toggleCell, type ClassBlock,
} from '../../utils/partner/grid'

/**
 * 요일 × 30분 칸. 우리집 일정 한 주 판(12:00~19:00, 월~금 열)과 같은 시간 축이고, 학원 입력이라 토요일을 더했다.
 * 칸을 누르면 넣고 다시 누르면 뺀다. 아래 목록에서 10분 단위로 고친다.
 */
export default function ClassGrid({ blocks, onChange, label }: { blocks: ClassBlock[]; onChange: (blocks: ClassBlock[]) => void; label: string }) {
  const rows = gridRows()
  const merged = mergeBlocks(blocks)
  return (
    <div className="partner-grid-wrap">
      <div className="partner-grid" role="grid" aria-label={`${label} 수업 시간 칸`}>
        <div className="partner-grid__corner" aria-hidden="true" />
        {PARTNER_WEEKDAYS.map((day) => <div key={day} className="partner-grid__day" role="columnheader">{WEEKDAY_LABELS[day - 1]}</div>)}
        {rows.map((start) => (
          <div key={start} className="partner-grid__row" role="row">
            <div className="partner-grid__time" role="rowheader">{start % 60 === 0 ? formatMinutes(start) : ''}</div>
            {PARTNER_WEEKDAYS.map((day) => {
              const on = cellFilled(blocks, day, start)
              return (
                <button key={day} type="button" role="gridcell" className="partner-grid__cell" aria-pressed={on}
                  aria-label={`${WEEKDAY_LABELS[day - 1]} ${formatMinutes(start)}~${formatMinutes(start + 30)}`}
                  data-hour={start % 60 === 0 || undefined}
                  onClick={() => onChange(toggleCell(blocks, day, start))} />
              )
            })}
          </div>
        ))}
      </div>
      <p className="partner-summary" aria-live="polite">{merged.length ? summarizeBlocks(merged) : '칸을 눌러 수업 시간을 채워 주세요.'}</p>
      {merged.length > 0 && (
        <details className="partner-retime">
          <summary>시각을 10분 단위로 고치기</summary>
          <ul>
            {merged.map((block, index) => (
              <li key={`${block.weekday}-${block.start}`}>
                <strong>{WEEKDAY_LABELS[block.weekday - 1]}</strong>
                <input type="time" step={300} aria-label={`${WEEKDAY_LABELS[block.weekday - 1]} 시작`} value={formatMinutes(block.start)}
                  onChange={(event) => { const at = toMinutes(event.target.value); if (at !== null) onChange(retimeBlock(merged, index, at, block.end)) }} />
                <span aria-hidden="true">~</span>
                <input type="time" step={300} aria-label={`${WEEKDAY_LABELS[block.weekday - 1]} 끝`} value={formatMinutes(block.end)}
                  onChange={(event) => { const at = toMinutes(event.target.value); if (at !== null) onChange(retimeBlock(merged, index, block.start, at)) }} />
                <button type="button" className="partner-icon" aria-label={`${WEEKDAY_LABELS[block.weekday - 1]} ${formatMinutes(block.start)} 수업 빼기`}
                  onClick={() => onChange(removeBlock(merged, index))}><X size={16} aria-hidden="true" /></button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}
