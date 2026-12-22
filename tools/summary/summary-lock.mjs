const activeKeys = new Set()

export function summaryLockKeys(ids, dates) {
  const sessions = Array.isArray(ids) ? [...new Set(ids.map(String))] : []
  if (!sessions.length) return []
  if (Array.isArray(dates) && dates.length) {
    const uniqueDates = [...new Set(dates.map(String))]
    return sessions.flatMap((sessionId) => uniqueDates.map((date) => `${sessionId}|${date}`))
  }
  return sessions.map((sessionId) => `${sessionId}|*`)
}

/**
 * 进程内简单锁：防止同一 (session, date) 被两个标签页/请求同时总结。
 * 只保护单进程；返回 release 函数。
 */
export function acquireSummaryLock(keys = []) {
  if (!keys.length) return () => {}
  let conflict = null
  for (const key of keys) {
    const [sessionId, date] = key.split('|')
    if (date === '*') {
      conflict = [...activeKeys].find((active) => active.startsWith(`${sessionId}|`)) || null
    } else if (activeKeys.has(key) || activeKeys.has(`${sessionId}|*`)) {
      conflict = key
    }
    if (conflict) break
  }
  if (conflict) {
    const [sessionId, date] = conflict.split('|')
    throw new Error(`会话 ${sessionId} 的 ${date === '*' ? '日期' : date} 正在总结中，请稍后重试`)
  }
  for (const key of keys) activeKeys.add(key)
  let released = false
  return () => {
    if (released) return
    released = true
    for (const key of keys) activeKeys.delete(key)
  }
}
