import { randomUUID } from 'node:crypto'
import { summarizeSessionsByDate } from './day-generate.mjs'
import { requireDate } from './scope.mjs'

const controllers = new Map()

function parseJob(row) {
  if (!row) return null
  let result = null
  let sessionIds = []
  let dates = []
  try { result = row.result ? JSON.parse(row.result) : null } catch {}
  try { sessionIds = JSON.parse(row.session_ids || '[]') } catch {}
  try { dates = JSON.parse(row.dates || '[]') } catch {}
  return {
    id: row.id,
    status: row.status,
    session_ids: Array.isArray(sessionIds) ? sessionIds : [],
    dates: Array.isArray(dates) ? dates : [],
    mode: row.mode,
    progress_current: Number(row.progress_current) || 0,
    progress_total: Number(row.progress_total) || 0,
    result,
    error: row.error || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }
}

export function recoverSummaryJobs(db) {
  db.prepare(`
    UPDATE summary_jobs
    SET status = 'error', error = ?, updated_at = datetime('now','localtime')
    WHERE status IN ('queued', 'running')
  `).run('服务重启，任务中断')
}

export function getSummaryJob(db, id) {
  return parseJob(db.prepare('SELECT * FROM summary_jobs WHERE id = ?').get(String(id)))
}

export function createSummaryJob(db, { ids, dates, mode = 'incremental' } = {}) {
  if (!Array.isArray(ids) || !ids.length) throw new Error('没有选择会话')
  const normalizedDates = Array.isArray(dates) ? [...new Set(dates.map((date) => requireDate(String(date))))].sort() : []
  const normalizedMode = mode === 'full' ? 'full' : 'incremental'
  const id = randomUUID()
  db.prepare(`
    INSERT INTO summary_jobs (id, status, session_ids, dates, mode, progress_current, progress_total, updated_at)
    VALUES (?, 'queued', ?, ?, ?, 0, 0, datetime('now','localtime'))
  `).run(id, JSON.stringify(ids.map(String)), JSON.stringify(normalizedDates), normalizedMode)
  return getSummaryJob(db, id)
}

export function startSummaryJob(db, id) {
  const job = getSummaryJob(db, id)
  if (!job || job.status !== 'queued') return
  const controller = new AbortController()
  controllers.set(job.id, controller)
  db.prepare(`
    UPDATE summary_jobs
    SET status = 'running', progress_current = 0, progress_total = 0, error = NULL, updated_at = datetime('now','localtime')
    WHERE id = ? AND status = 'queued'
  `).run(job.id)

  ;(async () => {
    try {
      const result = await summarizeSessionsByDate({
        db,
        ids: job.session_ids,
        dates: job.dates,
        mode: job.mode,
        signal: controller.signal,
        onProgress: ({ current, total }) => {
          db.prepare(`
            UPDATE summary_jobs
            SET progress_current = ?, progress_total = ?, updated_at = datetime('now','localtime')
            WHERE id = ?
          `).run(current, total, job.id)
        },
      })
      db.prepare(`
        UPDATE summary_jobs
        SET status = 'done', result = ?, error = NULL, progress_current = progress_total,
            updated_at = datetime('now','localtime')
        WHERE id = ?
      `).run(JSON.stringify(result), job.id)
    } catch (error) {
      if (controller.signal.aborted) {
        db.prepare(`
          UPDATE summary_jobs
          SET status = 'cancelled', error = ?, updated_at = datetime('now','localtime')
          WHERE id = ?
        `).run('用户取消', job.id)
      } else {
        db.prepare(`
          UPDATE summary_jobs
          SET status = 'error', error = ?, updated_at = datetime('now','localtime')
          WHERE id = ?
        `).run(String(error.message || error).slice(0, 2000), job.id)
      }
    } finally {
      controllers.delete(job.id)
    }
  })()
}

export function cancelSummaryJob(db, id) {
  const job = getSummaryJob(db, id)
  if (!job) return null
  if (['done', 'error', 'cancelled'].includes(job.status)) return job
  const controller = controllers.get(job.id)
  if (controller) controller.abort()
  db.prepare(`
    UPDATE summary_jobs
    SET status = 'cancelled', error = ?, updated_at = datetime('now','localtime')
    WHERE id = ? AND status IN ('queued', 'running')
  `).run('用户取消', job.id)
  return getSummaryJob(db, job.id)
}
