import { listSessionLogPaths, safeStat } from '../dsh-store.mjs'
import { readDateBuckets } from './transcripts.mjs'

// 清洗规则或索引结构变化时递增，旧缓存会自动重建。
export const DATE_INDEX_VERSION = 2

/**
 * 读取某会话的日期索引；按日志 mtime+size 缓存到 session_date_cache。
 * 只解析日期/seq，不拼正文。
 */
export function readSessionDateIndex(db, session, logPaths = listSessionLogPaths()) {
  const path = logPaths.get(session.id)
  const stat = path ? safeStat(path) : null
  if (!path || !stat) throw new Error(`找不到会话日志: ${session.id}`)
  const mtimeMs = Math.trunc(stat.mtimeMs)
  const size = Number(stat.size)
  const cached = db.prepare('SELECT mtime_ms, size, dates FROM session_date_cache WHERE session_id = ?').get(session.id)
  if (cached && Number(cached.mtime_ms) === mtimeMs && Number(cached.size) === size) {
    try {
      const parsed = JSON.parse(cached.dates)
      if (parsed?.version === DATE_INDEX_VERSION && Array.isArray(parsed.dates)) return parsed.dates
    } catch {}
  }
  const dates = readDateBuckets(session.id)
  db.prepare(`
    INSERT INTO session_date_cache (session_id, mtime_ms, size, dates, updated_at)
    VALUES (?, ?, ?, ?, datetime('now','localtime'))
    ON CONFLICT(session_id) DO UPDATE SET
      mtime_ms = excluded.mtime_ms,
      size = excluded.size,
      dates = excluded.dates,
      updated_at = datetime('now','localtime')
  `).run(session.id, mtimeMs, size, JSON.stringify({ version: DATE_INDEX_VERSION, dates }))
  return dates
}

/** 批量读取日期索引；日志目录只扫描一次。 */
export function readSessionDateIndexes(db, sessions) {
  const logPaths = listSessionLogPaths()
  const indexes = new Map()
  for (const session of sessions) indexes.set(session.id, readSessionDateIndex(db, session, logPaths))
  return indexes
}
