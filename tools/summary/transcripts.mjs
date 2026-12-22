import { readSessionLogEvents } from '../dsh-store.mjs'

export function collectText(blocks) {
  if (typeof blocks === 'string') return blocks
  if (!Array.isArray(blocks)) return ''
  return blocks.map((block) => {
    if (!block || typeof block !== 'object') return ''
    if (block.type === 'text' && typeof block.text === 'string') return block.text
    if (block.type === 'reasoning' || block.type === 'tool-call') return ''
    if (block.content) return collectText(block.content)
    return ''
  }).filter(Boolean).join('\n\n')
}

/**
 * DSH 会在用户消息里注入 <system-reminder> 工作区指令/环境提示。
 * 这些不是用户写的工作内容，送模型前移除，避免占用 prompt 和污染总结。
 */
export function stripInjectedContext(text) {
  return String(text || '')
    .replace(/<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder>/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function messageText(event) {
  const raw = event.type === 'user/message'
    ? collectText(event.data?.content)
    : collectText(event.data?.message?.content)
  return (event.type === 'user/message' ? stripInjectedContext(raw) : raw).trim()
}

export function truncateMiddle(text, maxChars) {
  if (text.length <= maxChars) return text
  const head = Math.floor(maxChars * 0.4)
  const tail = maxChars - head
  return `${text.slice(0, head)}\n\n[... 中间内容已截断 ...]\n\n${text.slice(-tail)}`
}

export function localDateParts(ms) {
  const date = new Date(ms)
  if (Number.isNaN(date.valueOf())) return null
  const pad = (value) => String(value).padStart(2, '0')
  return {
    date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    clock: `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`,
  }
}

/**
 * 只提取日期索引：每天的消息 seq 列表 + 该日最大 seq/time。
 * 不拼接正文，供日期列表使用；可按日志 mtime/size 缓存。
 */
export function readDateBuckets(sessionId) {
  const events = readSessionLogEvents(sessionId)
  const groups = new Map()
  for (const event of events) {
    const parts = localDateParts(event.time)
    if (!parts) continue
    if (!groups.has(parts.date)) {
      groups.set(parts.date, { date: parts.date, seqs: [], maxSeq: 0, maxTime: 0 })
    }
    const group = groups.get(parts.date)
    const seq = Number(event.seq)
    const time = Number(event.time)
    if (Number.isFinite(seq)) group.maxSeq = Math.max(group.maxSeq, seq)
    if (Number.isFinite(time)) group.maxTime = Math.max(group.maxTime, time)
    if (!Number.isFinite(seq)) continue
    if (event.type !== 'user/message' && event.type !== 'assistant/message') continue
    const text = messageText(event)
    if (!text) continue
    group.seqs.push(seq)
  }
  return [...groups.values()].sort((a, b) => a.date.localeCompare(b.date))
}

/**
 * 按本地日期把会话消息分桶；每个日期独立对比 last_seq。
 * existingRows: Map<date, session_day_summaries row>
 */
export function readDayBatches(sessionId, existingRows = new Map(), { full = false } = {}) {
  const events = readSessionLogEvents(sessionId)
  const groups = new Map()
  for (const event of events) {
    const parts = localDateParts(event.time)
    if (!parts) continue
    if (!groups.has(parts.date)) {
      groups.set(parts.date, { date: parts.date, messages: [], maxSeq: 0, maxTime: 0 })
    }
    const group = groups.get(parts.date)
    const seq = Number(event.seq)
    const time = Number(event.time)
    if (Number.isFinite(seq)) group.maxSeq = Math.max(group.maxSeq, seq)
    if (Number.isFinite(time)) group.maxTime = Math.max(group.maxTime, time)
    if (!Number.isFinite(seq)) continue
    if (event.type !== 'user/message' && event.type !== 'assistant/message') continue
    const text = messageText(event)
    if (!text) continue
    group.messages.push({
      seq,
      time,
      clock: parts.clock,
      role: event.type === 'user/message' ? '用户' : '助手',
      text,
    })
  }

  const batches = []
  for (const date of [...groups.keys()].sort()) {
    const group = groups.get(date)
    const previous = full ? null : (existingRows.get(date) || null)
    const afterSeq = previous?.last_seq || 0
    const newMessages = group.messages.filter((message) => message.seq > afterSeq)
    const fullText = newMessages.map((message) => `[${message.clock}] ${message.role}：${message.text}`).join('\n\n')
    batches.push({
      date,
      newCount: newMessages.length,
      messageCount: group.messages.length,
      afterSeq,
      maxSeq: group.maxSeq,
      maxTime: group.maxTime,
      text: fullText,
      previous,
    })
  }
  return batches
}

