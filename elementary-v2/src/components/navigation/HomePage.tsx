import { useEffect, useRef, useState } from 'react'
import { ArrowRight, BookOpen, HelpCircle } from 'lucide-react'
import { followLink } from '../content/contentLinks'
import { planPath, VIEW_PATHS } from '../../utils/urlState'
import { track } from '../../utils/analytics'
import { createPreviewSwitch, homeActionClass, type PreviewView, type PreviewVia } from '../../utils/homePreviewSwitch'
import copy from '../../content/home.json'
import HomeShelves from './HomeShelves'
import GapMapExample, { HOME_DAY } from './GapMapExample'
import { SchoolMapArt, TimetableArt } from './HomeActionArt'
import HomeShowcaseCard, { useShowcase } from './HomeShowcaseCard'
import '../../styles/timetable-gap-map.css'

const PREVIEW_TABS = [
  { view: 'day', copyKey: 'previewDayTab' },
  { view: 'school', copyKey: 'previewSchoolTab' },
] as const

interface HomePageProps {
  onNavigate: (path: string) => void
  entryYear: number | null
}

export default function HomePage({ onNavigate, entryYear }: HomePageProps) {
  const guideList = entryYear ? `${VIEW_PATHS.guide}?year=${entryYear}` : VIEW_PATHS.guide
  const week = planPath('week')
  const openWeek = (event: React.MouseEvent<HTMLAnchorElement>) => {
    track('home_shelf_click', { shelf: 'banner', item: 'timetable' })
    followLink(event, week, onNavigate)
  }
  const openMap = (event: React.MouseEvent<HTMLAnchorElement>) => {
    track('home_shelf_click', { shelf: 'banner', item: 'school' })
    followLink(event, VIEW_PATHS.map, onNavigate)
  }
  // 버튼에 마우스를 올리거나 키보드로 옮기면 아래 그림이 바뀐다(2026-11-29 대표님). 휴대폰은 그림 위 탭으로 바꾼다.
  const showcase = useShowcase()
  const [view, setView] = useState<PreviewView>('day')
  const shownView: PreviewView = showcase ? view : 'day'
  // 그림은 바로 바꾸고, 기록은 실제로 바뀐 경우에만 한 번(hover는 300ms 머문 뒤). utils/homePreviewSwitch.ts
  const switcher = useRef<ReturnType<typeof createPreviewSwitch> | null>(null)
  if (!switcher.current) {
    switcher.current = createPreviewSwitch({
      initial: 'day',
      show: setView,
      record: (next, via) => track('home_preview_switch', { view: next, via }),
    })
  }
  useEffect(() => () => switcher.current?.dispose(), [])
  const switchPreview = (next: PreviewView, via: PreviewVia) => {
    if (showcase) switcher.current?.switchTo(next, via)
  }
  const hoverPreview = (next: PreviewView) => () => switchPreview(next, 'hover')
  // 마우스 클릭으로 생긴 포커스는 hover가 이미 다뤘으니 키보드 포커스(:focus-visible)만 센다.
  const focusPreview = (next: PreviewView) => (event: React.FocusEvent<HTMLAnchorElement>) => {
    let keyboard = true
    try { keyboard = event.currentTarget.matches(':focus-visible') } catch { /* 오래된 브라우저 */ }
    if (keyboard) switchPreview(next, 'focus')
  }

  return (
    <section className="app-destination app-page home-page home-page--worries" aria-labelledby="home-title">
      <div className="home-hero">
        <div className="home-page__inner">
          <p className="home-page__brand">{copy.brand}</p>
          <h1 id="home-title">{copy.title}</h1>
          <p className="home-page__lead">{copy.lead}</p>
          <div className="home-hero__actions home-hero__actions--tiles">
            <a className={homeActionClass('day', shownView)} href={week} onClick={openWeek} onMouseEnter={hoverPreview('day')} onFocus={focusPreview('day')}>
              <TimetableArt />
              <span className="home-action__label">{copy.timetableAction}<ArrowRight size={16} strokeWidth={2.6} aria-hidden="true" /></span>
            </a>
            <a className={homeActionClass('school', shownView)} href={VIEW_PATHS.map} onClick={openMap} onMouseEnter={hoverPreview('school')} onFocus={focusPreview('school')}>
              <SchoolMapArt />
              <span className="home-action__label">{copy.assignmentAction}<ArrowRight size={16} strokeWidth={2.6} aria-hidden="true" /></span>
            </a>
          </div>
        </div>
      </div>

      <div className="home-page__inner home-page__body">
        <section className="home-shelf home-preview" aria-label={copy.previewLabel} data-view={shownView}>
          {showcase && (
            <div className="home-preview__tabs" role="tablist" aria-label={copy.previewLabel}>
              {PREVIEW_TABS.map((tab) => (
                <button key={tab.view} type="button" role="tab" id={`home-preview-tab-${tab.view}`} aria-controls={`home-preview-${tab.view}`}
                  aria-selected={shownView === tab.view} tabIndex={shownView === tab.view ? 0 : -1}
                  onClick={() => switchPreview(tab.view, 'tab')}
                  onKeyDown={(event) => {
                    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                    const next = tab.view === 'day' ? 'school' : 'day'
                    switchPreview(next, 'tab')
                    document.getElementById(`home-preview-tab-${next}`)?.focus()
                  }}>{copy[tab.copyKey]}</button>
              ))}
            </div>
          )}
          <div className="home-preview__stage">
            <div className="home-preview__panel" id="home-preview-day" role={showcase ? 'tabpanel' : undefined} aria-labelledby={showcase ? 'home-preview-tab-day' : undefined} data-active={shownView === 'day' || undefined}>
              <GapMapExample sample={HOME_DAY} compact testId="home-day-example" />
            </div>
            {showcase && (
              <div className="home-preview__panel" id="home-preview-school" role="tabpanel" aria-labelledby="home-preview-tab-school" data-active={shownView === 'school' || undefined}>
                <HomeShowcaseCard showcase={showcase} onOpen={(event, href) => {
                  track('home_shelf_click', { shelf: 'showcase', item: 'afternoon' })
                  followLink(event, href, onNavigate)
                }} />
              </div>
            )}
          </div>
        </section>
        <HomeShelves onNavigate={onNavigate} />

        <div className="home-links">
          <a href={guideList} onClick={(event) => followLink(event, guideList, onNavigate)} className="home-link">
            <span className="home-link__icon home-link__icon--peach"><BookOpen size={19} aria-hidden="true" /></span>
            <span><strong>입학 준비 가이드</strong><small>시기별로 할 일을 공식 자료로</small></span>
          </a>
          <a href={VIEW_PATHS.faq} onClick={(event) => followLink(event, VIEW_PATHS.faq, onNavigate)} className="home-link">
            <span className="home-link__icon home-link__icon--sage"><HelpCircle size={19} aria-hidden="true" /></span>
            <span><strong>자주 묻는 질문</strong><small>이사·배정·취학통지서</small></span>
          </a>
        </div>

        <div className="home-secondary-links">
          <a href={VIEW_PATHS.map} onClick={(event) => followLink(event, VIEW_PATHS.map, onNavigate)}>{copy.mapCardTitle}</a>
          <a href={VIEW_PATHS.area} onClick={(event) => followLink(event, VIEW_PATHS.area, onNavigate)}>{copy.areaLinkTitle}</a>
          <a href={VIEW_PATHS.learn} onClick={(event) => followLink(event, VIEW_PATHS.learn, onNavigate)}>{copy.learnCardTitle}</a>
        </div>

        <footer className="home-page__footer">
          <a href={VIEW_PATHS.privacy} onClick={(event) => followLink(event, VIEW_PATHS.privacy, onNavigate)}>개인정보처리방침</a>
        </footer>
      </div>
    </section>
  )
}
