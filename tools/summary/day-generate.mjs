import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { loadConfig } from './config.mjs'
import { readDayBatches, truncateMiddle } from './transcripts.mjs'
import { callCli, callApi } from './providers.mjs'
import { parseJsonObject } from './json.mjs'
import { appendAudit } from '../items-store.mjs'
import {
  readCheckpointRows,
  readDaySummaryRows,
  readEntriesForSessions,
  buildSummaryText,
  buildDaysPayload,
} from './day-store.mjs'
import { parseSessionIds, requireDate, validateSelected } from './scope.mjs'
import { listSummaryDates } from './day-options.mjs'
import { acquireSummaryLock, summaryLockKeys } from './summary-lock.mjs'

function buildPrompt(config, groups) {
  const byDate = new Map()
  for (const group of groups) {
    if (!byDate.has(group.date)) byDate.set(group.date, [])
    byDate.get(group.date).push(group)
  }
  const blocks = [...byDate.keys()].sort().map((date) => {
    const lines = [`### 日期 ${date}`]
    for (const group of byDate.get(date)) {
      lines.push(
        `#### 工作区 ${group.workspace}`,
        `- 上次当日总结: ${group.previous?.summary || '（该工作区该日期首次总结）'}`,
        `- 本次新增: ${group.buckets.reduce((sum, bucket) => sum + bucket.increment.newCount, 0)} 条消息`,
      )
      for (const bucket of group.buckets) {
        lines.push(
          `##### ${bucket.session.title}`,
          bucket.increment.text || '（无新增文本）',
        )
      }
    }
    return lines.join('\n')
  }).join('\n\n---\n\n')

  return [
    config.context,
    '[按日期/工作区总结要求]',
    config.dayPrompt,
    '每个日期的每个工作区只输出一条合并总结，把该工作区下所选会话的新增内容合并；不要按会话分别输出。',
    '只总结本次新增内容，不要重复上次当日总结；输出日期必须是下面出现的日期，不要合并不同日期。',
    '每条总结只输出简洁要点（约 80–250 字），不要复述原文。',
    '首次总结某日期/工作区时只需返回 summary，delta_summary 可省略；基于上次总结做增量更新时，同时返回 delta_summary 和合并后的 summary。',
    '[按日期/工作区分组的新增内容]',
    blocks,
    '[输出格式]',
    '只输出 JSON，不要 Markdown 代码围栏，不要额外解释。结构：',
    '{"days":[{"date":"YYYY-MM-DD","workspaces":[{"workspace":"01_3d-bbs","summary":"该工作区该日期累计总结","delta_summary":"增量时返回本次新增总结"}]}]}',
  ].filter(Boolean).join('\n\n')
}

/**
 * 按所选日期 + 工作区总结。每个 (source_date, workspace) 一条总结；
 * 每个 (session, date) 独立 checkpoint。
 */
