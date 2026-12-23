import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Download, Link2, Share2 } from 'lucide-react'
import MainLayout from '../layout/MainLayout'
import { initAnalytics, trackPageView } from '../../utils/analytics'
import { readProfile } from '../../utils/profile'
import { readProfileTypeResult, saveProfileTypeResult } from '../../utils/typeTestProfile'
import { typeReturnAnswer } from '../../utils/schedule/typePresets'
import { findType, scoreTypeTest, typeSharePath, typeTest, typeTestPath, type TypeCode, type TypeResult, type TypeTestSource } from '../../utils/typeTest'
import { trackTypeExampleSelect, trackTypeResultShare, trackTypeTestComplete, trackTypeTestStart, trackTypeTestStep } from '../../utils/typeTestAnalytics'
import TypeHero from './TypeHero'
import { frontyardPath, timetablePath } from '../../utils/urlState'
import TypeExample from './TypeExample'
import TypeIntro from './TypeIntro'
import './type-test.css'

const sourceFrom = (value: string | null): TypeTestSource =>
  value === 'home' || value === 'timetable' || value === 'guide' || value === 'my' || value === 'frontyard' ? value : 'link'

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
  const [result, setResult] = useState(() => isTest && params.get('start') !== '1' ? readProfileTypeResult() : null)
  const [answers, setAnswers] = useState<string[]>([])
  const [step, setStep] = useState(0)
  const [saveFailed, setSaveFailed] = useState(false)
  const [viewing, setViewing] = useState<TypeCode | null>(null)
  // 테스트 시작 전 미리 펼쳐 본 유형.
  const [previewing, setPreviewing] = useState<TypeCode | null>(null)
  const [exampleSchool, setExampleSchool] = useState(schoolId)
  const completing = useRef(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const scroll = useRef<HTMLElement>(null)
  const trackedPage = useRef(false)
  const question = isTest && !result ? typeTest.questions[step] : undefined
  const primary = shared ?? findType(result?.primary)
  const secondary = findType(result?.secondary)
  // 결과 화면에서 골라 본 유형. 처음에는 내 결과.
  const viewed = (isTest && viewing && findType(viewing)) || primary
  const isOwn = viewed?.code === primary?.code
  const pickType = (code: TypeCode) => {
    if (!primary || code === viewed?.code) return
    setViewing(code)
    trackTypeExampleSelect(primary.code, code, Boolean(exampleSchool))
  }
  const togglePreview = (code: TypeCode) => {
    if (previewing === code) {
      setPreviewing(null)
      return
    }
    setPreviewing(code)
    trackTypeExampleSelect(null, code, Boolean(exampleSchool), 'intro')
  }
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
    const saved = saveProfileTypeResult(scored)
    setSaveFailed(!saved)
    setViewing(null)
    setResult(scored)
    if (saved) trackTypeTestComplete(scored)
  }

  const restart = () => {
    completing.current = false
    setViewing(null)
    setPreviewing(null)
    setAnswers([])
    setStep(0)
    setResult(null)
    setSaveFailed(false)
  }

  const back = source === 'my' ? { href: '/my', label: 'MY' }
    : source === 'frontyard' ? { href: frontyardPath(schoolId), label: '배움·돌봄' }
      : { href: timetablePath(schoolId), label: '우리집 일정' }

  return <MainLayout activeView={source === 'frontyard' ? 'frontyard' : 'timetable'} onNavigate={path => window.location.assign(path)}>
    <section ref={scroll} className="app-destination app-page type-page" aria-labelledby="type-heading">
      <div className="type-inner">
        <a className="type-back" href={back.href}>
          <ArrowLeft size={16} aria-hidden="true" /> {back.label}
        </a>
        {question && step === 0 && <TypeIntro open={previewing} onToggle={togglePreview} />}
        {question && step === 0 && previewing && <div id="type-intro-preview">
          <TypeExample primary={null} code={previewing} schoolId={exampleSchool} onSchoolChange={setExampleSchool}
            entryYear={readProfile().entryYear} returnAt={null} />
          <button type="button" className="type-text-button" onClick={() => setPreviewing(null)}>미리보기 닫고 테스트 하기</button>
        </div>}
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
        {primary && viewed && <>
          <article className="type-card type-result" data-type={primary.code}>
            <TypeHero code={primary.code} kicker={shared ? typeTest.title : '지금 우리 집 오후 방식'}>
              <h1 ref={heading} tabIndex={-1} id="type-heading">{primary.name}</h1>
              {secondary && <p className="type-secondary">+ {secondary.name}</p>}
              <p className="type-summary">{primary.summary}</p>
            </TypeHero>
            {shared && <a className="type-primary" href={typeTestPath('link', null, true)}>나도 테스트하기 <ArrowRight size={17} aria-hidden="true" /></a>}
          </article>
          {isTest && <nav className="type-chips" aria-label="여섯 유형 골라 보기">
            <p>다른 유형의 하루도 골라 볼 수 있어요</p>
            <div>{typeTest.types.map(type => <button key={type.code} type="button" aria-pressed={type.code === viewed.code}
              data-type={type.code} onClick={() => pickType(type.code)}>
              {type.name}{type.code === primary.code && <small>내 결과</small>}
            </button>)}</div>
          </nav>}
          {isTest && <TypeExample primary={primary.code} code={viewed.code} schoolId={exampleSchool} onSchoolChange={setExampleSchool}
            entryYear={readProfile().entryYear} returnAt={typeReturnAnswer(answers[returnStep] ?? '')} />}
          <section className="type-card type-detail" aria-labelledby="type-detail-title" data-type={viewed.code}>
            <h2 id="type-detail-title">{isOwn ? '우리 집은 이런 오후예요' : `${viewed.name}은 이런 오후예요`}</h2>
            {!isOwn && <p className="type-summary">{viewed.summary}</p>}
            <dl>
              <dt>이런 집이에요</dt><dd>{viewed.description}</dd>
              <dt>{viewed.exampleLabel}</dt><dd>{viewed.exampleDay}</dd>
              <dt>먼저 확인할 것</dt><dd>{viewed.firstCheck}</dd>
              {isOwn && secondary && <dd className="type-secondary-check"><strong>{secondary.name}</strong> {secondary.firstCheck}</dd>}
            </dl>
            {saveFailed && <p role="status">이 기기에 결과를 저장하지 못했어요.</p>}
          </section>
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
