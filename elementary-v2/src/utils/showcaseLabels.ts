/**
 * 홈 '우리 학교 오후' 막대 칸 안에 쓰는 실제 강좌 이름(2026-11-29 대표님 A안).
 * 이름은 빌드가 학교 공시 시간대 자료(slots.courses)에서 그대로 싣는다 — 여기서는 줄이기만 한다.
 */

/** 창 하나: [시작, 끝, 그 창에 든 강좌 이름]. 옛 스냅샷에는 이름이 없다. */
export type ShowcaseWindow = [string, string, string[]?]

const WEEKDAY_SUFFIX = /\s*\((?:월|화|수|목|금|토|일)\)\s*$/

/** '종이접기&비즈&클레이 (수)'처럼 요일 꼬리표만 뗀다. 이름 자체는 바꾸지 않는다. */
export const cleanCourseName = (name: string): string => name.replace(WEEKDAY_SUFFIX, '').trim()

const distinct = (names: Iterable<string>): string[] => {
  const out: string[] = []
  for (const raw of names) {
    const name = cleanCourseName(raw)
    if (name && !out.includes(name)) out.push(name)
  }
  return out
}

/** 칸 이름: 넓으면 1~2개(+외 N), 좁으면 1개(+외 N). 이름이 없으면 null(칸만 그린다). */
export const segmentLabel = (names: string[] | undefined): { full: string; short: string; all: string } | null => {
  const list = distinct(names ?? [])
  if (!list.length) return null
  const rest = (shown: number) => (list.length > shown ? ` 외 ${list.length - shown}` : '')
  return {
    full: list.slice(0, 2).join('·') + rest(2),
    short: list[0] + rest(1),
    all: list.join(', '),
  }
}

/** 그 요일 한 레인(저학년·전학년·맞춤형)의 강좌 수. 창에 이름이 하나도 없으면(옛 스냅샷) null. */
export const laneCourseCount = (windows: ShowcaseWindow[] | undefined): number | null => {
  if (!windows?.some((window) => Array.isArray(window[2]))) return null
  return distinct(windows.flatMap((window) => window[2] ?? [])).length
}
