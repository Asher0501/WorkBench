import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { WORKBENCH_ROOT } from './db.mjs'

export const ITEM_STATUSES = ['待办', '进行中', '已完成']
const MAX_SHORT = 2000
const MAX_LONG = 10000
const AUDIT_LOG = process.env.WORKBENCH_AUDIT_LOG || join(WORKBENCH_ROOT, 'data', 'audit.log')

export class ItemError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

function requiredText(value, field, max = MAX_SHORT) {
  if (typeof value !== 'string' || value.trim() === '') throw new ItemError(`${field} 不能为空`)
  const text = value.trim()
  if (text.length > max) throw new ItemError(`${field} 过长`)
  return text
}

function optionalText(value, field, max = MAX_LONG) {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string') throw new ItemError(`${field} 必须是字符串`)
  const text = value.trim()
  if (text.length > max) throw new ItemError(`${field} 过长`)
  return text || null
}

function requireDate(value, field = 'date') {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new ItemError(`${field} 必须是 YYYY-MM-DD`)
  }
  const date = new Date(`${value}T00:00:00`)
  if (Number.isNaN(date.valueOf())) throw new ItemError(`${field} 不是有效日期`)
  return value
}

function optionalDate(value, field) {
  if (value === undefined || value === null || value === '') return null
  return requireDate(value, field)
}

function requireStatus(value, { allowEmpty = false } = {}) {
  if ((value === undefined || value === null || value === '') && allowEmpty) return undefined
  const status = value ?? '待办'
  if (!ITEM_STATUSES.includes(status)) {
    throw new ItemError(`status 不合法: ${status}`)
  }
  return status
}

function requireProject(db, value) {
  if (value === undefined || value === null || value === '') return null
  const projectId = String(value)
  const row = db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)
  if (!row) throw new ItemError(`project_id 不存在: ${projectId}`)
  return projectId
}

function requireId(value) {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return value
  if (typeof value === 'string' && /^\d+$/.test(value) && Number(value) > 0) return Number(value)
  throw new ItemError('id 必须是正整数')
}

export function getItem(db, id) {
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(requireId(id))
  if (!item) throw new ItemError(`事项不存在: ${id}`, 404)
  return item
}

export function listItems(db, filters = {}) {
  let sql = 'SELECT * FROM items WHERE 1 = 1'
  const params = []
  if (filters.from) { sql += ' AND date >= ?'; params.push(requireDate(filters.from, 'from')) }
  if (filters.to) { sql += ' AND date <= ?'; params.push(requireDate(filters.to, 'to')) }
  if (filters.project) { sql += ' AND project_id = ?'; params.push(String(filters.project)) }
  if (filters.status) {
    const status = requireStatus(filters.status)
    sql += ' AND status = ?'
    params.push(status)
  }
  if (filters.q) {
    const q = `%${String(filters.q).trim()}%`
    sql += ' AND (summary LIKE ? OR detail LIKE ? OR note LIKE ? OR date LIKE ?)'
    params.push(q, q, q, q)
  }
  sql += ' ORDER BY date, id'
  return db.prepare(sql).all(...params)
}

export function createItem(db, input = {}) {
  const date = requireDate(input.date)
  const projectId = requireProject(db, input.project_id)
  const summary = requiredText(input.summary, 'summary')
  const detail = optionalText(input.detail, 'detail')
  const note = optionalText(input.note, 'note')
  const status = requireStatus(input.status)
  const result = db.prepare(`
    INSERT INTO items (uid, date, project_id, summary, detail, note, status)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(randomUUID(), date, projectId, summary, detail, note, status)
  return getItem(db, Number(result.lastInsertRowid))
}

export function updateItem(db, id, patch = {}) {
  const itemId = requireId(id)
  getItem(db, itemId)
  const fields = []
  const params = []

  if (patch.date !== undefined) { fields.push('date = ?'); params.push(requireDate(patch.date)) }
  if (patch.project_id !== undefined) { fields.push('project_id = ?'); params.push(requireProject(db, patch.project_id)) }
  if (patch.summary !== undefined) { fields.push('summary = ?'); params.push(requiredText(patch.summary, 'summary')) }
  if (patch.detail !== undefined) { fields.push('detail = ?'); params.push(optionalText(patch.detail, 'detail')) }
  if (patch.note !== undefined) { fields.push('note = ?'); params.push(optionalText(patch.note, 'note')) }
  if (patch.status !== undefined) { fields.push('status = ?'); params.push(requireStatus(patch.status)) }

  if (fields.length === 0) throw new ItemError('没有要修改的字段')
  fields.push("updated_at = datetime('now','localtime')")
  params.push(itemId)
  db.prepare(`UPDATE items SET ${fields.join(', ')} WHERE id = ?`).run(...params)
  return getItem(db, itemId)
}

export function deleteItem(db, id) {
  const item = getItem(db, id)
  db.prepare('DELETE FROM items WHERE id = ?').run(item.id)
  return item
}

export function appendAudit(entry) {
  try {
    appendFileSync(AUDIT_LOG, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n', 'utf8')
  } catch {
    // 审计失败不阻塞 CRUD
  }
}

const PLAN_FIELDS = ['date', 'project_id', 'summary', 'detail', 'note', 'status']

function cleanPatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new ItemError('update.patch 必须是对象')
  const result = {}
  for (const key of PLAN_FIELDS) {
    if (patch[key] !== undefined) result[key] = patch[key]
  }
  if (Object.keys(result).length === 0) throw new ItemError('update.patch 没有可修改字段')
  return result
}

/**
 * 应用一组变更提案。所有操作在一个事务里执行，失败整批回滚。
 * delete 必须显式 confirmDeletes=true。
 */
export function applyItemPlan(db, operations, { confirmDeletes = false } = {}) {
  if (!Array.isArray(operations) || operations.length === 0) throw new ItemError('没有要应用的变更')
  if (operations.length > 50) throw new ItemError('一次最多应用 50 条变更')
  const hasDelete = operations.some((operation) => operation?.op === 'delete')
  if (hasDelete && !confirmDeletes) throw new ItemError('删除操作必须显式确认')

  const results = []
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const [index, operation] of operations.entries()) {
      if (!operation || typeof operation !== 'object') throw new ItemError(`第 ${index + 1} 条变更格式不合法`)
      const op = operation.op
      if (op === 'create') {
        const item = createItem(db, operation.item || {})
        results.push({ op, item })
      } else if (op === 'update') {
        const item = updateItem(db, operation.id, cleanPatch(operation.patch))
        results.push({ op, item })
      } else if (op === 'delete') {
        const item = deleteItem(db, operation.id)
        results.push({ op, item })
      } else {
        throw new ItemError(`不支持的变更类型: ${op}`)
      }
    }
    db.exec('COMMIT')
  } catch (error) {
    try { db.exec('ROLLBACK') } catch {}
    throw error
  }

  appendAudit({
    action: 'item_plan_apply',
    count: results.length,
    results: results.map((result) => ({ op: result.op, item: result.item })),
  })
  return { ok: true, count: results.length, results }
}

