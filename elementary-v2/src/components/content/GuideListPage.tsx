import { useEffect, useState } from 'react'
import { BookOpenCheck, CalendarDays, Check, ChevronRight, HelpCircle } from 'lucide-react'
import { GUIDE_GROUPS, GUIDE_LIST, GUIDES } from '../../content'
import { guidePath, planPath, VIEW_PATHS } from '../../utils/urlState'
import { STAGE_LABELS, stageOf, type Stage } from '../../utils/entryYear'
import { daysToEntry } from '../../utils/roadmap'
import { readGuides, subscribeProfile } from '../../utils/profile'
import ChecklistBanner from './ChecklistBanner'
import { followLink } from './contentLinks'

interface GuideListPageProps {
  onNavigate: (path: string) => void
  entryYear: number | null
}

const STAGE_ORDER: Stage[] = ['planning', 'admission']

/**
 * 입학 준비: the public manual - guides by stage and the FAQ. It
 * is the same list the static /guide page gives a crawler. The family's own setup
 * (entry year, preferences, roadmap, saved places) moved to MY on 2026-10-04; this
 * page only borrows the entry year to put the child's stage first and marks the
 * guides this device has read.
 */
export default function GuideListPage({ onNavigate, entryYear }: GuideListPageProps) {
  const selectedStage = entryYear ? stageOf(entryYear) : null
  const stages = selectedStage ? [selectedStage, ...STAGE_ORDER.filter((stage) => stage !== selectedStage)] : STAGE_ORDER
  const [read, setRead] = useState<string[]>(readGuides)
  useEffect(() => subscribeProfile(() => setRead(readGuides())), [])
  const readCount = GUIDES.filter((guide) => read.includes(guide.slug)).length

  return (
    <section className="app-destination app-page content-page" aria-labelledby="guides-title">
      <div className="content-page__inner">
        <h1 id="guides-title">{GUIDE_LIST.title}</h1>
        <p className="content-page__lead">{GUIDE_LIST.lead}</p>

        {/* 입학까지로 들어가는 길은 입학 준비 메뉴 안에만 둔다(#32 재설계). 이 카드가 첫 번째 길이다. */}
        <a href={planPath('timeline')} onClick={(event) => followLink(event, planPath('timeline'), onNavigate)}
          className="content-list__item content-list__item--card guide-plan-link" data-testid="guide-plan-link">
          <span className="home-link__icon home-link__icon--sage"><CalendarDays size={19} aria-hidden="true" /></span>
          <span className="min-w-0 flex-1">
            <strong>{entryYear ? <>입학까지 할 일 · D-{daysToEntry(entryYear)}</> : '입학까지 할 일'}</strong>
            <small>{entryYear ? '이번 달 할 일과 담아 둔 일을 확인하고 체크하세요' : '입학연도를 고르면 3월까지 할 일이 달마다 나와요'}</small>
          </span>
          <ChevronRight size={18} aria-hidden="true" />
        </a>
        <ChecklistBanner onNavigate={onNavigate} />

        <div className="hub-guides-head">
          <h2>시기별 가이드</h2>
          <span><BookOpenCheck size={15} aria-hidden="true" /> {readCount}/{GUIDES.length} 읽음</span>
        </div>

        {stages.map((stage) => (
          <section key={stage} className={`guide-stage guide-stage--${stage} ${stage === selectedStage ? 'guide-stage--mine' : ''}`} aria-label={STAGE_LABELS[stage].long}>
            <header className="guide-stage__header">
              <span className={`stage-chip stage-chip--${stage}`}>{STAGE_LABELS[stage].short}</span>
              {stage === selectedStage ? <span className="home-stage__mine">우리 아이 단계</span> : null}
            </header>
            {GUIDE_GROUPS.filter((group) => group.stage === stage).map((group) => {
              const guides = GUIDES.filter((guide) => guide.group === group.id)
              if (!guides.length) return null
              return (
                <div key={group.id} className="content-list">
                  <h3 className="content-list__title">{group.label}</h3>
                  <ol className="guide-timeline">
                    {guides.map((guide) => {
                      const isRead = read.includes(guide.slug)
                      return (
                        <li key={guide.slug} className={isRead ? 'is-read' : ''}>
                          <a
                            href={guidePath(guide.slug)}
                            onClick={(event) => followLink(event, guidePath(guide.slug), onNavigate)}
                            className="content-list__item"
                          >
                            <span className="min-w-0 flex-1">
                              <strong>{guide.title}</strong>
                              <small>{guide.description}</small>
                            </span>
                            {isRead ? <span className="content-list__read"><Check size={12} strokeWidth={3} aria-hidden="true" />읽음</span> : null}
                            <ChevronRight size={18} aria-hidden="true" />
                          </a>
                        </li>
                      )
                    })}
                  </ol>
                </div>
              )
            })}
          </section>
        ))}

        <section className="content-list" aria-label="더 보기">
          <h2>더 보기</h2>
          <a href={VIEW_PATHS.faq} onClick={(event) => followLink(event, VIEW_PATHS.faq, onNavigate)} className="content-list__item content-list__item--card">
            <span className="home-link__icon home-link__icon--sage"><HelpCircle size={19} aria-hidden="true" /></span>
            <span className="min-w-0 flex-1">
              <strong>자주 묻는 질문</strong>
              <small>이사 시기, 배정 학교, 취학통지서, 예비소집, 입학 연기</small>
            </span>
            <ChevronRight size={18} aria-hidden="true" />
          </a>
        </section>
      </div>
    </section>
  )
}
