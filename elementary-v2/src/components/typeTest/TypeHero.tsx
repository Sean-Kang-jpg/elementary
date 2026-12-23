import type { ReactNode } from 'react'
import { Building2, Bus, Car, House, School, Sprout, type LucideIcon } from 'lucide-react'
import type { TypeCode } from '../../utils/typeTest'

/** 유형마다 하나의 그림. 공유 카드(scripts/build-type-cards.py)와 같은 연한 파랑 계열로 그린다. */
export const TYPE_ICONS: Record<TypeCode, LucideIcon> = {
  multiplex: Building2,
  taekwondo_hub: Bus,
  custom_select: Car,
  school_centered: School,
  home_learning: House,
  slow_growth: Sprout,
}

export default function TypeHero({ code, kicker, children }: { code: TypeCode; kicker: string; children: ReactNode }) {
  const Icon = TYPE_ICONS[code]
  return <div className="type-hero" data-type={code}>
    <div className="type-hero__card">
      <p className="type-hero__brand">어디초 · {kicker}</p>
      <span className="type-hero__icon" aria-hidden="true"><Icon size={40} strokeWidth={1.8} /></span>
      <div className="type-hero__text">{children}</div>
    </div>
  </div>
}
