import { scanProjectSessions } from '../sessions-store.mjs'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export function requireDate(value, field = 'date') {
  if (typeof value !== 'string' || !DATE_RE.test(value)) throw new Error(`${field} 必须是 YYYY-MM-DD`)
  return value
}

export function parseSessionIds(value) {
  try {
    const ids = JSON.parse(value || '[]')
    return Array.isArray(ids) ? ids.map(String) : []
  } catch {
    return []
  }
}

export function validateSelected(ids, config, { max = config.maxSessions } = {}) {
  if (!Array.isArray(ids) || ids.length === 0) throw new Error('没有选择会话')
  if (ids.length > max) throw new Error(`一次最多选择 ${max} 个会话`)
  const allSessions = scanProjectSessions()
  const byId = new Map(allSessions.map((session) => [session.id, session]))
  const selected = [...new Set(ids)].map((id) => byId.get(id)).filter(Boolean)
  if (selected.length !== ids.length) throw new Error('包含不存在、已归档或不在 01_Project 的会话')
  return { selected, allSessions }
}
