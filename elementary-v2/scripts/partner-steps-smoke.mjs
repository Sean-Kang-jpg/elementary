// /partner 단계 이동과 오류 문구(강비서 #39). 제출은 하지 않는다 — 연락처 단계에서 멈춘다.
// 사용: node scripts/partner-steps-smoke.mjs [http://localhost:3001]
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const cli = path.join(root, 'node_modules/agent-browser/bin/agent-browser.js')
const base = process.argv[2] || 'http://localhost:3001'
const prefix = ['--namespace', 'elementary-partner-steps', '--session', `partner-${process.pid}`]
const run = (...args) => {
  const result = spawnSync(process.execPath, [cli, ...prefix, ...args], { cwd: root, encoding: 'utf8', timeout: 45000 })
  if (result.status !== 0) throw new Error(result.stderr || result.stdout)
  return result.stdout.trim()
}
const evaluate = (code) => run('eval', code)
const wait = async (condition, label) => {
  const until = Date.now() + 15000
  while (!evaluate(`Boolean(${condition})`).includes('true')) {
    if (Date.now() >= until) throw new Error(`FAIL: ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  process.stdout.write(`PASS: ${label}\n`)
}
const clickText = (scope, text) => evaluate(`[...document.querySelectorAll(${JSON.stringify(scope)})].find((b) => b.textContent.trim() === ${JSON.stringify(text)}).click(); true`)
const next = () => clickText('.partner-nav button', '다음')
const heading = (text) => `document.querySelector('#partner-step-title')?.textContent === ${JSON.stringify(text)}`
const problems = "document.querySelector('.partner-problems')"
const noOverflow = 'document.documentElement.scrollWidth <= innerWidth'

try {
  for (const width of [360, 390]) {
    const at = `${width}px`
    run('set', 'viewport', String(width), '780')
    run('open', new URL('/partner', base).href)
    await wait(heading('어느 학원인가요?'), `${at}: /partner opens on the academy step`)
    await wait(noOverflow, `${at}: academy step has no horizontal overflow`)

    // 1단계: 빈 채로 다음 → 오류, 이름을 적으면 지워진다
    next()
    await wait(problems, `${at}: an empty academy step shows its problems`)
    clickText('.partner-card button', '학교로 찾지 않고 직접 입력할게요')
    await wait(`!${problems}`, `${at}: choosing manual entry clears the problems`)
    run('fill', '.partner-card input:not([type=search])', '스모크 학원')
    run('fill', '.partner-card input[placeholder^="예: 용인시"]', '스모크 주소 1')
    clickText('.partner-card button', '그 밖')
    next()
    await wait(heading('초1이 들을 수 있는 반'), `${at}: a complete academy step moves on`)
    await wait(`!${problems}`, `${at}: the class step opens without errors`)

    // 2단계: 오류를 띄운 뒤 이전으로 가면 지워진다
    run('check', 'input[name=grade1]')
    next()
    await wait(`${problems}?.textContent.includes('반 수업 시간을 칸에서 눌러 주세요.')`, `${at}: an empty class shows the time problem`)
    await wait(noOverflow, `${at}: the class step with problems has no horizontal overflow`)
    clickText('.partner-nav button', '이전')
    await wait(heading('어느 학원인가요?') + ` && !${problems}`, `${at}: going back clears the class problems`)
    next()
    await wait(heading('초1이 들을 수 있는 반'), `${at}: forward again to the class step`)

    // 칸을 채우면 오류가 지워진다
    next()
    await wait(problems, `${at}: problems shown again`)
    evaluate(`document.querySelector('[aria-label="월 14:00~14:30"]').click(); true`)
    await wait(`!${problems}`, `${at}: filling a cell clears the problems`)

    // 원래 사고: 같은 순간에 칸·학년을 누르고 다음 → 앞선 값으로 오류가 뜬 뒤, 다시 다음이면
    // 셔틀 단계로 넘어가는데 앞 단계 오류가 남아 있었다.
    run('fill', 'input[placeholder="예: 초1 파닉스 A"]', '스모크 반')
    evaluate(`document.querySelector('[aria-label="화 14:00~14:30"]').click();
      [...document.querySelectorAll('.partner-card button')].find((b) => b.textContent.trim() === '초1').click();
      [...document.querySelectorAll('.partner-nav button')].find((b) => b.textContent.trim() === '다음').click(); true`)
    next()
    await wait(heading('학교에서 학원까지'), `${at}: the shuttle step opens`)
    await wait(`!${problems}`, `${at}: the shuttle step carries no class-step problem`)
    await wait(noOverflow, `${at}: shuttle step has no horizontal overflow`)
    evaluate("document.querySelectorAll('input[name=transport]')[2].click(); true")
    next()
    await wait(heading('확인 연락처') + ` && !${problems}`, `${at}: the contact step opens without errors`)
    await wait(noOverflow, `${at}: contact step has no horizontal overflow`)
  }
  process.stdout.write('Partner steps smoke passed.\n')
} finally {
  try { run('close') } catch { /* already closed */ }
}