async function runSummarize({ db, ids, dates, mode = 'incremental', instruction, full = false, signal, onProgress } = {}) {
  const config = loadConfig()
  if (config.provider === 'none') throw new Error('总结引擎未配置，请选择 provider（cli/api）')
  if (signal?.aborted) throw new Error('总结已取消')
  const startedAt = performance.now()
  const { selected } = validateSelected(ids, config)
  const isFull = full === true || mode === 'full'

  const checkpoints = readCheckpointRows(db, selected.map((session) => session.id))
  const existingEntries = readDaySummaryRows(db)
  const existingByKey = new Map(existingEntries.map((entry) => [`${entry.source_date}|${entry.workspace}`, entry]))

  let selectedDates = dates
  if (!Array.isArray(selectedDates) || selectedDates.length === 0) {
    selectedDates = listSummaryDates(db, ids).default_dates
  }
  selectedDates = [...new Set(selectedDates.map((date) => requireDate(date)))].sort()
  const selectedDateSet = new Set(selectedDates)

  const bucketList = []
  for (const session of selected) {
    const sessionCheckpoints = checkpoints.get(session.id) || new Map()
    const previousByDate = isFull ? new Map() : sessionCheckpoints
    const batches = readDayBatches(session.id, previousByDate, { full: isFull })
    for (const batch of batches) {
      if (!selectedDateSet.has(batch.date) || batch.newCount <= 0) continue
      bucketList.push({ session, date: batch.date, increment: batch })
    }
  }

  const groups = new Map()
  for (const bucket of bucketList) {
    const key = `${bucket.date}|${bucket.session.workspace}`
    if (!groups.has(key)) {
      const previousRow = existingByKey.get(key) || null
      groups.set(key, {
        key,
        date: bucket.date,
        workspace: bucket.session.workspace,
        buckets: [],
        previous: isFull ? null : previousRow,
        previousRow,
      })
    }
    groups.get(key).buckets.push(bucket)
  }
  const activeGroups = [...groups.values()]

  if (!activeGroups.length) {
    const rawEntries = readEntriesForSessions(db, selected.map((session) => session.id))
    const days = buildDaysPayload(rawEntries)
    const entries = days.flatMap((day) => day.workspaces)
    const elapsed = Math.round(performance.now() - startedAt)
    return {
      ok: true,
      provider: config.provider,
      incremental: true,
      mode: isFull ? 'full' : 'incremental',
      no_changes: true,
      session_count: selected.length,
      new_message_count: 0,
      updated_days: 0,
      model_calls: 0,
      timing: { total_ms: elapsed, prepare_ms: elapsed, engine_ms: 0, save_ms: 0 },
      summary: buildSummaryText(entries),
      entries,
      days,
      selected_sessions: selected.map((session) => ({
        id: session.id,
        title: session.title,
        workspace: session.workspace,
        active_dates: [],
        new_messages: 0,
      })),
      date_context: selected.map((session) => ({
        id: session.id,
        title: session.title,
        dates: [...(checkpoints.get(session.id)?.keys() || [])].sort(),
      })),
      prompt_chars: 0,
      transcript_chars: 0,
    }
  }

  const activeBucketCount = activeGroups.reduce((sum, group) => sum + group.buckets.length, 0)
  const perBucketLimit = Math.min(
    config.maxCharsPerDay,
    Math.max(600, Math.floor(config.maxTotalChars / Math.max(1, activeBucketCount))),
  )
  let transcriptChars = 0
  for (const group of activeGroups) {
    for (const bucket of group.buckets) {
      bucket.increment.text = truncateMiddle(bucket.increment.text, perBucketLimit)
      transcriptChars += bucket.increment.text.length
    }
  }

  const maxDates = Math.max(1, config.maxDatesPerCall || 3)
  const datesToRun = [...new Set(activeGroups.map((group) => group.date))].sort()
  const chunks = []
  for (let index = 0; index < datesToRun.length; index += maxDates) {
    const dateSet = new Set(datesToRun.slice(index, index + maxDates))
    const chunk = activeGroups.filter((group) => dateSet.has(group.date))
    const prompt = buildPrompt(config, chunk) + (instruction ? `\n\n[额外要求]\n${instruction}` : '')
    chunks.push({ dateSet, chunk, prompt })
  }

  const resultByKey = new Map()
  let promptChars = 0
  let engine = { provider: config.provider }
  let calls = 0
  let engineMs = 0
  let completedChunks = 0
  const reportProgress = () => {
    try {
      onProgress?.({ current: completedChunks, total: chunks.length })
    } catch {}
  }
  reportProgress()

  const runChunk = async ({ dateSet, chunk, prompt }) => {
    if (signal?.aborted) throw new Error('总结已取消')
    promptChars += prompt.length
    calls += 1

    let rawText
    const engineStarted = performance.now()
    try {
      if (config.provider === 'cli') {
        rawText = await callCli(config, `${config.system}\n\n${prompt}`, { signal })
        engine = { provider: 'cli', command: config.cli.command || 'claude.cmd' }
      } else {
        const result = await callApi(config, prompt, { signal })
        rawText = result.summary
        engine = { provider: 'api', model: result.model }
      }
    } finally {
      engineMs += performance.now() - engineStarted
    }

    let raw
    try {
      raw = parseJsonObject(rawText, '按日期总结失败')
    } catch (error) {
      throw new Error(`${error.message}（日期批次：${[...dateSet].join('、')}）`)
    }
    for (const day of Array.isArray(raw.days) ? raw.days : []) {
      const date = String(day.date || '')
      for (const workspace of Array.isArray(day.workspaces) ? day.workspaces : []) {
        resultByKey.set(`${date}|${String(workspace.workspace || '')}`, workspace)
      }
    }
    completedChunks += 1
    reportProgress()
  }

  const concurrency = Math.max(1, Math.min(Number(config.maxConcurrentCalls) || 2, chunks.length))
  let nextChunk = 0
  const settled = await Promise.allSettled(Array.from({ length: concurrency }, async () => {
    while (true) {
      if (signal?.aborted) throw new Error('总结已取消')
      const index = nextChunk++
      if (index >= chunks.length) return
      await runChunk(chunks[index])
    }
  }))
  if (signal?.aborted) throw new Error('总结已取消')
  const failure = settled.find((item) => item.status === 'rejected')
  if (failure) throw failure.reason

  if (signal?.aborted) throw new Error('总结已取消')
  const updates = []
  const updatesByKey = new Map()
  for (const group of activeGroups) {
    const result = resultByKey.get(group.key)
    const rawSummary = String(result?.summary || '').trim()
    const delta = String(result?.delta_summary || '').trim() || rawSummary
    if (!delta) throw new Error(`AI 没有返回 ${group.date} / ${group.workspace} 的总结`)
    const merged = rawSummary || [group.previous?.summary, delta].filter(Boolean).join('\n\n')
    const previous = group.previousRow
    const previousIds = previous ? parseSessionIds(previous.source_session_ids) : []
    const currentIds = [...new Set(group.buckets.map((bucket) => bucket.session.id))]
    const sourceIds = [...new Set([...(isFull ? [] : previousIds), ...currentIds])]
    const update = {
      sourceDate: group.date,
      displayDate: previous?.display_date || group.date,
      workspace: group.workspace,
      summary: merged.slice(0, 30000),
      deltaSummary: delta.slice(0, 12000),
      sourceSessionIds: sourceIds,
      newMessages: group.buckets.reduce((sum, bucket) => sum + bucket.increment.newCount, 0),
    }
    updates.push(update)
    updatesByKey.set(group.key, update)
  }

  const upsertSummary = db.prepare(`
    INSERT INTO day_summaries (uid, source_date, display_date, workspace, summary, source_session_ids, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, datetime('now','localtime'))
    ON CONFLICT(source_date, workspace) DO UPDATE SET
      uid = COALESCE(day_summaries.uid, excluded.uid),
      display_date = excluded.display_date,
      summary = excluded.summary,
      source_session_ids = excluded.source_session_ids,
      updated_at = datetime('now','localtime')
  `)
  const upsertCheckpoint = db.prepare(`
    INSERT INTO session_day_checkpoints (session_id, date, last_seq, last_time, message_count, updated_at)
    VALUES (?, ?, ?, ?, ?, datetime('now','localtime'))
    ON CONFLICT(session_id, date) DO UPDATE SET
      last_seq = excluded.last_seq,
      last_time = excluded.last_time,
      message_count = excluded.message_count,
      updated_at = datetime('now','localtime')
  `)

  const findDisplayConflict = db.prepare(`
    SELECT id, source_date FROM day_summaries
    WHERE display_date = ? AND workspace = ? AND source_date <> ?
    LIMIT 1
  `)
  for (const update of updates) {
    const conflict = findDisplayConflict.get(update.displayDate, update.workspace, update.sourceDate)
    if (conflict) {
      throw new Error(`展示日期 ${update.displayDate} 已被 ${conflict.source_date} 的工作区 ${update.workspace} 总结占用，请先调整该条展示日期`)
    }
  }

  const saveStarted = performance.now()
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const update of updates) {
      upsertSummary.run(
        randomUUID(),
        update.sourceDate,
        update.displayDate,
        update.workspace,
        update.summary,
        JSON.stringify(update.sourceSessionIds),
      )
    }
    for (const bucket of bucketList) {
      const sessionCheckpoints = checkpoints.get(bucket.session.id) || new Map()
      const previous = sessionCheckpoints.get(bucket.date)
      upsertCheckpoint.run(
        bucket.session.id,
        bucket.date,
        bucket.increment.maxSeq,
        bucket.increment.maxTime,
        (isFull ? 0 : (previous?.message_count || 0)) + bucket.increment.newCount,
      )
    }
    db.exec('COMMIT')
  } catch (error) {
    try { db.exec('ROLLBACK') } catch {}
    throw error
  }
  const saveMs = Math.round(performance.now() - saveStarted)

  const rawEntries = readEntriesForSessions(db, selected.map((session) => session.id))
  const days = buildDaysPayload(rawEntries, updatesByKey)
  const entries = days.flatMap((day) => day.workspaces)
  const updatedSourceDates = new Set(updates.map((update) => update.sourceDate))
  const totalMs = Math.round(performance.now() - startedAt)
  const engineRounded = Math.round(engineMs)
  const timing = {
    total_ms: totalMs,
    prepare_ms: Math.max(0, totalMs - engineRounded - saveMs),
    engine_ms: engineRounded,
    save_ms: saveMs,
  }
  try {
    appendAudit({
      action: 'day_summary_generate',
      mode: isFull ? 'full' : 'incremental',
      session_ids: selected.map((session) => session.id),
      source_dates: [...updatedSourceDates].sort(),
      workspaces: [...new Set(updates.map((update) => update.workspace))].sort(),
      updated_days: updatedSourceDates.size,
      entry_ids: entries.filter((entry) => updatesByKey.has(`${entry.source_date}|${entry.workspace}`)).map((entry) => entry.id),
    })
  } catch (error) {
    console.error('审计写入失败（day_summary_generate）:', error.message)
  }

  return {
    ok: true,
    ...engine,
    timing,
    incremental: true,
    mode: isFull ? 'full' : 'incremental',
    no_changes: false,
    session_count: selected.length,
    selected_dates: selectedDates,
    new_message_count: updates.reduce((sum, update) => sum + update.newMessages, 0),
    updated_days: updatedSourceDates.size,
    model_calls: calls,
    summary: buildSummaryText(entries),
    entries,
    days,
    selected_sessions: selected.map((session) => {
      const sessionBuckets = bucketList.filter((bucket) => bucket.session.id === session.id)
      return {
        id: session.id,
        title: session.title,
        workspace: session.workspace,
        active_dates: [...new Set(sessionBuckets.map((bucket) => bucket.date))].sort(),
        new_messages: sessionBuckets.reduce((sum, bucket) => sum + bucket.increment.newCount, 0),
      }
    }),
    date_context: selected.map((session) => ({
      id: session.id,
      title: session.title,
      dates: [...(checkpoints.get(session.id)?.keys() || [])].sort(),
    })),
    prompt_chars: promptChars,
    transcript_chars: transcriptChars,
  }
}

export async function summarizeSessionsByDate(options = {}) {
  const release = acquireSummaryLock(summaryLockKeys(options.ids, options.dates))
  try {
    return await runSummarize(options)
  } finally {
    release()
  }
}
