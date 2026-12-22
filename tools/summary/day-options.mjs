import { loadConfig } from './config.mjs'
import { readSessionDateIndexes } from './date-index.mjs'
import { readCheckpointRows, readEntriesForSessions } from './day-store.mjs'
import { validateSelected } from './scope.mjs'

function lastSummarizedDate(checkpoints) {
  const dates = [...checkpoints.keys()].sort()
  return dates.at(-1) || null
}

/**
 * 日期列表 + 默认勾选：
 * 默认从「最后有记录日期」当天及之后开始；最后有记录日期 =
 * max(最新每日总结来源日期, 日历最后事项日期)。没有记录时全部勾选。
 */
export function listSummaryDates(db, ids) {
  const config = loadConfig()
  const { selected } = validateSelected(ids, config, { max: Number.MAX_SAFE_INTEGER })
  const checkpoints = readCheckpointRows(db, selected.map((session) => session.id))
  const summaryEntries = readEntriesForSessions(db, selected.map((session) => session.id))
  const summarizedDates = new Set(summaryEntries.map((entry) => entry.source_date))
  const lastDates = new Map()
  const byDate = new Map()
  const dateIndexes = readSessionDateIndexes(db, selected)

  for (const session of selected) {
    const sessionCheckpoints = checkpoints.get(session.id) || new Map()
    const lastDate = lastSummarizedDate(sessionCheckpoints)
    lastDates.set(session.id, lastDate)
    const buckets = dateIndexes.get(session.id) || []
    for (const bucket of buckets) {
      const previous = sessionCheckpoints.get(bucket.date)
      const afterSeq = previous?.last_seq || 0
      const messageCount = bucket.seqs.length
      const newCount = bucket.seqs.filter((seq) => Number(seq) > afterSeq).length
      if (!messageCount) continue
      if (!byDate.has(bucket.date)) {
        byDate.set(bucket.date, {
          date: bucket.date,
          sessions: [],
          message_count: 0,
          new_messages: 0,
          summarized: summarizedDates.has(bucket.date),
        })
      }
      const day = byDate.get(bucket.date)
      day.sessions.push({
        id: session.id,
        title: session.title,
        workspace: session.workspace,
        project_id: session.project_id,
        message_count: messageCount,
        new_messages: newCount,
        last_summarized_date: lastDate,
      })
      day.message_count += messageCount
      day.new_messages += newCount
    }
  }

  const dates = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)).map((day) => ({
    ...day,
    has_new_messages: day.new_messages > 0,
  }))
  const lastSummaryDate = db.prepare('SELECT MAX(source_date) AS date FROM day_summaries').get()?.date || null
  const lastItemDate = db.prepare('SELECT MAX(date) AS date FROM items').get()?.date || null
  const globalLastDate = [lastSummaryDate, lastItemDate].filter(Boolean).sort().at(-1) || null
  for (const day of dates) {
    day.default_selected = !globalLastDate || day.date >= globalLastDate
  }

  return {
    last_record_date: globalLastDate,
    last_summary_date: lastSummaryDate,
    last_item_date: lastItemDate,
    max_sessions: config.maxSessions,
    sessions: selected.map((session) => ({
      id: session.id,
      title: session.title,
      workspace: session.workspace,
      last_summarized_date: lastDates.get(session.id),
    })),
    last_summarized_dates: Object.fromEntries(selected.map((session) => [session.id, lastDates.get(session.id)])),
    default_dates: dates.filter((day) => day.default_selected).map((day) => day.date),
    dates,
  }
}
