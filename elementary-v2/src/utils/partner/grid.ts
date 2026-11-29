import { GRID_END, GRID_START } from '../schedule/editing.ts'
import { formatMinutes } from '../schedule/fromSchoolData.ts'

/**
 * 학원 입력(/partner)의 '요일 × 시간 칸'. 우리집 일정 한 주 판과 같은 시간 범위(12:00~19:00)를 쓰고,
 * 칸은 30분이다. 칸을 누르면 그 30분이 반 시간에 들어가거나 빠진다. 저장은 칸이 아니라 이어 붙인 구간
 * (요일·시작·끝, 분)으로 하고, 10분 단위로 고친 구간도 칸 그림에 그대로 보인다.
 */

export const PARTNER_SLOT = 30
export const PARTNER_GRID_START = GRID_START
export const PARTNER_GRID_END = GRID_END
/** 월~토. 일요일 수업은 받지 않는다(초1 평일 하교 뒤가 목적). */
export const PARTNER_WEEKDAYS = [1, 2, 3, 4, 5, 6] as const
export const WEEKDAY_LABELS = ['월', '화', '수', '목', '금', '토', '일']

export interface ClassBlock { weekday: number; start: number; end: number }

export const gridRows = (): number[] => {
  const rows: number[] = []
  for (let at = PARTNER_GRID_START; at < PARTNER_GRID_END; at += PARTNER_SLOT) rows.push(at)
  return rows
}

/** 같은 요일에서 겹치거나 맞닿은 구간을 하나로 잇는다. */
export const mergeBlocks = (blocks: ClassBlock[]): ClassBlock[] => {
  const sorted = blocks.filter((block) => block.end > block.start)
    .map((block) => ({ ...block }))
    .sort((a, b) => a.weekday - b.weekday || a.start - b.start)
  const merged: ClassBlock[] = []
  sorted.forEach((block) => {
    const last = merged[merged.length - 1]
    if (last && last.weekday === block.weekday && block.start <= last.end) last.end = Math.max(last.end, block.end)
    else merged.push(block)
  })
  return merged
}

/** 칸이 구간에 조금이라도 걸치면 채운 칸으로 그린다. */
export const cellFilled = (blocks: ClassBlock[], weekday: number, start: number): boolean =>
  blocks.some((block) => block.weekday === weekday && block.start < start + PARTNER_SLOT && block.end > start)

/** 칸 하나를 넣거나 뺀다. 뺄 때는 구간을 그 30분만큼 자른다(14:10~15:00에서 14:30 칸을 빼면 14:10~14:30). */
export const toggleCell = (blocks: ClassBlock[], weekday: number, start: number): ClassBlock[] => {
  const end = start + PARTNER_SLOT
  if (!cellFilled(blocks, weekday, start)) return mergeBlocks([...blocks, { weekday, start, end }])
  return mergeBlocks(blocks.flatMap((block) => {
    if (block.weekday !== weekday || block.end <= start || block.start >= end) return [block]
    const pieces: ClassBlock[] = []
    if (block.start < start) pieces.push({ weekday, start: block.start, end: start })
    if (block.end > end) pieces.push({ weekday, start: end, end: block.end })
    return pieces
  }))
}

/** 구간 하나의 시각을 고친다. 시작이 끝보다 늦으면 바꾸지 않는다. */
export const retimeBlock = (blocks: ClassBlock[], index: number, start: number, end: number): ClassBlock[] => {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start >= end || !blocks[index]) return blocks
  return mergeBlocks(blocks.map((block, i) => (i === index ? { ...block, start, end } : block)))
}

export const removeBlock = (blocks: ClassBlock[], index: number): ClassBlock[] => blocks.filter((_, i) => i !== index)

/** 'HH:MM' ↔ 분 */
export const toMinutes = (value: string): number | null => {
  const match = /^(\d{2}):(\d{2})$/.exec(value)
  if (!match) return null
  const minutes = Number(match[1]) * 60 + Number(match[2])
  return minutes < 24 * 60 ? minutes : null
}
export { formatMinutes }

/** 읽어 주는 요약: 같은 시각을 요일끼리 묶는다. "월·수 14:00~15:00 / 화·목 15:30~16:30" */
export const summarizeBlocks = (blocks: ClassBlock[]): string => {
  const groups = new Map<string, number[]>()
  mergeBlocks(blocks).forEach((block) => {
    const key = `${formatMinutes(block.start)}~${formatMinutes(block.end)}`
    groups.set(key, [...(groups.get(key) ?? []), block.weekday])
  })
  return [...groups.entries()]
    .sort((a, b) => Math.min(...a[1]) - Math.min(...b[1]) || a[0].localeCompare(b[0]))
    .map(([time, days]) => `${days.map((day) => WEEKDAY_LABELS[day - 1]).join('·')} ${time}`)
    .join(' / ')
}
