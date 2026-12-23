import { ArrowRight, Sparkles } from 'lucide-react'
import { findType, typeTestPath } from '../../utils/typeTest'
import { readProfileTypeResult } from '../../utils/typeTestProfile'

/**
 * 배움·돌봄 첫머리의 유형 테스트 입구(2026-12-22 대표님 요청 — 우리집 일정 안쪽 링크만으로는 찾기 어려웠다).
 * 결과가 저장돼 있으면 그 유형을 바로 보여 주고, 결과 화면에서 여섯 유형을 골라 볼 수 있다고 알린다.
 */
export default function TypeTestEntry({ schoolId }: { schoolId: string | null }) {
  const saved = findType(readProfileTypeResult()?.primary)
  return <a className="frontyard-type-entry" href={typeTestPath('frontyard', schoolId, !saved)} data-type={saved?.code}>
    <span className="frontyard-type-entry__icon" aria-hidden="true"><Sparkles size={22} /></span>
    <span className="frontyard-type-entry__text">
      <small>우리 집 오후 유형 테스트 · 8문항 1분</small>
      <strong>{saved ? `우리 집은 ${saved.name}` : '우리 집 오후는 어떤 유형일까요?'}</strong>
      <span>{saved ? '여섯 유형의 하루를 우리 학교 주변 기관으로 비교해 보세요' : '결과를 우리 학교 하교 시각과 주변 기관으로 그린 예시 하루로 보여 드려요'}</span>
    </span>
    <ArrowRight size={20} aria-hidden="true" />
  </a>
}
