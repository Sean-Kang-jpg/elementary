import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Download, Link2, Share2 } from 'lucide-react'
import MainLayout from '../layout/MainLayout'
import { initAnalytics, trackPageView } from '../../utils/analytics'
import { readProfile, saveProfile, type Profile } from '../../utils/profile'
import { typeReturnAnswer } from '../../utils/schedule/typePresets'
import { findType, readTypeResult, scoreTypeTest, typeSharePath, typeTest, typeTestPath, type TypeResult, type TypeTestSource } from '../../utils/typeTest'
import { trackTypeResultShare, trackTypeTestComplete, trackTypeTestStart, trackTypeTestStep } from '../../utils/typeTestAnalytics'
import { timetablePath } from '../../utils/urlState'
import TypeExample from './TypeExample'
import './type-test.css'

type LocalProfile = Profile & { typeTest?: TypeResult }

const sourceFrom = (value: string | null): TypeTestSource =>
  value === 'home' || value === 'timetable' || value === 'guide' || value === 'my' ? value : 'link'

function ShareActions({ primary }: Pick<TypeResult, 'primary'>) {
  const [message, setMessage] = useState('')
  const [showLink, setShowLink] = useState(false)
  const url = new URL(typeSharePath(primary), window.location.origin).href
  const name = findType(primary)?.name ?? typeTest.title
  const copy = async () => {
    trackTypeResultShare(primary, 'link')
    try {
      await navigator.clipboard.writeText(url)
      setMessage('링크를 복사했어요.')
      setShowLink(false)
    } catch {
      setMessage('아래 주소를 선택해 복사해 주세요.')
      setShowLink(true)
    }
  }
  const share = async () => {
    trackTypeResultShare(primary, 'native')
    try {
      await navigator.share({ title: name, url })
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return
      setMessage('아래 주소를 선택해 공유해 주세요.')
      setShowLink(true)
    }
  }
  return <section className="type-card type-share" aria-labelledby="type-share">
    <h2 id="type-share">유형 공유하기</h2>
    <p className="type-example__note">공유 링크에는 주 유형만 담겨요.</p>
    <div className="type-actions">
      <button type="button" onClick={() => void copy()}><Link2 size={17} aria-hidden="true" />링크 복사</button>
      <a href={`/type/${primary}-card.png`} download onClick={() => trackTypeResultShare(primary, 'image')}>
        <Download size={17} aria-hidden="true" />이미지 저장
      </a>
      {typeof navigator.share === 'function' && <button type="button" onClick={() => void share()}>
        <Share2 size={17} aria-hidden="true" />공유
      </button>}
    </div>
    {message && <p role="status">{message}</p>}
    {showLink && <input aria-label="공유 주소" readOnly value={url} onFocus={(event) => event.currentTarget.select()} />}
  </section>
}

