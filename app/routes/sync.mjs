import { sendData, sendError, handleJsonWrite } from '../http/json.mjs'
import { exportSnapshot, importSnapshot, readBundleFromBase64, syncStatus } from '../../tools/sync/store.mjs'

export async function handleSyncRoutes(req, res, path, db, { replaceDb } = {}) {
  if (path === '/api/sync/load-db') {
    if (req.method !== 'POST') {
      sendError(res, 405, 'method not allowed')
      return true
    }
    const body = await handleJsonWrite(req, res)
    if (!body) return true
    try {
      if (typeof replaceDb !== 'function') throw new Error('加载 DB 未启用')
      if (!body.db_base64 || typeof body.db_base64 !== 'string') throw new Error('缺少 DB 文件内容')
      const buffer = Buffer.from(body.db_base64.replace(/^data:[^,]+,/, ''), 'base64')
      if (!buffer.length) throw new Error('DB 文件为空')
      const result = replaceDb(buffer, body.filename || '')
      sendData(res, 200, result)
    } catch (error) {
      sendError(res, Number(error.status) || 400, error.message)
    }
    return true
  }

  if (path === '/api/sync/status') {
    if (req.method !== 'GET') {
      sendError(res, 405, 'method not allowed')
      return true
    }
    sendData(res, 200, syncStatus(db))
    return true
  }

  if (path === '/api/sync/export') {
    if (req.method !== 'GET') {
      sendError(res, 405, 'method not allowed')
      return true
    }
    try {
      sendData(res, 200, exportSnapshot(db))
    } catch (error) {
      sendError(res, Number(error.status) || 400, error.message)
    }
    return true
  }

  if (path === '/api/sync/import') {
    if (req.method !== 'POST') {
      sendError(res, 405, 'method not allowed')
      return true
    }
    const body = await handleJsonWrite(req, res)
    if (!body) return true
    try {
      const policy = body.conflict_policy === 'incoming' ? 'incoming' : 'local'
      const bundle = body.db_base64 ? readBundleFromBase64(body.db_base64) : body.bundle
      const result = importSnapshot(db, bundle, { dryRun: body.dry_run === true, policy })
      sendData(res, 200, result)
    } catch (error) {
      sendError(res, Number(error.status) || 400, error.message)
    }
    return true
  }

  return false
}
