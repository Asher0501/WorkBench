import test from 'node:test'
import assert from 'node:assert/strict'
import { acquireSummaryLock, summaryLockKeys } from '../tools/summary/summary-lock.mjs'

test('summary lock blocks overlapping session/date and allows different dates', () => {
  const keys = summaryLockKeys(['session-a'], ['2026-12-14'])
  const release = acquireSummaryLock(keys)
  assert.throws(
    () => acquireSummaryLock(summaryLockKeys(['session-a'], ['2026-12-14'])),
    /正在总结中/,
  )
  const otherRelease = acquireSummaryLock(summaryLockKeys(['session-a'], ['2026-12-15']))
  otherRelease()
  release()
  const again = acquireSummaryLock(keys)
  again()
  assert.doesNotThrow(() => acquireSummaryLock(summaryLockKeys(['session-b'], ['2026-12-14']))())
})

test('wildcard lock when dates are omitted blocks any date for that session', () => {
  const release = acquireSummaryLock(summaryLockKeys(['session-a'], null))
  assert.throws(
    () => acquireSummaryLock(summaryLockKeys(['session-a'], ['2026-12-14'])),
    /正在总结中/,
  )
  release()
})
