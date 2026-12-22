import { loadConfig } from './config.mjs'
import { appendAudit } from '../items-store.mjs'
import { parseSessionIds, requireDate, validateSelected } from './scope.mjs'

function entryFromRow(row) {
  return {
    id: row.id,
    source_date: row.source_date,
    display_date: row.display_date,
    workspace: row.workspace,
    summary: row.summary || '',
    source_session_ids: parseSessionIds(row.source_session_ids),
    updated_at: row.updated_at,
  }
}

export function readCheckpointRows(db, sessionIds) {
  const result = new Map()
  const statement = db.prepare('SELECT * FROM session_day_checkpoints WHERE session_id = ? ORDER BY date')
  for (const id of sessionIds) {
    const rows = new Map()
    for (const row of statement.all(id)) rows.set(row.date, row)
    result.set(id, rows)
  }
  return result
}

export function readDaySummaryRows(db) {
  return db.prepare('SELECT * FROM day_summaries ORDER BY display_date, source_date, workspace, id').all()
    .map(entryFromRow)
}

export function readEntriesForSessions(db, sessionIds) {
  const selected = new Set(sessionIds)
  return readDaySummaryRows(db).filter((entry) => entry.source_session_ids.some((id) => selected.has(id)))
}

/** 后端唯一的 summary 文本拼接实现；前端不再自己拼。 */
export function buildSummaryText(entries) {
  const byDate = new Map()
  for (const entry of entries) {
    if (!byDate.has(entry.display_date)) byDate.set(entry.display_date, [])
    byDate.get(entry.display_date).push(entry)
  }
  return [...byDate.keys()].sort().map((date) => {
    const entriesByWorkspace = new Map()
    for (const entry of byDate.get(date)) {
      if (!entriesByWorkspace.has(entry.workspace)) entriesByWorkspace.set(entry.workspace, [])
      entriesByWorkspace.get(entry.workspace).push(entry)
    }
    const body = [...entriesByWorkspace.keys()].sort().map((workspace) => {
      const summary = entriesByWorkspace.get(workspace)
        .map((entry) => entry.summary)
        .filter(Boolean)
        .join('\n\n')
      return `### ${workspace}\n\n${summary}`
    }).join('\n\n')
    return `## ${date}\n\n${body}`
  }).join('\n\n---\n\n')
}

export function buildDaysPayload(entries, updatesByKey = new Map()) {
  const byDate = new Map()
  for (const entry of entries) {
    const update = updatesByKey.get(`${entry.source_date}|${entry.workspace}`)
    const item = {
      ...entry,
      updated: Boolean(update),
      new_messages: update?.newMessages || 0,
      delta_summary: update?.deltaSummary || '',
    }
    if (!byDate.has(entry.display_date)) byDate.set(entry.display_date, [])
    byDate.get(entry.display_date).push(item)
  }
  return [...byDate.keys()].sort().map((date) => {
    const workspaces = byDate.get(date)
    return {
      date,
      updated: workspaces.some((entry) => entry.updated),
      new_messages: workspaces.reduce((sum, entry) => sum + entry.new_messages, 0),
      workspaces,
    }
  })
}

export function updateDaySummary(db, id, patch = {}) {
  const entryId = Number(id)
  if (!Number.isInteger(entryId) || entryId <= 0) throw new Error('总结 id 必须是正整数')
  const row = db.prepare('SELECT * FROM day_summaries WHERE id = ?').get(entryId)
  if (!row) {
    const error = new Error('每日总结不存在')
    error.status = 404
    throw error
  }
  const nextSummary = patch.summary === undefined ? row.summary : String(patch.summary).trim()
  if (!nextSummary) throw new Error('总结内容不能为空')
  if (nextSummary.length > 30000) throw new Error('总结内容过长')
  const nextDisplayDate = patch.display_date === undefined
    ? row.display_date
    : requireDate(String(patch.display_date), 'display_date')

  if (nextDisplayDate !== row.display_date) {
    const conflict = db.prepare(`
      SELECT id, summary, source_date FROM day_summaries
      WHERE display_date = ? AND workspace = ? AND id <> ?
      LIMIT 1
    `).get(nextDisplayDate, row.workspace, entryId)
    if (conflict) {
      const error = new Error(`目标日期 ${nextDisplayDate} 已有工作区 ${row.workspace} 的总结（id ${conflict.id}），请先合并或调整另一条`)
      error.status = 409
      throw error
    }
  }

  if (nextDisplayDate === row.display_date && nextSummary === row.summary) return entryFromRow(row)
  db.prepare(`
    UPDATE day_summaries
    SET display_date = ?, summary = ?, updated_at = datetime('now','localtime')
    WHERE id = ?
  `).run(nextDisplayDate, nextSummary, entryId)
  const updated = entryFromRow(db.prepare('SELECT * FROM day_summaries WHERE id = ?').get(entryId))
  try {
    appendAudit({
      action: 'day_summary_edit',
      id: entryId,
      source_date: updated.source_date,
      workspace: updated.workspace,
      display_date_changed: nextDisplayDate !== row.display_date,
      display_date: { from: row.display_date, to: nextDisplayDate },
      summary_changed: nextSummary !== row.summary,
    })
  } catch (error) {
    console.error('审计写入失败（day_summary_edit）:', error.message)
  }
  return updated
}

export function readDaySummaryEntries(db, ids) {
  const config = loadConfig()
  const { selected } = validateSelected(ids, config)
  const entries = readEntriesForSessions(db, selected.map((session) => session.id))
  return {
    entries,
    days: buildDaysPayload(entries),
    summary: buildSummaryText(entries),
  }
}

/** 不依赖 DSH / 会话扫描，直接读 DB 里的全部每日总结（DB-only 模式）。 */
export function readAllDaySummaryEntries(db, { from = null, to = null } = {}) {
  let rows = readDaySummaryRows(db)
  if (from) rows = rows.filter((entry) => entry.display_date >= from)
  if (to) rows = rows.filter((entry) => entry.display_date <= to)
  return {
    entries: rows,
    days: buildDaysPayload(rows),
    summary: buildSummaryText(rows),
  }
}

/** 日历用：按展示日期返回是否有总结及工作区数量，不返回正文。 */
export function readDaySummaryMarks(db) {
  const rows = db.prepare(`
    SELECT display_date, count(*) AS count
    FROM day_summaries
    GROUP BY display_date
  `).all()
  return Object.fromEntries(rows.map((row) => [row.display_date, Number(row.count)]))
}
