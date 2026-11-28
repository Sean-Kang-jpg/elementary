import type { PlanFace } from './familyPlanCore.ts'

export const MEASUREMENT_VERSION = 'fnl-1'
export type FunnelParams = Record<string, string | number | undefined>
export type SelectionMethod = 'user' | 'route' | 'restore'
type EntryPoint = 'link' | 'home' | 'guide' | 'school_detail' | 'apartment_detail' | 'my' | 'frontyard' | 'timetable' | 'map' | 'nav'

const TIMETABLE_ANSWERS = {
  return: ['start', '15:00', '17:00', '19:00', 'dismissal'],
  dismissal: ['12:50', '13:40', '14:30', 'unknown', 'by_weekday', 'back'],
  care: ['yes', 'no', 'back'],
  courses: ['yes', 'no', 'back', 'skip'],
  fill: ['yes', 'back'],
} as const

type TimetableStep = keyof typeof TIMETABLE_ANSWERS
type TimetableStepAnswer = {
  [Step in TimetableStep]: { step: Step; answer: typeof TIMETABLE_ANSWERS[Step][number] }
}[TimetableStep]

const COVERAGE_STATES = ['covered', 'gaps', 'unknown'] as const
interface TimetableCompletion {
  coverageState: typeof COVERAGE_STATES[number]
  hasSlots?: boolean
  hasDismissal: boolean
}

export interface MeasuredScreen {
  pathname: string
  search: string
  pageLocation: string
  pageTitle: string
  /** Actual displayed state, including the default face and restored school. */
  timetable?: { face: PlanFace; schoolId: string | null; schoolReady: boolean; selectionMethod: SelectionMethod }
}

/** Tracking parameters alone must not turn a rerender into a new screen. */
export const measurementScreenKey = (pathname: string, search: string, timetable?: MeasuredScreen['timetable']): string => {
  if (timetable) return `/timetable?face=${timetable.face}&school=${timetable.face === 'week' ? timetable.schoolId ?? '' : ''}`
  const query = new URLSearchParams(search)
  const year = query.get('year')
  return (pathname.startsWith('/guide') || pathname === '/faq') && year && /^20\d{2}$/.test(year)
    ? `${pathname}?year=${year}` : pathname
}

const entryPointOf = (path?: string): EntryPoint => {
  if (!path) return 'link'
  if (path === '/') return 'home'
  if (path.startsWith('/school/')) return 'school_detail'
  if (path.startsWith('/apt/')) return 'apartment_detail'
  if (path.startsWith('/guide') || path === '/faq') return 'guide'
  // 입학까지는 #32에서 MY 아래(/my/plan)로 옮겼다. 옮기기 전과 같은 값으로 센다.
  if (path === '/my/plan') return 'timetable'
  if (path === '/my' || path === '/frontyard' || path === '/timetable') return path.slice(1) as EntryPoint
  return 'nav'
}

/** Legacy local IDs and arbitrary query text are never transmitted as school IDs. */
const publicSchool = (id: string | null): FunnelParams => id && /^B\d+$/i.test(id) ? { school_id: id.toUpperCase() } : {}

const equalValue = (left: unknown, right: unknown): boolean => {
  if (left === right) return true
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false
  if (Array.isArray(left) !== Array.isArray(right)) return false
  const a = left as Record<string, unknown>
  const b = right as Record<string, unknown>
  const keys = Object.keys(a).filter(key => a[key] !== undefined)
  return keys.length === Object.keys(b).filter(key => b[key] !== undefined).length
    && keys.every(key => Object.prototype.hasOwnProperty.call(b, key) && equalValue(a[key], b[key]))
}

/** Ignore updatedAt and object key order; opening or re-saving unchanged data is not an edit. */
export const timetableContentChanged = (
  before: { entries: readonly unknown[]; starter?: unknown },
  after: { entries: readonly unknown[]; starter?: unknown },
): boolean => !equalValue(before.entries, after.entries) || !equalValue(before.starter, after.starter)

