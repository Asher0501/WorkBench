import { sendData, sendError, handleJsonWrite, readJsonBody } from '../http/json.mjs'
import { checkProjectSessions } from '../../tools/sessions-store.mjs'
import { summarizeSessions, planSessions, summaryConfigInfo } from '../../tools/session-summarizer.mjs'
import { listSummaryDates, readDaySummaryEntries } from '../../tools/summary/day-summaries.mjs'
import { createSummaryJob, getSummaryJob, startSummaryJob, cancelSummaryJob } from '../../tools/summary/jobs.mjs'

export async function handleSessionRoutes(req, res, path, db) {
  if (path === '/api/sessions/summarize-jobs') {
    if (req.method !== 'POST') {
      sendError(res, 405, 'method not allowed')
      return true
    }
    const body = await handleJsonWrite(req, res)
    if (!body) return true
    try {
      const job = createSummaryJob(db, { ids: body.ids, dates: body.dates, mode: body.mode })
      sendData(res, 202, { job })
      setImmediate(() => startSummaryJob(db, job.id))
    } catch (error) {
      sendError(res, 400, error.message)
    }
    return true
  }

  const cancelJob = path.match(/^\/api\/sessions\/summarize-jobs\/([0-9a-f-]+)\/cancel$/)
  if (cancelJob) {
    if (req.method !== 'POST') {
      sendError(res, 405, 'method not allowed')
      return true
    }
    const job = cancelSummaryJob(db, cancelJob[1])
    if (!job) sendError(res, 404, '总结任务不存在')
    else sendData(res, 200, { job })
    return true
  }

  const jobMatch = path.match(/^\/api\/sessions\/summarize-jobs\/([0-9a-f-]+)$/)
  if (jobMatch) {
    if (req.method !== 'GET') {
      sendError(res, 405, 'method not allowed')
      return true
    }
    const job = getSummaryJob(db, jobMatch[1])
    if (!job) sendError(res, 404, '总结任务不存在')
    else sendData(res, 200, { job })
    return true
  }

  if (path === '/api/sessions/summary-text') {
    if (req.method !== 'GET') {
      sendError(res, 405, 'method not allowed')
      return true
    }
    try {
      const ids = String(new URL(`http://localhost${req.url}`).searchParams.get('ids') || '')
        .split(',').map((id) => id.trim()).filter(Boolean)
      const { entries, days, summary } = readDaySummaryEntries(db, ids)
      sendData(res, 200, { entries, days, summary })
    } catch (error) {
      sendError(res, 400, error.message)
    }
    return true
  }

  if (path === '/api/sessions/dates') {
    if (req.method !== 'GET') {
      sendError(res, 405, 'method not allowed')
      return true
    }
    try {
      const ids = String(new URL(`http://localhost${req.url}`).searchParams.get('ids') || '')
        .split(',').map((id) => id.trim()).filter(Boolean)
      sendData(res, 200, listSummaryDates(db, ids))
    } catch (error) {
      sendError(res, 400, error.message)
    }
    return true
  }

  if (path === '/api/sessions/check') {
    if (req.method !== 'POST') {
      sendError(res, 405, 'method not allowed')
      return true
    }
    let mark = true
    const contentType = String(req.headers['content-type'] || '').toLowerCase()
    if (contentType.startsWith('application/json')) {
      const body = await readJsonBody(req)
      if (body.mark === false) mark = false
    }
    sendData(res, 200, checkProjectSessions(db, { mark }))
    return true
  }

  if (path === '/api/sessions/summary-config') {
    if (req.method !== 'GET') {
      sendError(res, 405, 'method not allowed')
      return true
    }
    sendData(res, 200, summaryConfigInfo())
    return true
  }

  if (path === '/api/sessions/summarize') {
    if (req.method !== 'POST') {
      sendError(res, 405, 'method not allowed')
      return true
    }
    const body = await handleJsonWrite(req, res)
    if (!body) return true
    try {
      const result = await summarizeSessions({
        db,
        ids: body.ids,
        dates: body.dates,
        mode: body.mode,
        instruction: body.instruction,
        full: body.full === true,
      })
      const { ok, ...data } = result
      sendData(res, 200, data)
    } catch (error) {
      const status = /^(API |CLI )/.test(error.message) ? 502 : 400
      sendError(res, status, error.message)
    }
    return true
  }

  if (path === '/api/sessions/plan') {
    if (req.method !== 'POST') {
      sendError(res, 405, 'method not allowed')
      return true
    }
    const body = await handleJsonWrite(req, res)
    if (!body) return true
    try {
      const result = await planSessions({ db, ids: body.ids, summary: body.summary })
      const { ok, ...data } = result
      sendData(res, 200, data)
    } catch (error) {
      sendError(res, 400, error.message)
    }
    return true
  }

  return false
}
