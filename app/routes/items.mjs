import { sendData, sendError, handleJsonWrite } from '../http/json.mjs'
import {
  appendAudit,
  applyItemPlan,
  createItem,
  deleteItem,
  getItem,
  listItems,
  updateItem,
} from '../../tools/items-store.mjs'

export async function handleItemRoutes(req, res, url, path, db) {
  if (path === '/api/items/apply-plan') {
    if (req.method !== 'POST') {
      sendError(res, 405, 'method not allowed')
      return true
    }
    const body = await handleJsonWrite(req, res)
    if (!body) return true
    const result = applyItemPlan(db, body.operations, { confirmDeletes: body.confirm_deletes === true })
    const { ok, ...data } = result
    sendData(res, 200, data)
    return true
  }

  if (path === '/api/items') {
    if (req.method === 'GET') {
      const filters = {
        from: url.searchParams.get('from') || undefined,
        to: url.searchParams.get('to') || undefined,
        project: url.searchParams.get('project') || undefined,
        status: url.searchParams.get('status') || undefined,
        q: url.searchParams.get('q') || undefined,
      }
      sendData(res, 200, { items: listItems(db, filters) })
      return true
    }

    if (req.method === 'POST') {
      const body = await handleJsonWrite(req, res)
      if (!body) return true
      const item = createItem(db, body)
      appendAudit({ action: 'item_http_add', item })
      sendData(res, 201, { item })
      return true
    }

    sendError(res, 405, 'method not allowed')
    return true
  }

  const itemMatch = path.match(/^\/api\/items\/(\d+)$/)
  if (!itemMatch) return false

  const id = Number(itemMatch[1])
  if (req.method === 'GET') {
    sendData(res, 200, { item: getItem(db, id) })
    return true
  }
  if (req.method === 'PATCH') {
    const body = await handleJsonWrite(req, res)
    if (!body) return true
    const item = updateItem(db, id, body)
    appendAudit({ action: 'item_http_update', item })
    sendData(res, 200, { item })
    return true
  }
  if (req.method === 'DELETE') {
    if (url.searchParams.get('confirm') !== '1') {
      sendError(res, 400, '删除必须在 URL 上带 ?confirm=1')
      return true
    }
    const item = deleteItem(db, id)
    appendAudit({ action: 'item_http_delete', item })
    sendData(res, 200, { deleted: item })
    return true
  }
  sendError(res, 405, 'method not allowed')
  return true
}
