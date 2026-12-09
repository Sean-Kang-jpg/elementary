// 실행: npm run test:unit
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { isTimeoutError, retryOnceOnTimeout } from './transientError.ts'

describe('isTimeoutError', () => {
  it('recognises a Postgres statement timeout', () => {
    assert.equal(isTimeoutError({ code: '57014', message: 'canceling statement due to statement timeout' }), true)
  })
  it('recognises a gateway timeout without a code', () => {
    assert.equal(isTimeoutError({ message: 'upstream request timed out' }), true)
    assert.equal(isTimeoutError({ status: 504, message: '' }), true)
    assert.equal(isTimeoutError({ name: 'AbortError', message: 'aborted' }), true)
  })
  it('leaves other failures alone', () => {
    assert.equal(isTimeoutError({ code: '42501', message: 'permission denied' }), false)
    assert.equal(isTimeoutError(new Error('Assigned school not found')), false)
    assert.equal(isTimeoutError(null), false)
    assert.equal(isTimeoutError('57014'), false)
  })
})

describe('retryOnceOnTimeout', () => {
  it('retries a timeout once and returns the second answer', async () => {
    let calls = 0
    const value = await retryOnceOnTimeout(async () => {
      calls += 1
      if (calls === 1) throw { code: '57014', message: 'canceling statement due to statement timeout' }
      return 'ok'
    }, 0)
    assert.equal(value, 'ok')
    assert.equal(calls, 2)
  })
  it('gives up after the second timeout', async () => {
    let calls = 0
    await assert.rejects(retryOnceOnTimeout(async () => {
      calls += 1
      throw { code: '57014', message: 'timeout' }
    }, 0))
    assert.equal(calls, 2)
  })
  it('does not retry other failures', async () => {
    let calls = 0
    await assert.rejects(retryOnceOnTimeout(async () => {
      calls += 1
      throw new Error('permission denied')
    }, 0))
    assert.equal(calls, 1)
  })
})
