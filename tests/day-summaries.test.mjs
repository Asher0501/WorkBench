import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const dir = mkdtempSync(join(tmpdir(), 'wb-day-summary-test-'))
process.env.WORKBENCH_DB = join(dir, 'test.db')
process.env.WORKBENCH_AUDIT_LOG = join(dir, 'audit.log')

const { openDb, initSchema } = await import('../tools/db.mjs')
const { updateDaySummary, readAllDaySummaryEntries } = await import('../tools/summary/day-summaries.mjs')
const db = openDb()
initSchema(db)

test.after(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

function insertEntry({ sourceDate, displayDate, workspace, summary, sessionIds }) {
  const result = db.prepare(`
    INSERT INTO day_summaries (source_date, display_date, workspace, summary, source_session_ids)
    VALUES (?, ?, ?, ?, ?)
  `).run(sourceDate, displayDate, workspace, summary, JSON.stringify(sessionIds))
  return Number(result.lastInsertRowid)
}

test('editing day summary changes display date/content but keeps source date', () => {
  const id = insertEntry({
    sourceDate: '2026-12-01',
    displayDate: '2026-12-01',
    workspace: '01_3d-bbs',
    summary: '原始总结',
    sessionIds: ['session-a'],
  })
  const edited = updateDaySummary(db, id, { display_date: '2026-12-05', summary: '修改后的总结' })
  assert.equal(edited.source_date, '2026-12-01')
  assert.equal(edited.display_date, '2026-12-05')
  assert.equal(edited.summary, '修改后的总结')
  assert.deepEqual(edited.source_session_ids, ['session-a'])
})

test('moving onto an existing workspace summary before the same display date is a conflict', () => {
  const first = insertEntry({
    sourceDate: '2026-12-06',
    displayDate: '2026-12-06',
    workspace: '02_fastRua',
    summary: '第一天',
    sessionIds: ['session-b'],
  })
  const second = insertEntry({
    sourceDate: '2026-12-07',
    displayDate: '2026-12-07',
    workspace: '02_fastRua',
    summary: '第二天',
    sessionIds: ['session-b'],
  })
  assert.throws(
    () => updateDaySummary(db, first, { display_date: '2026-12-07' }),
    (error) => error.status === 409 && /已有工作区/.test(error.message),
  )
  const untouched = db.prepare('SELECT * FROM day_summaries WHERE id = ?').get(first)
  assert.equal(untouched.display_date, '2026-12-06')
  assert.equal(db.prepare('SELECT display_date FROM day_summaries WHERE id = ?').get(second).display_date, '2026-12-07')
})

test('DB-only history reads saved summaries without DSH or summary config', () => {
  const data = readAllDaySummaryEntries(db)
  assert.equal(data.entries.length, 3)
  assert.match(data.summary, /## 2026-12-05/)
  assert.match(data.summary, /修改后的总结/)
  assert.match(data.summary, /## 2026-12-07/)
  assert.equal(data.days.length, 3)
})
