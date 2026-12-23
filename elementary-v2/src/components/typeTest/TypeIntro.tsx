import { ChevronDown } from 'lucide-react'
import { typeTest, type TypeCode } from '../../utils/typeTest'
import { TYPE_ICONS } from './TypeHero'

/**
 * 테스트 시작 전, 여섯 유형이 있다는 것을 먼저 보여 주는 작은 카드(2026-12-23).
 * 누르면 결과 화면과 같은 예시 하루(TypeExample)를 아래에 펼친다. 다시 누르면 접는다.
 */
export default function TypeIntro({ open, onToggle }: { open: TypeCode | null; onToggle: (code: TypeCode) => void }) {
  return <section className="type-intro" aria-labelledby="type-intro-title">
    <h2 id="type-intro-title">우리 집 오후 방식은 여섯 가지예요</h2>
    <p>눌러서 그 유형의 예시 하루를 미리 볼 수 있어요.</p>
    <div className="type-intro__grid">{typeTest.types.map(type => {
      const Icon = TYPE_ICONS[type.code]
      return <button key={type.code} type="button" data-type={type.code} aria-expanded={open === type.code}
        aria-controls={open === type.code ? 'type-intro-preview' : undefined} onClick={() => onToggle(type.code)}>
        <span className="type-intro__icon" aria-hidden="true"><Icon size={18} strokeWidth={2} /></span>
        <strong>{type.name}</strong>
        <small>{type.summary}</small>
        <ChevronDown className="type-intro__chevron" size={15} aria-hidden="true" />
      </button>
    })}</div>
  </section>
}
