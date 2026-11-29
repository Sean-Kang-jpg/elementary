/**
 * 홈 미리보기 그림 전환 기록(2026-11-29 대표님, 강비서 #37).
 *
 * - 그림은 바로 바뀌고(`show`), 기록은 실제로 view가 바뀐 경우에만 보낸다.
 * - 같은 view로의 전환은 기록하지 않는다(마지막으로 기록한 view와 비교).
 * - hover는 마우스가 두 버튼 위를 지나가기만 해도 오가므로, 마지막 hover가 `hoverDelayMs` 동안
 *   머문 뒤 한 번만 판단한다. 그 사이 원래 view로 돌아오면 아무것도 보내지 않는다.
 * - focus는 의도한 동작이라 바로 판단하고, 대기 중인 hover 판단은 취소한다.
 * - 그림 위 탭(via=tab)은 11-29에 없앴다. 휴대폰은 두 그림을 세로로 함께 보여 줘 전환 기록이 없다.
 */
export type PreviewView = 'day' | 'school'
export type PreviewVia = 'hover' | 'focus'

export const HOVER_DELAY_MS = 300

interface Timers {
  set: (fn: () => void, ms: number) => unknown
  clear: (handle: unknown) => void
}

interface Options {
  initial: PreviewView
  show: (view: PreviewView) => void
  record: (view: PreviewView, via: PreviewVia) => void
  hoverDelayMs?: number
  timers?: Timers
}

const defaultTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

export const createPreviewSwitch = ({ initial, show, record, hoverDelayMs = HOVER_DELAY_MS, timers = defaultTimers }: Options) => {
  let recorded = initial
  let pending: unknown = null

  const cancel = () => {
    if (pending !== null) timers.clear(pending)
    pending = null
  }
  const commit = (view: PreviewView, via: PreviewVia) => {
    if (view === recorded) return
    recorded = view
    record(view, via)
  }

  return {
    /** 그림을 바로 바꾸고, 실제로 view가 바뀐 경우에만 기록한다. */
    switchTo(view: PreviewView, via: PreviewVia) {
      show(view)
      cancel()
      if (via === 'hover') pending = timers.set(() => { pending = null; commit(view, 'hover') }, hoverDelayMs)
      else commit(view, via)
    },
    dispose: cancel,
  }
}

/**
 * 홈 첫 화면 버튼의 강조(테두리·채운 라벨). 지금 보이는 미리보기 그림과 같은 쪽 버튼만 강조한다 —
 * 강조는 따로 상태를 두지 않고 미리보기 view 하나에서 파생된다(2026-11-29 대표님).
 */
export const homeActionClass = (action: PreviewView, shown: PreviewView): string =>
  action === shown ? 'home-action home-action--primary' : 'home-action'
