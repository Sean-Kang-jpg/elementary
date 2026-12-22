import { ChevronDown } from 'lucide-react'
import { FEE_LABEL, FEE_NOTICE, formatFeeDate, formatWon, type FeeDisclosure } from '../../utils/feeDisclosure'

/**
 * 기관 한 곳의 교육청 신고 교습비. 목록을 길게 만들지 않게 접어 두고, 열면 항목·기준일·안내를 함께 보인다.
 * 이름·기준일·안내 셋 중 하나라도 빠진 채로 금액만 보이지 않게 이 컴포넌트 하나로만 그린다.
 */
export default function FeeDisclosureDetails({ fees, onOpen }: { fees: FeeDisclosure; onOpen?: () => void }) {
  return (
    <details className="fee-disclosure" data-testid="fee-disclosure"
      onToggle={(event) => { if ((event.currentTarget as HTMLDetailsElement).open) onOpen?.() }}>
      <summary>{FEE_LABEL} <span className="fee-disclosure__date">· {formatFeeDate(fees.as_of)} 기준</span>
        <span className="fee-disclosure__toggle">{fees.items.length}개 항목 <ChevronDown size={14} aria-hidden="true" /></span></summary>
      <ul>
        {fees.items.map((item) => (
          <li key={`${item.name}-${item.won}-${item.per}`}>
            <span className="fee-disclosure__name">{item.name}</span>
            <span className="fee-disclosure__amount">{item.per} {formatWon(item.won)}</span>
          </li>
        ))}
      </ul>
      <p className="fee-disclosure__note">{FEE_NOTICE}</p>
      {fees.hidden > 0 && <p className="fee-disclosure__note">기간이 적히지 않은 항목 {fees.hidden}개는 뺐어요.</p>}
    </details>
  )
}