export default function TypeTestPage() {
  const params = new URLSearchParams(window.location.search)
  const source = sourceFrom(params.get('from'))
  const incomingSchool = params.get('school')
  const schoolId = incomingSchool && /^B\d+$/i.test(incomingSchool) ? incomingSchool.toUpperCase() : null
  const route = window.location.pathname.replace(/\/index\.html$/, '').replace(/\/$/, '')
  const isTest = route === '/type'
  const shared = isTest ? undefined : findType(route.match(/^\/type\/([^/]+)$/)?.[1])
  const [result, setResult] = useState(() => isTest && params.get('start') !== '1' ? readTypeResult((readProfile() as LocalProfile).typeTest) : null)
  const [answers, setAnswers] = useState<string[]>([])
  const [step, setStep] = useState(0)
  const [saveFailed, setSaveFailed] = useState(false)
  const completing = useRef(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const scroll = useRef<HTMLElement>(null)
  const trackedPage = useRef(false)
  const question = isTest && !result ? typeTest.questions[step] : undefined
  const primary = shared ?? findType(result?.primary)
  const secondary = findType(result?.secondary)
  const returnStep = typeTest.questions.findIndex(item => item.id === 'return')
  const title = shared ? shared.name : typeTest.title

  useEffect(() => {
    document.title = `${title} | 어디초`
    if (!trackedPage.current) {
      trackedPage.current = true
      const url = new URL(window.location.href)
      if (url.searchParams.has('start')) {
        url.searchParams.delete('start')
        window.history.replaceState(window.history.state, '', url)
      }
      initAnalytics()
      trackPageView()
    }
  }, [title])
  useEffect(() => {
    if (question && step === 0) trackTypeTestStart(source)
    scroll.current?.scrollTo(0, 0)
    heading.current?.focus({ preventScroll: true })
  }, [question, primary, source, step])

  const choose = (answer: string) => {
    if (!question || completing.current) return
    trackTypeTestStep(question, answer)
    const next = [...answers]
    next[step] = answer
    setAnswers(next)
    if (step + 1 < typeTest.questions.length) {
      setStep(step + 1)
      return
    }
    const scored = scoreTypeTest(next)
    if (!scored) return
    completing.current = true
    const profile: LocalProfile = { ...readProfile(), typeTest: scored }
    saveProfile(profile)
    const persisted = readTypeResult((readProfile() as LocalProfile).typeTest)
    const saved = persisted?.primary === scored.primary && persisted.secondary === scored.secondary
    setSaveFailed(!saved)
    setResult(scored)
    if (saved) trackTypeTestComplete(scored)
  }

  const restart = () => {
    completing.current = false
    setAnswers([])
    setStep(0)
    setResult(null)
    setSaveFailed(false)
  }

  return <MainLayout activeView="timetable" onNavigate={path => window.location.assign(path)}>
    <section ref={scroll} className="app-destination app-page type-page" aria-labelledby="type-heading">
      <div className="type-inner">
        <a className="type-back" href={source === 'my' ? '/my' : timetablePath(schoolId)}>
          <ArrowLeft size={16} aria-hidden="true" /> {source === 'my' ? 'MY' : '우리집 일정'}
        </a>
        {question && <div className="type-card type-quiz">
          <p className="type-kicker">{typeTest.title}</p>
          <div className="type-progress">
            <progress aria-label="테스트 진행" value={step + 1} max={typeTest.questions.length} />
            <span>{step + 1} / {typeTest.questions.length}</span>
          </div>
          <h1 ref={heading} tabIndex={-1} id="type-heading">{question.text}</h1>
          <div className="type-options">{question.options.map(option =>
            <button key={option.id} type="button" data-selected={answers[step] === option.id || undefined}
              onClick={() => choose(option.id)}>{option.label}<ArrowRight size={17} aria-hidden="true" /></button>)}</div>
          {step > 0 && <button className="type-text-button" type="button" onClick={() => setStep(step - 1)}>
            <ArrowLeft size={16} aria-hidden="true" /> 이전 질문
          </button>}
        </div>}
        {primary && <>
          <article className="type-card type-result" data-type={primary.code}>
            <p className="type-kicker">{shared ? typeTest.title : '지금 우리 집 오후 방식'}</p>
            <h1 ref={heading} tabIndex={-1} id="type-heading">{primary.name}</h1>
            {secondary && <p className="type-secondary">+ {secondary.name}</p>}
            <p className="type-summary">{primary.summary}</p>
            <dl>
              <dt>이런 집이에요</dt><dd>{primary.description}</dd>
              <dt>{primary.exampleLabel}</dt><dd>{primary.exampleDay}</dd>
              <dt>먼저 확인할 것</dt><dd>{primary.firstCheck}</dd>
              {secondary && <dd className="type-secondary-check"><strong>{secondary.name}</strong> {secondary.firstCheck}</dd>}
            </dl>
            {saveFailed && <p role="status">이 기기에 결과를 저장하지 못했어요.</p>}
            {shared && <a className="type-primary" href={typeTestPath('link', null, true)}>나도 테스트하기 <ArrowRight size={17} aria-hidden="true" /></a>}
          </article>
          {isTest && <TypeExample primary={primary.code} initialSchool={schoolId}
            entryYear={readProfile().entryYear} returnAt={typeReturnAnswer(answers[returnStep] ?? '')} />}
          <ShareActions key={primary.code} primary={primary.code} />
          {isTest && <button type="button" className="type-text-button type-restart" onClick={restart}>테스트 다시 하기</button>}
        </>}
        {!question && !primary && <div className="type-card">
          <h1 id="type-heading">유형을 찾을 수 없어요</h1>
          <a className="type-primary" href={typeTestPath('link', null, true)}>테스트 시작하기</a>
        </div>}
      </div>
    </section>
  </MainLayout>
}
