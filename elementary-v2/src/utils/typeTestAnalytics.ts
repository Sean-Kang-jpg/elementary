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

export function trackTypeResultApply(primary: TypeCode, items: number, schoolId: string) {
  emit('type_result_apply', { primary_type: primary, items, ...publicSchool(schoolId) })
}

export function trackTypeResultShare(primary: TypeCode, method: 'link' | 'image' | 'native') {
  emit('type_result_share', { primary_type: primary, method })
}
