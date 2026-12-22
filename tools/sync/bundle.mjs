import { createHash, randomUUID } from 'node:crypto'

export const SYNC_FORMAT = 'workbench-sync@1'
export const SYNC_SCHEMA_VERSION = 5

const STATUSES = new Set(['待办', '进行中', '已完成'])
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export class SyncError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.name = 'SyncError'
    this.status = status
  }
}

function nullableText(value) {
  if (value === undefined || value === null) return null
  const text = String(value)
  return text === '' ? null : text
}

export function normalizeItem(row = {}) {
  return {
    uid: String(row.uid || ''),
    date: String(row.date || ''),
    project_id: row.project_id ? String(row.project_id) : null,
    summary: String(row.summary || ''),
    detail: nullableText(row.detail),
    note: nullableText(row.note),
    status: String(row.status || '待办'),
  }
}

export function normalizeDaySummary(row = {}) {
  let ids = []
  if (Array.isArray(row.source_session_ids)) ids = row.source_session_ids
  else if (typeof row.source_session_ids === 'string') {
    try {
      const parsed = JSON.parse(row.source_session_ids)
      if (Array.isArray(parsed)) ids = parsed
    } catch {}
  }
  return {
    uid: String(row.uid || ''),
    source_date: String(row.source_date || ''),
    display_date: String(row.display_date || ''),
    workspace: String(row.workspace || ''),
    summary: String(row.summary || ''),
    source_session_ids: [...new Set(ids.map(String))].sort(),
  }
}

export function normalizeProject(row = {}) {
  return {
    id: String(row.id || ''),
    name: String(row.name || ''),
    path: nullableText(row.path),
    status: String(row.status || 'active'),
    priority: Number(row.priority ?? 3) || 0,
    note: nullableText(row.note),
  }
}

export function recordsEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b)
}

export function normalizeRecords(records = {}) {
  const items = (Array.isArray(records.items) ? records.items : []).map(normalizeItem).sort((a, b) => a.uid.localeCompare(b.uid))
  const daySummaries = (Array.isArray(records.day_summaries) ? records.day_summaries : []).map(normalizeDaySummary).sort((a, b) => a.uid.localeCompare(b.uid))
  const projects = (Array.isArray(records.projects) ? records.projects : []).map(normalizeProject).sort((a, b) => a.id.localeCompare(b.id))
  return { items, day_summaries: daySummaries, projects }
}

export function recordKey(kind, record) {
  if (kind === 'projects') return String(record.id || '')
  return String(record.uid || '')
}

export function checksumFor({ format, schema_version, source_device, records }) {
  return createHash('sha256')
    .update(JSON.stringify({ format, schema_version, source_device, records }))
    .digest('hex')
}

export function bundleFromRecords(records, { sourceDevice, bundleId = randomUUID(), generatedAt = new Date().toISOString() } = {}) {
  const normalized = normalizeRecords(records)
  const payload = {
    format: SYNC_FORMAT,
    schema_version: SYNC_SCHEMA_VERSION,
    bundle_id: bundleId,
    source_device: sourceDevice,
    generated_at: generatedAt,
    records: normalized,
  }
  return { ...payload, checksum: checksumFor(payload) }
}

export function buildBundle(db, options = {}) {
  return bundleFromRecords({
    items: db.prepare('SELECT * FROM items ORDER BY uid').all(),
    day_summaries: db.prepare('SELECT * FROM day_summaries ORDER BY uid').all(),
    projects: db.prepare('SELECT * FROM projects ORDER BY id').all(),
  }, options)
}

function validateRecord(kind, record, index) {
  if (kind === 'items') {
    if (!record.uid) throw new SyncError(`items[${index}] 缺少 uid`)
    if (!DATE_RE.test(record.date)) throw new SyncError(`items[${index}] date 非法`)
    if (!record.summary) throw new SyncError(`items[${index}] summary 为空`)
    if (!STATUSES.has(record.status)) throw new SyncError(`items[${index}] status 非法`)
  } else if (kind === 'day_summaries') {
    if (!record.uid) throw new SyncError(`day_summaries[${index}] 缺少 uid`)
    if (!DATE_RE.test(record.source_date) || !DATE_RE.test(record.display_date)) throw new SyncError(`day_summaries[${index}] 日期非法`)
    if (!record.workspace) throw new SyncError(`day_summaries[${index}] workspace 为空`)
    if (!record.summary) throw new SyncError(`day_summaries[${index}] summary 为空`)
  } else if (kind === 'projects') {
    if (!record.id) throw new SyncError(`projects[${index}] 缺少 id`)
    if (!record.name) throw new SyncError(`projects[${index}] name 为空`)
  }
}

function ensureUnique(records, kind) {
  const seen = new Set()
  for (const record of records) {
    const key = recordKey(kind, record)
    if (seen.has(key)) throw new SyncError(`${kind} 存在重复 key: ${key}`)
    seen.add(key)
  }
}

export function validateBundle(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new SyncError('同步包必须是 JSON 对象')
  if (input.format !== SYNC_FORMAT) throw new SyncError(`不支持的同步包格式: ${input.format}`)
  if (!input.source_device || typeof input.source_device !== 'string') throw new SyncError('同步包缺少 source_device')
  if (!input.bundle_id || typeof input.bundle_id !== 'string') throw new SyncError('同步包缺少 bundle_id')
  if (!Number.isInteger(input.schema_version)) throw new SyncError('同步包缺少 schema_version')
  if (input.schema_version > SYNC_SCHEMA_VERSION) {
    throw new SyncError(`同步包 schema_version=${input.schema_version} 高于本机 ${SYNC_SCHEMA_VERSION}；请先升级本机代码`)
  }
  if (!input.records || typeof input.records !== 'object' || Array.isArray(input.records)) throw new SyncError('同步包缺少 records')
  const records = normalizeRecords(input.records)
  for (const kind of ['items', 'day_summaries', 'projects']) {
    ensureUnique(records[kind], kind)
    records[kind].forEach((record, index) => validateRecord(kind, record, index))
  }
  const expected = checksumFor({ format: input.format, schema_version: input.schema_version, source_device: input.source_device, records })
  if (!input.checksum || input.checksum !== expected) throw new SyncError('同步包 checksum 校验失败（文件可能损坏或被修改）')
  return {
    format: input.format,
    schema_version: input.schema_version,
    bundle_id: input.bundle_id,
    source_device: input.source_device,
    generated_at: input.generated_at || null,
    records,
    checksum: input.checksum,
  }
}
