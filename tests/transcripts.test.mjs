import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import zlib from 'node:zlib'

const dir = mkdtempSync(join(tmpdir(), 'wb-dsh-test-'))
process.env.DSH_HOME = dir

const sessionId = 'session-test-0001'
const sessionDir = join(dir, 'sessions', '--C-Users-Test--', sessionId)
mkdirSync(sessionDir, { recursive: true })
const t1 = new Date('2026-12-08T10:00:00+08:00').valueOf()
const t2 = new Date('2026-12-09T11:00:00+08:00').valueOf()
const events = [
  { type: 'user/message', seq: 1, time: t1, data: { content: [
    { type: 'text', text: '第一天任务' },
    { type: 'text', text: '<system-reminder>\nINJECTED_CONTEXT\n</system-reminder>' },
  ] } },
  { type: 'assistant/message', seq: 2, time: t1 + 1000, data: { message: { content: [{ type: 'text', text: '第一天结果' }] } } },
  { type: 'user/message', seq: 3, time: t2, data: { content: [{ type: 'text', text: '第二天任务' }] } },
  { type: 'assistant/message', seq: 4, time: t2 + 1000, data: { message: { content: [{ type: 'text', text: '第二天结果' }] } } },
]
writeFileSync(
  join(sessionDir, 'session.v4.jsonl.zstd'),
  zlib.zstdCompressSync(Buffer.from(events.map((event) => JSON.stringify(event)).join('\n'), 'utf8')),
)

const { readDayBatches, readDateBuckets, stripInjectedContext } = await import('../tools/summary/transcripts.mjs')

test.after(() => rmSync(dir, { recursive: true, force: true }))

test('stripInjectedContext removes DSH system reminders', () => {
  const text = stripInjectedContext('真实任务\n<system-reminder>规则</system-reminder>\n结束')
  assert.equal(text, '真实任务\n\n结束')
})

test('readDateBuckets extracts local dates and message seqs', () => {
  const buckets = readDateBuckets(sessionId)
  assert.deepEqual(buckets.map((entry) => entry.date), ['2026-12-08', '2026-12-09'])
  assert.equal(buckets[0].seqs.length, 2)
  assert.equal(buckets[0].maxSeq, 2)
  assert.equal(buckets[1].seqs.length, 2)
})

test('readDayBatches groups by local date and respects per-date checkpoint', () => {
  const existing = new Map([
    ['2026-12-08', { last_seq: 2, summary: 'first day previous' }],
  ])
  const batches = readDayBatches(sessionId, existing)
  assert.deepEqual(batches.map((batch) => batch.date), ['2026-12-08', '2026-12-09'])
  assert.equal(batches[0].newCount, 0)
  assert.equal(batches[0].previous.summary, 'first day previous')
  assert.equal(batches[1].newCount, 2)
  assert.match(batches[1].text, /第二天任务/)
  assert.doesNotMatch(batches[0].text, /INJECTED_CONTEXT/)

  const full = readDayBatches(sessionId, existing, { full: true })
  assert.equal(full[0].newCount, 2)
  assert.equal(full[0].previous, null)
  assert.match(full[0].text, /第一天任务/)
  assert.doesNotMatch(full[0].text, /INJECTED_CONTEXT/)
})
