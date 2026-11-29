import { type MouseEvent } from 'react'
import shelves from '../../content/home-shelves.json'
import { currentHomeCard, type WorryItem, type WorryCard } from '../../utils/homeShelves'
import { followLink } from '../content/contentLinks'
import { markEntry, trackHomeWorryClick } from '../../utils/analytics'
import { nextDateOf } from '../../utils/familyPlan'
import AddToPlanButton from '../content/AddToPlanButton'
import ShareButton from '../ui/ShareButton'

export default function HomeShelves({ onNavigate }: { onNavigate: (path: string) => void }) {
  const now = new Date()
  const card = currentHomeCard(shelves.worries.items as WorryItem[], now)
  const openWorry = (card: WorryCard) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    trackHomeWorryClick({ worry_id: card.id })
    markEntry('home')
    followLink(event, card.href, onNavigate)
  }

  const date = card?.deadline && card.dday !== null ? nextDateOf(card.deadline, now) : null
  return (
    <>
      {card && (
        <section className="home-shelf home-worries" aria-labelledby="home-worries-title">
          <div className="home-shelf__head"><h2 id="home-worries-title">{shelves.worries.title}</h2></div>
          <ul className="home-worries__list">
            <li className="worry-item" data-worry-id={card.id}>
              <a href={card.href} className="worry-card" onClick={openWorry(card)}>
                {card.dday !== null && <span className="worry-card__badge">{card.deadlineLabel} {card.dday === 0 ? 'D-day' : `D-${card.dday}`}</span>}
                <strong>{card.question}</strong>
                <small>{card.hint}</small>
              </a>
              {card.planId && <div className="worry-actions">
                <AddToPlanButton
                  item={{
                    id: card.planId,
                    title: card.question,
                    href: card.href,
                    when: date ? { kind: 'date', date } : { kind: 'month', month: now.getMonth() + 1 },
                  }}
                  from="home_worry"
                  contentId={card.id}
                />
                <ShareButton path={card.href} title={card.question} text={card.hint} className="worry-action" />
              </div>}
            </li>
          </ul>
        </section>
      )}
    </>
  )
}
