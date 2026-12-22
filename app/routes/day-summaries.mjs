import { sendData, sendError, handleJsonWrite } from '../http/json.mjs'
import { updateDaySummary, readAllDaySummaryEntries, readDaySummaryMarks } from '../../tools/summary/day-summaries.mjs'

export async function handleDaySummaryRoutes(req, res, path, db, url) {
  if (path === '/api/day-summaries/marks') {
    if (req.method !== 'GET') {
      sendError(res, 405, 'method not allowed')
      return true
    }
    try {
      sendData(res, 200, { marks: readDaySummaryMarks(db) })
    } catch (error) {
      sendError(res, 500, error.message)
    }
    return true
  }

  if (path === '/api/day-summaries') {
    if (req.method !== 'GET') {
      sendError(res, 405, 'method not allowed')
      return true
    }
    try {
      const from = url?.searchParams.get('from') || null
      const to = url?.searchParams.get('to') || null
      sendData(res, 200, readAllDaySummaryEntries(db, { from, to }))
    } catch (error) {
      sendError(res, 500, error.message)
    }
    return true
  }

  const match = path.match(/^\/api\/day-summaries\/(\d+)$/)
  if (!match) return false
  if (req.method !== 'PATCH') {
    sendError(res, 405, 'method not allowed')
    return true
  }
  const body = await handleJsonWrite(req, res)
  if (!body) return true
  try {
    const entry = updateDaySummary(db, Number(match[1]), body)
    sendData(res, 200, { entry })
  } catch (error) {
    sendError(res, error.status || 400, error.message)
  }
  return true
}
