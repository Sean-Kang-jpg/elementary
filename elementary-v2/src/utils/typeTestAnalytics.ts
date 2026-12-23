import { initAnalytics, track } from './analytics'
import { publicSchool } from './funnelMeasurement'
import type { TypeCode, TypeQuestion, TypeResult, TypeTestSource } from './typeTest'

const emit = (event: string, fields: Record<string, string | number>) => {
  initAnalytics()
  track(event, { ...fields, measurement_version: 'xp-1' })
}

let started = false
export function trackTypeTestStart(from: TypeTestSource) {
  if (started) return
  started = true
  emit('type_test_start', { from })
}

export function trackTypeTestStep(question: TypeQuestion, answer: string) {
  if (!question.options.some(option => option.id === answer)) return
  emit('type_test_step', { step: question.id, answer })
}

export function trackTypeTestComplete({ primary, secondary }: TypeResult) {
  emit('type_test_complete', { primary_type: primary, secondary_type: secondary ?? 'none', combo: secondary ? 1 : 0 })
}

/** 담은 칸이 어느 유형의 예시인지(viewed_type) 함께 보낸다. 공유 화면처럼 내 결과가 없으면 primary_type=none. */
export function trackTypeResultApply(primary: TypeCode | null, viewed: TypeCode, items: number, schoolId: string) {
  emit('type_result_apply', { primary_type: primary ?? 'none', viewed_type: viewed, items, ...publicSchool(schoolId) })
}

/**
 * 여섯 유형 중 하나를 눌러 그 유형 예시를 볼 때. 같은 유형을 다시 누르면 보내지 않는다.
 * stage=result는 결과 화면 칩, stage=intro는 테스트 시작 전 미리보기(내 결과가 없어 primary_type=none).
 */
export function trackTypeExampleSelect(primary: TypeCode | null, viewed: TypeCode, hasSchool: boolean, stage: 'intro' | 'result' = 'result') {
  emit('type_example_select', {
    primary_type: primary ?? 'none', viewed_type: viewed, own: viewed === primary ? 1 : 0, has_school: hasSchool ? 1 : 0, stage,
  })
}

export function trackTypeResultShare(primary: TypeCode, method: 'link' | 'image' | 'native') {
  emit('type_result_share', { primary_type: primary, method })
}
