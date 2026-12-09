/**
 * 시간 초과로 실패한 조회인지 가린다. 한 번 더 물으면 대개 되는 실패다.
 *
 * anon 역할은 statement_timeout이 3초라, DB가 바쁜 순간(정기 ETL·크롤러가 겹칠 때)에는
 * 평소 0.2초인 조회가 Postgres `57014`(canceling statement due to statement timeout)로
 * 끝난다. 게이트웨이가 먼저 끊으면 코드 없이 504·"timed out" 문구만 남는다.
 * 그 밖의 오류(권한, 잘못된 키)는 다시 물어도 같으므로 여기서 거른다.
 */
export const isTimeoutError = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') return false
  const { code, message, status, name } = error as { code?: unknown; message?: unknown; status?: unknown; name?: unknown }
  if (code === '57014') return true
  if (status === 504 || status === 408) return true
  if (name === 'AbortError' || name === 'TimeoutError') return true
  return typeof message === 'string' && /statement timeout|timed? ?out|gateway time-?out/i.test(message)
}

/**
 * `task`를 실행하고, 시간 초과로 실패하면 `delayMs` 뒤 한 번만 다시 실행한다.
 * 두 번째 실패와 시간 초과가 아닌 실패는 그대로 던진다.
 */
export const retryOnceOnTimeout = async <T>(task: () => Promise<T>, delayMs = 800): Promise<T> => {
  try {
    return await task()
  } catch (error) {
    if (!isTimeoutError(error)) throw error
    await new Promise((resolve) => setTimeout(resolve, delayMs))
    return task()
  }
}