/**
 * One observer per document, independent of React mounts. No new storage keys.
 * first_edit is once per school per document; GA4 reports must deduplicate sessions,
 * since a reload can repeat it within one GA4 session.
 */
export const createFunnelMeasurement = (send: (event: string, params: FunnelParams) => void, now = Date.now) => {
  let lastScreen: { key: string; pathname: string } | null = null
  let lastSelectedScreen: string | null = null
  let entryPoint: EntryPoint = 'link'
  let pending: { schoolId: string; method: SelectionMethod; at: number } | null = null
  const editedSchools = new Set<string>()
  const startedQuestions = new Set<string>()
  const emit = (event: string, params: FunnelParams) => {
    // An unavailable analytics transport must never make a successful save fail.
    try { send(event, { ...params, measurement_version: MEASUREMENT_VERSION }) } catch { /* Measurement is best effort. */ }
  }
  return {
    markSelection(schoolId: string, method: SelectionMethod) { pending = { schoolId, method, at: now() } },
    screen(screen: MeasuredScreen) {
      const timetable = screen.timetable
      const key = measurementScreenKey(screen.pathname, screen.search, timetable)
      if (lastScreen?.key !== key) {
        entryPoint = entryPointOf(lastScreen?.pathname)
        lastScreen = { key, pathname: screen.pathname }
        lastSelectedScreen = null
        emit('page_view', { page_location: screen.pageLocation, page_title: screen.pageTitle, ...(timetable ? { face: timetable.face } : {}) })
        if (timetable) emit('timetable_view', { face: timetable.face, entry_point: entryPoint, ...publicSchool(timetable.face === 'week' ? timetable.schoolId : null) })
      }
      if (timetable?.face === 'week' && timetable.schoolId && timetable.schoolReady && lastSelectedScreen !== key) {
        const mark = pending
        pending = null
        const method = mark?.schoolId === timetable.schoolId && now() - mark.at < 15_000 ? mark.method : timetable.selectionMethod
        lastSelectedScreen = key
        emit('timetable_school_pick', { face: 'week', entry_point: entryPoint, selection_method: method, ...publicSchool(timetable.schoolId) })
      }
    },
    timetableStep(schoolId: string, { step, answer }: TimetableStepAnswer) {
      if (!Object.prototype.hasOwnProperty.call(TIMETABLE_ANSWERS, step) || !(TIMETABLE_ANSWERS[step] as readonly string[]).includes(answer)) return
      if (answer === 'start') {
        if (startedQuestions.has(schoolId)) return
        startedQuestions.add(schoolId)
      }
      emit('timetable_step', { face: 'week', entry_point: entryPoint, ...publicSchool(schoolId), step, answer })
    },
    timetableComplete(schoolId: string, { coverageState, hasSlots, hasDismissal }: TimetableCompletion) {
      if (!COVERAGE_STATES.includes(coverageState) || typeof hasDismissal !== 'boolean') return
      emit('timetable_complete', {
        face: 'week', entry_point: entryPoint, ...publicSchool(schoolId),
        coverage_state: coverageState, has_dismissal: Number(hasDismissal),
        ...(typeof hasSlots === 'boolean' ? { has_slots: Number(hasSlots) } : {}),
      })
    },
    write<T>(schoolId: string, operation: 'create' | 'edit', write: () => T, source?: 'map' | 'frontyard'): T {
      const params = { face: 'week', entry_point: source ?? entryPoint, ...publicSchool(schoolId) }
      if (operation === 'edit' && !editedSchools.has(schoolId)) {
        editedSchools.add(schoolId)
        emit('timetable_first_edit', params)
      }
      let result: T
      try { result = write() } catch (error) {
        emit('timetable_save_failure', { ...params, operation, error_code: 'storage_write' })
        throw error
      }
      emit(operation === 'create' ? 'timetable_draft_create' : 'timetable_save_success', params)
      return result
    },
  }
}
