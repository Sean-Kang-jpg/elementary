import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

export async function smokeTypeTest({ baseUrl, projectRoot, run, waitFor, assertPage }) {
  const base = new URL(baseUrl)
  assert(['localhost', '127.0.0.1'].includes(base.hostname) && ['3000', '3001'].includes(base.port),
    'Type-test fixture must run on localhost:3000 or localhost:3001')
  const content = JSON.parse(await fs.readFile(path.join(projectRoot, 'src/content/type-test.json'), 'utf8'))
  const fixture = path.join(projectRoot, 'scripts/fixtures/tt01-network.js')
  const photos = path.join(projectRoot, '.browser-test-profile/type-test-screenshots')
  await fs.mkdir(photos, { recursive: true })
  const open = target => run(['open', new URL(target, base).href, '--init-script', fixture], { quiet: true })
  const evalPage = code => run(['eval', code], { quiet: true })
  const click = selector => {
    evalPage(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'center' }); true`)
    return run(['click', selector], { quiet: true })
  }
  const screenshot = filename => run(['screenshot', path.join(photos, filename)], { quiet: true })
  const profile = "JSON.parse(localStorage.getItem('wherecho:profile-v1'))"
  const plan = "JSON.parse(localStorage.getItem('elementary-schedule-plans-v1')).plans[0]"
  const event = name => `window.__ANALYTICS_LOG__.filter(e => e.event === '${name}')`
  const chipEvent = `window.__ANALYTICS_LOG__.filter(e => e.event === 'type_example_select' && e.params.stage === 'result')`
  const testPath = '/type/?from=frontyard&start=1'
  const demo = {
    schoolId: 'B900000004', schoolName: '예시초등학교', entryYear: 2027, updatedAt: '2026-12-09T00:00:00Z',
    entries: [{ id: 'existing', label: '기존 일정', kind: 'personal', weekdays: [1], start: 900,
      end: 930, evidence: 'confirmed', participation: 'confirmed' }],
  }

  open('/frontyard')
  run(['set', 'viewport', '390', '844'], { quiet: true })
  await waitFor(`document.querySelector('.frontyard-type-entry[href="${testPath}"]')`, 'B1 entry card on 배움·돌봄')
  screenshot('00-frontyard-entry.png')
  click('.frontyard-type-entry')
  await waitFor(`document.querySelector('progress')?.value === 1 && ${event('type_test_start')}.length === 1`, 'B1 shows one question and records initial start')
  assertPage(`${event('type_test_start')}[0]?.params.from === 'frontyard' && document.querySelector('.type-back')?.textContent.includes('배움·돌봄')
    && document.querySelector('.app-gnb [aria-current=page]')?.textContent === '배움·돌봄'`, 'B1 entry from 배움·돌봄 keeps its tab and back link')
  screenshot('01-question.png')
  assertPage(`document.querySelectorAll('.type-intro__grid button[data-type]').length === 6
    && [...document.querySelectorAll('.type-intro__grid small')].every(e => e.textContent.length > 5)`, 'B1 shows all six types with a one-line summary before the quiz')
  click('.type-intro__grid button[data-type=taekwondo_hub]')
  await waitFor("document.querySelector('#type-intro-preview .type-example h2')?.textContent === '태권도 거점형 예시 하루'", 'B1 intro card opens the same example component')
  assertPage(`${event('type_example_select')}[0]?.params.stage === 'intro' && ${event('type_example_select')}[0]?.params.primary_type === 'none'
    && document.querySelector('#type-intro-preview .type-example__badge')?.textContent === '미리보기' && document.querySelector('progress')?.value === 1
    && document.querySelector('.type-page').scrollWidth === innerWidth`, 'B1 intro preview is measured and keeps the quiz on question 1')
  evalPage("document.querySelector('.type-intro').scrollIntoView(); true")
  screenshot('01b-intro-preview.png')
  click('#type-intro-preview > .type-text-button')
  assertPage("!document.querySelector('#type-intro-preview')", 'B1 intro preview closes')
  const choices = [1, 1, 1, 1, 1, 1, 1, 3]
  for (const [index, choice] of choices.entries()) {
    await waitFor(`document.querySelector('progress')?.value === ${index + 1}`, `B1 question ${index + 1}`)
    click(`.type-options button:nth-child(${choice})`)
  }
  await waitFor("document.querySelector('.type-result h1')?.textContent === '학교 중심형' && document.querySelector('.type-secondary')?.textContent.includes('맞춤 셀렉트형')", 'B1 displays primary and secondary names')
  screenshot('02-result.png')
  assertPage(`
    innerWidth === 390 && document.querySelector('.type-page').scrollWidth === innerWidth
    && ${profile}.typeTest.primary === 'school_centered' && Object.keys(${profile}.typeTest).length === 2
    && ${event('type_test_step')}.length === 8 && ${event('type_test_complete')}[0]?.params.combo === 1
    && window.__ANALYTICS_LOG__.filter(e => e.event.startsWith('type_')).every(e => e.params.measurement_version === 'xp-1')
  `, 'B1 persists type codes and emits xp-1 without overflowing mobile')

  evalPage(`
    localStorage.setItem('elementary-schedule-plans-v1', ${JSON.stringify(JSON.stringify({ version: 1, plans: [demo] }))});
    localStorage.setItem('elementary-favorites-v1', JSON.stringify([{kind:'school',id:'B900000004',name:'예시초등학교',address:'서울특별시',latitude:0,longitude:0}]));
    dispatchEvent(new Event('storage')); true
  `)
  await waitFor("document.querySelector('.type-example [data-school-id=B900000004]')", 'B1 school picker can use a saved school')
  click('.type-example [data-school-id=B900000004]')
  await waitFor("document.querySelector('.type-example [aria-live=polite]')?.textContent === '하교 13:00'", 'B1 uses Monday dismissal from the chosen school')
  await waitFor("document.querySelector('.type-local li strong')?.textContent === 'QA태권도' && document.querySelector('.sample-week__label')?.textContent.includes('학교 중심형 예시')", 'B1 labels the example and fills it with the nearest public institution')
  click('.type-days button:nth-child(2)')
  assertPage("document.querySelector('.type-example [aria-live=polite]')?.textContent.includes('12:50')", 'B1 uses 12:50 on a weekday with no school data')
  click('.type-days button:nth-child(1)')
  click('.type-example .type-primary')
  assertPage(`${plan}.entries.length === 5 && ${plan}.entries[0].id === 'existing'
    && ${plan}.entries.slice(1).every(entry => entry.participation === 'considering')
    && ${plan}.entries[1].start === 790 && ${event('type_result_apply')}[0]?.params.items === 4
    && ${event('type_result_apply')}[0]?.params.school_id === 'B900000004'`, 'B1 adds candidates after dismissal and preserves the existing entry')
  evalPage("document.querySelector('.type-example').scrollIntoView(); true")
  screenshot('03-candidates.png')
  click('.type-example__notice button')
  assertPage(`${plan}.entries.length === 1 && ${plan}.entries[0].id === 'existing'`, 'B1 can undo a batch without removing existing entries')
  click('.type-example .type-primary')
  click('.type-example .type-primary')
  assertPage(`${plan}.entries.length === 5 && ${event('type_result_apply')}.length === 2`, 'B1 duplicate apply leaves entries and measurement unchanged')
  click('.type-chips button[data-type=multiplex]')
  await waitFor("document.querySelector('.type-example h2')?.textContent === '원스톱 멀티플렉스형 예시 하루' && [...document.querySelectorAll('.type-local li strong')].map(e => e.textContent).join() === 'QA영어학원,QA수학학원,QA미술학원'", 'B1 multiplex example uses the nearest building with several institutions')
  assertPage(`${chipEvent}[0]?.params.viewed_type === 'multiplex' && ${chipEvent}[0]?.params.primary_type === 'school_centered'
    && ${chipEvent}[0]?.params.has_school === 1 && document.querySelector('.type-detail h2')?.textContent.includes('원스톱 멀티플렉스형')`, 'B1 type chips switch the example and are measured')
  evalPage("document.querySelector('.type-chips').scrollIntoView(); true")
  screenshot('05-multiplex.png')
  click('.type-chips button[data-type=taekwondo_hub]')
  await waitFor("[...document.querySelectorAll('.sample-week .my-entry-title')].some(e => e.textContent === 'QA태권도 차량으로 QA영어교습소')", 'B1 taekwondo example uses the nearest dojo and English academy')
  evalPage("document.querySelector('.type-example .sample-week').scrollIntoView(); true")
  screenshot('06-taekwondo.png')
  evalPage("document.querySelector('.type-local').scrollIntoView({ block: 'center' }); true")
  screenshot('07-taekwondo-sources.png')
  click('.type-chips button[data-type=home_learning]')
  await waitFor("document.querySelector('.type-local__note')?.textContent.includes('주변 기관을 넣지 않았어요')", 'B1 home learning keeps the default example and says so')
  click('.type-chips button[data-type=school_centered]')
  assertPage(`${chipEvent}.length === 4`, 'B1 every chip change is measured once')
  click('.type-share button')
  assertPage(`${event('type_result_share')}[0]?.params.method === 'link'`, 'B1 link action is measured')
  click('.type-example__notice a')
  await waitFor("document.querySelectorAll('[data-testid=gap-event][data-candidate]').length === 4 && document.querySelector('[data-testid=gap-day]')?.textContent.includes('기존 일정')", 'B1 timetable renders the batch as four editable candidates next to the existing event')
  click('button[aria-label="시간표 안내 및 설정"]')
  assertPage("document.querySelector('.gap-menu-list a[href^=\"/type/?from=timetable&school=\"]')", 'B1 timetable menu preserves the school in the quiz link')
  open('/type/?from=timetable')
  await waitFor("document.querySelector('.type-result h1')?.textContent === '학교 중심형'", 'B1 restores the local result after reload')
  assertPage(`${event('type_test_complete')}.length === 0 && ${event('type_test_start')}.length === 0`, 'B1 a restored result is not measured as a new quiz')

  for (const type of content.types) {
    const page = await fetch(new URL(`/type/${type.code}/`, base))
    const html = await page.text()
    assert(page.ok && html.includes(`<h1>${type.name}</h1>`) && html.includes(`/type/${type.code}-og.png"`), `Missing static page or OG metadata for ${type.code}`)
    for (const suffix of ['og', 'card']) {
      const image = await fetch(new URL(`/type/${type.code}-${suffix}.png`, base))
      assert(image.ok && image.headers.get('content-type')?.includes('image/png'), `Missing ${suffix} image for ${type.code}`)
    }
  }
  open('/type/school_centered/')
  await waitFor("document.querySelector('.type-result h1')?.textContent === '학교 중심형' && !document.querySelector('.type-secondary, .type-example')", 'B1 public result works without exposing the local combination')
  screenshot('04-share.png')
}
