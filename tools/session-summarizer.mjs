import { loadConfig, summaryConfigInfo, CONFIG_PATH } from './summary/config.mjs'
import { summarizeSessionsByDate, readDaySummaryEntries } from './summary/day-summaries.mjs'
import { readSessionDateIndexes } from './summary/date-index.mjs'
import { callCli, callApi } from './summary/providers.mjs'
import { parseJsonObject } from './summary/json.mjs'
import { listItems } from './items-store.mjs'

export { summaryConfigInfo }
/**
 * 对外入口：按本地日期分组总结（每个 session/date 独立 checkpoint）。
 */
export async function summarizeSessions(options = {}) {
  return summarizeSessionsByDate(options)
}

function itemSnapshot(items) {
  return items.map((item) => {
    const detail = (item.detail || '').replace(/\s+/g, ' ').slice(0, 350)
    const note = (item.note || '').replace(/\s+/g, ' ').slice(0, 180)
    return [
      `#${item.id} | ${item.date} | ${item.project_id || '-'} | ${item.status} | ${item.summary}`,
      detail ? `  详情: ${detail}` : '',
      note ? `  备注: ${note}` : '',
    ].filter(Boolean).join('\n')
  }).join('\n')
}

function normalizePlan(raw, currentItems) {
  if (!raw || typeof raw !== 'object') throw new Error('AI 返回的变更提案格式不合法')
  const operations = Array.isArray(raw.operations) ? raw.operations : []
  if (operations.length > 50) throw new Error('AI 一次生成了超过 50 条变更')
  const ids = new Set(currentItems.map((item) => item.id))
  const fields = new Set(['date', 'project_id', 'summary', 'detail', 'note', 'status'])

  const normalized = operations.map((operation, index) => {
    if (!operation || typeof operation !== 'object') throw new Error(`第 ${index + 1} 条变更格式不合法`)
    const reason = String(operation.reason || '').slice(0, 500)
    const sourceSessions = Array.isArray(operation.source_sessions)
      ? operation.source_sessions.map(String).slice(0, 5)
      : []
    if (operation.op === 'create') {
      if (!operation.item || typeof operation.item !== 'object') throw new Error(`第 ${index + 1} 条 create 缺少 item`)
      return { op: 'create', item: operation.item, reason, source_sessions: sourceSessions }
    }
    if (operation.op === 'update') {
      const id = Number(operation.id)
      if (!Number.isInteger(id) || id <= 0) throw new Error(`第 ${index + 1} 条 update 的 id 不合法`)
      if (!ids.has(id)) throw new Error(`update 目标 #${id} 不在当前事项里`)
      if (!operation.patch || typeof operation.patch !== 'object' || Array.isArray(operation.patch)) {
        throw new Error(`第 ${index + 1} 条 update 缺少 patch`)
      }
      const patch = {}
      for (const key of Object.keys(operation.patch)) {
        if (fields.has(key)) patch[key] = operation.patch[key]
      }
      if (!Object.keys(patch).length) throw new Error(`第 ${index + 1} 条 update 没有可修改字段`)
      return { op: 'update', id, patch, reason, source_sessions: sourceSessions }
    }
    if (operation.op === 'delete') {
      const id = Number(operation.id)
      if (!Number.isInteger(id) || id <= 0) throw new Error(`第 ${index + 1} 条 delete 的 id 不合法`)
      if (!ids.has(id)) throw new Error(`delete 目标 #${id} 不在当前事项里`)
      return { op: 'delete', id, reason, source_sessions: sourceSessions }
    }
    throw new Error(`第 ${index + 1} 条变更类型不支持: ${operation.op}`)
  })

  return {
    summary: String(raw.summary || '').slice(0, 4000),
    operations: normalized,
  }
}

/**
 * 用已有文字总结 + 当前 items 快照生成 CRUD 变更提案；不写数据库。
 */
