import { sendData, sendError } from '../http/json.mjs'
import { listProjects } from '../../tools/projects-store.mjs'
import { loadConfig } from '../../tools/summary/config.mjs'

export function handleMetaRoutes(req, res, path, db) {
  if (path === '/api/health') {
    if (req.method !== 'GET') {
      sendError(res, 405, 'method not allowed')
      return true
    }
    sendData(res, 200, { time: new Date().toISOString() })
    return true
  }

  if (path === '/api/projects') {
    if (req.method !== 'GET') {
      sendError(res, 405, 'method not allowed')
      return true
    }
    let labels = null
    try { labels = loadConfig().projectLabels } catch {}
    sendData(res, 200, { projects: listProjects(db, { labels }) })
    return true
  }

  return false
}