export async function planSessions({ db, ids, summary } = {}) {
  const config = loadConfig()
  if (config.provider === 'none') {
    throw new Error(`总结引擎未配置，请编辑 ${CONFIG_PATH} 选择 cli 或 api`)
  }
  if (!Array.isArray(ids) || ids.length === 0) throw new Error('没有选择会话')

  const { scanProjectSessions } = await import('./sessions-store.mjs')
  const allSessions = scanProjectSessions()
  const byId = new Map(allSessions.map((session) => [session.id, session]))
  const selected = [...new Set(ids)].map((id) => byId.get(id)).filter(Boolean)
  if (selected.length !== ids.length) throw new Error('包含不存在、已归档或不在 01_Project 的会话')

  const currentItems = listItems(db)
  const currentSnapshot = itemSnapshot(currentItems)
  if (!currentSnapshot) throw new Error('当前没有 items，无法生成 update/delete 目标')

  const { entries, summary: canonicalSummary } = readDaySummaryEntries(db, ids)
  const effectiveSummary = (entries.length ? canonicalSummary : String(summary || '')).trim()
  if (!effectiveSummary) throw new Error('还没有可用的会话总结')

  const dateIndexes = readSessionDateIndexes(db, selected)
  const selectedWithDates = selected.map((session) => ({
    ...session,
    dates: (dateIndexes.get(session.id) || []).map((bucket) => ({ date: bucket.date, count: bucket.seqs.length })),
    displayDates: [...new Set(entries
      .filter((entry) => entry.source_session_ids.includes(session.id))
      .map((entry) => entry.display_date))].sort(),
  }))
  const dateLines = selectedWithDates.map((session) => {
    const dates = session.dates.length
      ? session.dates.map((entry) => `${entry.date}（${entry.count} 条）`).join('、')
      : '无可用日期'
    const display = session.displayDates.length
      ? `；已编辑展示日期: ${session.displayDates.join('、')}`
      : ''
    return `- ${session.id} | ${session.title} | 活跃日期: ${dates}${display}`
  }).join('\n')

  const prompt = [
    config.context,
    '[选中会话与日期]',
    dateLines,
    '[会话总结]',
    effectiveSummary.slice(0, 30000),
    '[当前事项（只能 update/delete 这些 ID）]',
    currentSnapshot,
    config.planPrompt || '请把会话总结转换成对当前事项的 CRUD 变更提案，只输出 JSON。',
    '[日期规则]',
    'create.item.date 必须来自对应会话的活跃日期，或该会话每日总结已编辑的展示日期；不要把所有工作塞到同一天；同一会话跨多天时按天拆成多个 create。update/delete 的日期以当前事项为准，除非总结明确说明日期需要调整。',
    '只返回 JSON，不要 Markdown 代码围栏，不要额外解释。',
  ].filter(Boolean).join('\n\n')

  let rawText
  let engine
  if (config.provider === 'cli') {
    rawText = await callCli(config, `${config.system}\n\n${prompt}`)
    engine = { provider: 'cli', command: config.cli.command || 'claude.cmd' }
  } else {
    const result = await callApi(config, prompt)
    rawText = result.summary
    engine = { provider: 'api', model: result.model }
  }

  const plan = normalizePlan(parseJsonObject(rawText, '变更提案'), currentItems)
  const knownDates = new Set(selectedWithDates.flatMap((session) => [
    ...session.dates.map((entry) => entry.date),
    ...session.displayDates,
  ]))
  const operations = plan.operations.map((operation) => {
    if (operation.op === 'create' && operation.item?.date && !knownDates.has(String(operation.item.date))) {
      return { ...operation, date_warning: true }
    }
    return operation
  })
  return {
    ok: true,
    ...engine,
    session_count: selected.length,
    selected_sessions: selectedWithDates.map((session) => ({
      id: session.id,
      title: session.title,
      workspace: session.workspace,
      updated_at: session.updated_at,
      active_dates: session.dates,
      display_dates: session.displayDates,
    })),
    date_context: selectedWithDates.map((session) => ({
      id: session.id,
      title: session.title,
      dates: session.dates,
      display_dates: session.displayDates,
    })),
    summary: plan.summary,
    operations,
    current_items: currentItems,
    prompt_chars: prompt.length,
  }
}


