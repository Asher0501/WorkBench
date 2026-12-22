import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DB_PATH, BACKUP_DIR } from '../db.mjs'
import { appendAudit } from '../items-store.mjs'
import {
  SyncError,
  SYNC_SCHEMA_VERSION,
  SYNC_FORMAT,
  buildBundle,
  bundleFromRecords,
  validateBundle,
  normalizeRecords,
  normalizeItem,
  normalizeDaySummary,
  normalizeProject,
  recordsEqual,
} from './bundle.mjs'

const ITEM_FIELDS = ['date', 'project_id', 'summary', 'detail', 'note', 'status']
const PROJECT_FIELDS = ['name', 'path', 'status', 'priority', 'note']

function localNow() {
  return new Date().toISOString()
}

export function ensureDeviceId(db) {
  let row = db.prepare("SELECT value FROM sync_meta WHERE key = 'device_id'").get()
  if (row?.value) return row.value
  const id = `device-${randomUUID()}`
  db.prepare("INSERT INTO sync_meta (key, value) VALUES ('device_id', ?) ON CONFLICT(key) DO NOTHING").run(id)
  row = db.prepare("SELECT value FROM sync_meta WHERE key = 'device_id'").get()
  return row.value
}

export function getDeviceId(db) {
  return db.prepare("SELECT value FROM sync_meta WHERE key = 'device_id'").get()?.value || null
}

export function ensureUids(db) {
  for (const table of ['items', 'day_summaries']) {
    for (const row of db.prepare(`SELECT id FROM ${table} WHERE uid IS NULL OR uid = ''`).all()) {
      db.prepare(`UPDATE ${table} SET uid = ? WHERE id = ?`).run(randomUUID(), row.id)
    }
  }
}

export function syncStatus(db) {
  ensureDeviceId(db)
  const deviceId = getDeviceId(db)
  const counts = {
    items: db.prepare('SELECT count(*) AS n FROM items').get().n,
    day_summaries: db.prepare('SELECT count(*) AS n FROM day_summaries').get().n,
    projects: db.prepare('SELECT count(*) AS n FROM projects').get().n,
  }
  const sources = db.prepare('SELECT source_device, last_bundle_id, last_bundle_hash, imported_at FROM sync_sources ORDER BY imported_at DESC').all()
  const lastImportRow = db.prepare('SELECT * FROM sync_imports ORDER BY id DESC LIMIT 1').get() || null
  let lastImport = null
  let lastConflicts = []
  if (lastImportRow) {
    let stats = null
    try { stats = lastImportRow.stats_json ? JSON.parse(lastImportRow.stats_json) : null } catch {}
    lastImport = {
      id: lastImportRow.id,
      source_device: lastImportRow.source_device,
      bundle_id: lastImportRow.bundle_id,
      bundle_hash: lastImportRow.bundle_hash,
      imported_at: lastImportRow.imported_at,
      stats,
      conflicts_count: lastImportRow.conflicts_count,
    }
    lastConflicts = db.prepare('SELECT * FROM sync_conflicts WHERE import_id = ? ORDER BY id').all(lastImportRow.id)
      .map((row) => ({ ...parseConflictRow(row), resolution: stats?.conflict_policy || 'local' }))
  }
  return {
    device_id: deviceId,
    format: SYNC_FORMAT,
    schema_version: SYNC_SCHEMA_VERSION,
    counts,
    sources,
    last_import: lastImport,
    last_conflicts: lastConflicts,
  }
}

function parseConflictRow(row) {
  const parse = (value, fallback = null) => {
    if (value === null || value === undefined) return fallback
    try { return JSON.parse(value) } catch { return value }
  }
  return {
    id: row.id,
    import_id: row.import_id,
    kind: row.kind,
    uid: row.uid,
    field: row.field,
    reason: row.reason,
    base: parse(row.base_value),
    local: parse(row.local_value),
    incoming: parse(row.incoming_value),
    created_at: row.created_at,
  }
}

export function exportSnapshot(db, { generatedAt = localNow() } = {}) {
  ensureUids(db)
  const sourceDevice = ensureDeviceId(db)
  const bundle = buildBundle(db, { sourceDevice, generatedAt })
  const stamp = generatedAt.replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-')
  return { bundle, filename: `workbench-snapshot-${stamp}.json` }
}

/**
 * 从另一个 Workbench SQLite 文件读取内容快照。
 * 不改源文件；复制 DB/WAL/SHM 到临时目录后读取。源 DB 必须带有 sync_meta.device_id。
 */
export function readBundleFromDbFile(filePath) {
  if (!filePath || !existsSync(filePath)) throw new SyncError(`找不到数据库文件: ${filePath}`)
  const dir = mkdtempSync(join(tmpdir(), 'wb-sync-src-'))
  const copy = join(dir, 'source.db')
  try {
    copyFileSync(filePath, copy)
    for (const suffix of ['-wal', '-shm']) {
      if (existsSync(filePath + suffix)) copyFileSync(filePath + suffix, copy + suffix)
    }
    let db
    try {
      db = new DatabaseSync(copy)
    } catch (error) {
      throw new SyncError(`无法读取数据库文件: ${error.message}`)
    }
    try {
      const names = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name))
      for (const name of ['items', 'day_summaries', 'projects']) {
        if (!names.has(name)) throw new SyncError(`源数据库缺少 ${name} 表；不是 Workbench DB 或版本过旧`)
      }
      const itemCols = db.prepare('PRAGMA table_info(items)').all().map((row) => row.name)
      const dayCols = db.prepare('PRAGMA table_info(day_summaries)').all().map((row) => row.name)
      if (!itemCols.includes('uid') || !dayCols.includes('uid')) {
        throw new SyncError('源数据库尚未完成 uid 迁移；请先用新版 Workbench 打开一次源库，或从源库导出 JSON 快照')
      }
      const sourceDevice = names.has('sync_meta')
        ? db.prepare("SELECT value FROM sync_meta WHERE key = 'device_id'").get()?.value
        : null
      if (!sourceDevice) throw new SyncError('源数据库缺少同步身份（device_id）；请先用新版 Workbench 打开一次源库，或从源库导出 JSON 快照')
      const records = {
        items: db.prepare('SELECT * FROM items ORDER BY uid').all(),
        day_summaries: db.prepare('SELECT * FROM day_summaries ORDER BY uid').all(),
        projects: db.prepare('SELECT * FROM projects ORDER BY id').all(),
      }
      const bundle = bundleFromRecords(records, { sourceDevice })
      validateBundle(bundle)
      return bundle
    } finally {
      try { db.close() } catch {}
    }
  } finally {
    try { rmSync(dir, { recursive: true, force: true }) } catch {}
  }
}

export function readBundleFromBase64(base64) {
  if (typeof base64 !== 'string' || !base64.trim()) throw new SyncError('缺少数据库文件内容')
  const dir = mkdtempSync(join(tmpdir(), 'wb-sync-upload-'))
  const target = join(dir, 'source.db')
  try {
    const buffer = Buffer.from(base64.replace(/^data:[^,]+,/, ''), 'base64')
    if (!buffer.length) throw new SyncError('数据库文件为空')
    if (buffer.subarray(0, 16).toString('utf8') !== 'SQLite format 3\u0000') throw new SyncError('上传的文件不是有效 SQLite 数据库')
    writeFileSync(target, buffer)
    return readBundleFromDbFile(target)
  } finally {
    try { rmSync(dir, { recursive: true, force: true }) } catch {}
  }
}

function indexRecords(records) {
  return {
    items: new Map((records.items || []).map((record) => [record.uid, record])),
    day_summaries: new Map((records.day_summaries || []).map((record) => [record.uid, record])),
    projects: new Map((records.projects || []).map((record) => [record.id, record])),
  }
}

function readBase(json) {
  if (!json) return indexRecords({ items: [], day_summaries: [], projects: [] })
  return indexRecords(validateStoredBase(json))
}

function validateStoredBase(json) {
  try {
    const parsed = JSON.parse(json)
    if (Array.isArray(parsed?.items) && Array.isArray(parsed?.day_summaries) && Array.isArray(parsed?.projects)) {
      return normalizeRecords(parsed)
    }
  } catch {}
  throw new SyncError('本机同步基线损坏，无法安全合并；请从本机备份恢复 data/workbench.db')
}

function loadCurrent(db) {
  const itemRows = db.prepare('SELECT * FROM items').all()
  const dayRows = db.prepare('SELECT * FROM day_summaries').all()
  const projectRows = db.prepare('SELECT * FROM projects').all()
  return {
    items: { raw: new Map(itemRows.map((row) => [row.uid, row])), norm: new Map(itemRows.map((row) => [row.uid, normalizeItem(row)])) },
    day_summaries: { raw: new Map(dayRows.map((row) => [row.uid, row])), norm: new Map(dayRows.map((row) => [row.uid, normalizeDaySummary(row)])) },
    projects: { raw: new Map(projectRows.map((row) => [row.id, row])), norm: new Map(projectRows.map((row) => [row.id, normalizeProject(row)])) },
  }
}

function makeStats() {
  const empty = () => ({ added: 0, updated: 0, deleted: 0, unchanged: 0, conflicts: 0 })
  return { items: empty(), day_summaries: empty(), projects: empty(), added: 0, updated: 0, deleted: 0, unchanged: 0, conflicts: 0 }
}

function addConflict(ctx, kind, uid, field, reason, { base = null, local = null, incoming = null } = {}) {
  ctx.conflicts.push({
    kind,
    uid: uid || null,
    field: field || null,
    reason,
    base: base === undefined ? null : base,
    local: local === undefined ? null : local,
    incoming: incoming === undefined ? null : incoming,
    resolution: ctx.policy || 'local',
  })
  ctx.stats[kind].conflicts += 1
  ctx.stats.conflicts += 1
}

function baseOverride(ctx, kind, key, mode) {
  if (ctx.policy === 'incoming') return
  if (!ctx.baseOverrides) ctx.baseOverrides = new Map()
  ctx.baseOverrides.set(`${kind}\u0000${key}`, mode)
}

/**
 * 被唯一槽位/UID 冲突挡住、没有真正应用的 B 记录不推进基线：
 * - omit：B 新记录，等 A 移除阻塞后重试；
 * - keep_old：B 更新记录，保留旧基线，等 A 移除阻塞后重试。
 */
function buildNextBase(base, incoming, overrides) {
  const next = {
    items: new Map([...incoming.items].map(([uid, record]) => [uid, { ...record }])),
    day_summaries: new Map([...incoming.day_summaries].map(([uid, record]) => [uid, { ...record }])),
    projects: new Map([...incoming.projects].map(([id, record]) => [id, { ...record }])),
  }
  if (!overrides) {
    return {
      items: [...next.items.values()],
      day_summaries: [...next.day_summaries.values()],
      projects: [...next.projects.values()],
    }
  }
  for (const [composite, mode] of overrides) {
    const [kind, key] = composite.split('\u0000')
    const map = next[kind]
    if (!map) continue
    if (mode === 'keep_old') {
      const previous = base[kind]?.get(key)
      if (previous) map.set(key, { ...previous })
      else map.delete(key)
    } else {
      map.delete(key)
    }
  }
  return {
    items: [...next.items.values()],
    day_summaries: [...next.day_summaries.values()],
    projects: [...next.projects.values()],
  }
}

function insertProject(db, project) {
  db.prepare('INSERT INTO projects (id, name, path, status, priority, note) VALUES (?, ?, ?, ?, ?, ?)').run(
    project.id, project.name, project.path, project.status, project.priority, project.note,
  )
}

function updateProject(db, project) {
  db.prepare('UPDATE projects SET name = ?, path = ?, status = ?, priority = ?, note = ? WHERE id = ?').run(
    project.name, project.path, project.status, project.priority, project.note, project.id,
  )
}

function insertItem(db, item) {
  db.prepare(`
    INSERT INTO items (uid, date, project_id, summary, detail, note, status, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))
  `).run(item.uid, item.date, item.project_id, item.summary, item.detail, item.note, item.status)
}

function updateItem(db, item) {
  db.prepare(`
    UPDATE items SET date = ?, project_id = ?, summary = ?, detail = ?, note = ?, status = ?,
      updated_at = datetime('now','localtime')
    WHERE uid = ?
  `).run(item.date, item.project_id, item.summary, item.detail, item.note, item.status, item.uid)
}

function mergeProjects(db, ctx, { base, incoming, current }) {
  for (const [id, inc] of incoming.projects) {
    const baseProject = base.projects.get(id) || null
    const cur = current.projects.norm.get(id) || null
    if (!baseProject) {
      if (!cur) {
        insertProject(db, inc)
        current.projects.norm.set(id, inc)
        ctx.stats.projects.added += 1
      } else if (recordsEqual(cur, inc)) {
        ctx.stats.projects.unchanged += 1
      } else {
        addConflict(ctx, 'projects', id, null, 'new_conflict', { local: cur, incoming: inc })
        baseOverride(ctx, 'projects', id, 'omit')
      }
      continue
    }
    if (recordsEqual(baseProject, inc)) {
      if (cur) ctx.stats.projects.unchanged += 1
      continue
    }
    if (!cur) {
      addConflict(ctx, 'projects', id, null, 'local_deleted_remote_changed', { base: baseProject, incoming: inc })
      continue
    }
    if (recordsEqual(cur, baseProject)) {
      updateProject(db, inc)
      current.projects.norm.set(id, inc)
      ctx.stats.projects.updated += 1
      continue
    }
    if (recordsEqual(cur, inc)) {
      ctx.stats.projects.unchanged += 1
      continue
    }
    const merged = { ...cur }
    let changed = false
    for (const field of PROJECT_FIELDS) {
      if (recordsEqual(inc[field], baseProject[field])) continue
      if (recordsEqual(cur[field], baseProject[field])) { merged[field] = inc[field]; changed = true; continue }
      if (recordsEqual(cur[field], inc[field])) continue
      addConflict(ctx, 'projects', id, field, 'both_modified', {
        base: baseProject[field], local: cur[field], incoming: inc[field],
      })
    }
    if (changed) {
      updateProject(db, merged)
      current.projects.norm.set(id, merged)
      ctx.stats.projects.updated += 1
    } else {
      ctx.stats.projects.unchanged += 1
    }
  }
}

function mergeItems(db, ctx, { base, incoming, current }) {
  const keys = new Set([...base.items.keys(), ...incoming.items.keys()])
  for (const uid of keys) {
    const baseItem = base.items.get(uid) || null
    const inc = incoming.items.get(uid) || null
    const cur = current.items.norm.get(uid) || null

    if (inc && !baseItem) {
      if (cur) {
        if (recordsEqual(cur, inc)) ctx.stats.items.unchanged += 1
        else {
          addConflict(ctx, 'items', uid, null, 'uid_collision', { local: cur, incoming: inc })
          baseOverride(ctx, 'items', uid, 'omit')
        }
      } else {
        insertItem(db, inc)
        current.items.norm.set(uid, inc)
        ctx.stats.items.added += 1
      }
      continue
    }

    if (inc && baseItem) {
      if (recordsEqual(inc, baseItem)) {
        ctx.stats.items.unchanged += 1
        continue
      }
      if (!cur) {
        addConflict(ctx, 'items', uid, null, 'local_deleted_remote_changed', { base: baseItem, incoming: inc })
        continue
      }
      if (recordsEqual(cur, baseItem)) {
        updateItem(db, inc)
        current.items.norm.set(uid, inc)
        ctx.stats.items.updated += 1
        continue
      }
      if (recordsEqual(cur, inc)) {
        ctx.stats.items.unchanged += 1
        continue
      }
      const merged = { ...cur }
      let changed = false
      for (const field of ITEM_FIELDS) {
        if (recordsEqual(inc[field], baseItem[field])) continue
        if (recordsEqual(cur[field], baseItem[field])) { merged[field] = inc[field]; changed = true; continue }
        if (recordsEqual(cur[field], inc[field])) continue
        addConflict(ctx, 'items', uid, field, 'both_modified', {
          base: baseItem[field], local: cur[field], incoming: inc[field],
        })
      }
      if (changed) {
        updateItem(db, merged)
        current.items.norm.set(uid, merged)
        ctx.stats.items.updated += 1
      } else {
        ctx.stats.items.unchanged += 1
      }
      continue
    }

    if (!inc && baseItem) {
      if (!cur) continue
      if (recordsEqual(cur, baseItem)) {
        db.prepare('DELETE FROM items WHERE uid = ?').run(uid)
        current.items.norm.delete(uid)
        ctx.stats.items.deleted += 1
      } else {
        addConflict(ctx, 'items', uid, null, 'local_modified_remote_deleted', { base: baseItem, local: cur })
      }
    }
  }
}

function daySlot(record, field) {
  return `${field}:${record[field]}|${record.workspace}`
}

function mergeDaySummaries(db, ctx, { base, incoming, current, bundle }) {
  const occupied = new Map()
  const finalB = []
  const fixed = []

  const occupy = (record, uid) => {
    const sourceKey = daySlot(record, 'source_date')
    const displayKey = daySlot(record, 'display_date')
    if (occupied.has(sourceKey) || occupied.has(displayKey)) return false
    occupied.set(sourceKey, uid)
    occupied.set(displayKey, uid)
    return true
  }

  // 本机独有：不在 base 里的当前记录；导入新记录同 uid 时报告冲突，保留本机。
  for (const [uid, cur] of current.day_summaries.norm) {
    if (base.day_summaries.has(uid)) continue
    fixed.push({ uid, record: cur })
    occupy(cur, uid)
    if (incoming.day_summaries.has(uid)) {
      const inc = incoming.day_summaries.get(uid)
      if (!recordsEqual(cur, inc)) {
        addConflict(ctx, 'day_summaries', uid, null, 'uid_collision', { local: cur, incoming: inc })
        baseOverride(ctx, 'day_summaries', uid, 'omit')
      }
    }
  }

  const dynamicUpdates = []
  const dynamicNews = []
  const keys = new Set([...base.day_summaries.keys(), ...incoming.day_summaries.keys()])
  for (const uid of keys) {
    const baseRec = base.day_summaries.get(uid) || null
    const inc = incoming.day_summaries.get(uid) || null
    const cur = current.day_summaries.norm.get(uid) || null
    const isAOnly = cur && !base.day_summaries.has(uid)
    if (isAOnly) continue

    if (!inc && baseRec) {
      if (!cur) continue
      if (recordsEqual(cur, baseRec)) continue
      fixed.push({ uid, record: cur })
      occupy(cur, uid)
      addConflict(ctx, 'day_summaries', uid, null, 'local_modified_remote_deleted', { base: baseRec, local: cur })
      continue
    }
    if (!inc) continue

    if (!baseRec) {
      if (cur) {
        // 理论上 isAOnly 已处理；保留兜底。
        continue
      }
      dynamicNews.push({ uid, incoming: inc })
      continue
    }

    if (recordsEqual(inc, baseRec)) {
      if (cur) {
        fixed.push({ uid, record: cur })
        occupy(cur, uid)
      }
      continue
    }

    if (inc.source_date !== baseRec.source_date || inc.workspace !== baseRec.workspace) {
      if (!cur) {
        addConflict(ctx, 'day_summaries', uid, null, 'identity_conflict', { base: baseRec, incoming: inc })
      } else {
        fixed.push({ uid, record: cur })
        occupy(cur, uid)
        addConflict(ctx, 'day_summaries', uid, null, 'identity_conflict', { base: baseRec, local: cur, incoming: inc })
      }
      continue
    }

    if (!cur) {
      addConflict(ctx, 'day_summaries', uid, null, 'local_deleted_remote_changed', { base: baseRec, incoming: inc })
      continue
    }
    if (recordsEqual(cur, baseRec)) {
      dynamicUpdates.push({ uid, incoming: inc, current: cur, base: baseRec })
      continue
    }
    if (recordsEqual(cur, inc)) {
      fixed.push({ uid, record: cur })
      occupy(cur, uid)
      continue
    }
    // 本机改过、导入方也改了：日报按整条记录处理，默认保留本机。
    fixed.push({ uid, record: cur })
    occupy(cur, uid)
    addConflict(ctx, 'day_summaries', uid, null, 'both_modified', { base: baseRec, local: cur, incoming: inc })
  }

  const conflictUnique = (uid, incoming, local, baseRec, overrideMode) => {
    addConflict(ctx, 'day_summaries', uid, 'display_date', 'unique_conflict', {
      base: baseRec, local, incoming,
    })
    if (overrideMode) baseOverride(ctx, 'day_summaries', uid, overrideMode)
  }

  for (const update of dynamicUpdates) {
    const sourceKey = daySlot(update.incoming, 'source_date')
    const displayKey = daySlot(update.incoming, 'display_date')
    if (!occupied.has(sourceKey) && !occupied.has(displayKey)) {
      occupied.set(sourceKey, update.uid)
      occupied.set(displayKey, update.uid)
      finalB.push(update.incoming)
      continue
    }
    // 与本机独有或其它导入记录撞槽：回退到本机当前值（base），保留本机，报告冲突；基线暂不推进，便于移除阻塞后重试。
    conflictUnique(update.uid, update.incoming, update.current, update.base, 'keep_old')
    const cur = update.current
    if (cur && !occupied.has(daySlot(cur, 'source_date')) && !occupied.has(daySlot(cur, 'display_date'))) {
      occupied.set(daySlot(cur, 'source_date'), update.uid)
      occupied.set(daySlot(cur, 'display_date'), update.uid)
      finalB.push(cur)
    }
  }

  for (const item of dynamicNews) {
    const sourceKey = daySlot(item.incoming, 'source_date')
    const displayKey = daySlot(item.incoming, 'display_date')
    if (occupied.has(sourceKey) || occupied.has(displayKey)) {
      const occupantUid = occupied.get(sourceKey) || occupied.get(displayKey)
      const localRecord = current.day_summaries.norm.get(occupantUid) || null
      conflictUnique(item.uid, item.incoming, localRecord, null, 'omit')
      continue
    }
    occupied.set(sourceKey, item.uid)
    occupied.set(displayKey, item.uid)
    finalB.push(item.incoming)
  }

  for (const item of fixed) {
    if (base.day_summaries.has(item.uid)) finalB.push(item.record)
  }

  const before = new Map(current.day_summaries.norm)
  for (const uid of base.day_summaries.keys()) db.prepare('DELETE FROM day_summaries WHERE uid = ?').run(uid)
  const insert = db.prepare(`
    INSERT INTO day_summaries (uid, source_date, display_date, workspace, summary, source_session_ids, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, datetime('now','localtime'))
  `)
  for (const record of finalB) {
    insert.run(record.uid, record.source_date, record.display_date, record.workspace, record.summary, JSON.stringify(record.source_session_ids))
  }

  for (const record of finalB) {
    const prior = before.get(record.uid)
    if (!prior) ctx.stats.day_summaries.added += 1
    else if (!recordsEqual(prior, record)) ctx.stats.day_summaries.updated += 1
    else ctx.stats.day_summaries.unchanged += 1
  }
  for (const uid of base.day_summaries.keys()) {
    if (!finalB.some((record) => record.uid === uid)) ctx.stats.day_summaries.deleted += 1
  }
}

function finishProjectDeletes(db, ctx, { base, incoming, current }) {
  for (const [id, baseProject] of base.projects) {
    if (incoming.projects.has(id)) continue
    const cur = current.projects.norm.get(id) || null
    if (!cur) continue
    if (!recordsEqual(cur, baseProject)) {
      addConflict(ctx, 'projects', id, null, 'local_modified_remote_deleted', { base: baseProject, local: cur })
      baseOverride(ctx, 'projects', id, 'keep_old')
      continue
    }
    const referenced = db.prepare('SELECT 1 AS found FROM items WHERE project_id = ? LIMIT 1').get(id)
    if (referenced) {
      addConflict(ctx, 'projects', id, null, 'project_referenced', { base: baseProject, local: cur })
      baseOverride(ctx, 'projects', id, 'keep_old')
      continue
    }
    db.prepare('DELETE FROM projects WHERE id = ?').run(id)
    current.projects.norm.delete(id)
    ctx.stats.projects.deleted += 1
  }
}

function mergeProjectsIncoming(db, ctx, { base, incoming, current }) {
  for (const [id, inc] of incoming.projects) {
    const baseProject = base.projects.get(id) || null
    const cur = current.projects.norm.get(id) || null
    if (!baseProject) {
      if (!cur) {
        insertProject(db, inc)
        current.projects.norm.set(id, inc)
        ctx.stats.projects.added += 1
      } else if (recordsEqual(cur, inc)) {
        ctx.stats.projects.unchanged += 1
      } else {
        addConflict(ctx, 'projects', id, null, 'new_conflict', { local: cur, incoming: inc })
        updateProject(db, inc)
        current.projects.norm.set(id, inc)
        ctx.stats.projects.updated += 1
      }
      continue
    }
    if (recordsEqual(baseProject, inc)) {
      if (cur) ctx.stats.projects.unchanged += 1
      continue
    }
    if (!cur) {
      addConflict(ctx, 'projects', id, null, 'local_deleted_remote_changed', { base: baseProject, incoming: inc })
      insertProject(db, inc)
      current.projects.norm.set(id, inc)
      ctx.stats.projects.added += 1
      continue
    }
    if (recordsEqual(cur, baseProject)) {
      updateProject(db, inc)
      current.projects.norm.set(id, inc)
      ctx.stats.projects.updated += 1
      continue
    }
    if (recordsEqual(cur, inc)) {
      ctx.stats.projects.unchanged += 1
      continue
    }
    const merged = { ...cur }
    let changed = false
    for (const field of PROJECT_FIELDS) {
      if (recordsEqual(inc[field], baseProject[field])) continue
      if (recordsEqual(cur[field], baseProject[field])) { merged[field] = inc[field]; changed = true; continue }
      if (recordsEqual(cur[field], inc[field])) continue
      addConflict(ctx, 'projects', id, field, 'both_modified', {
        base: baseProject[field], local: cur[field], incoming: inc[field],
      })
      merged[field] = inc[field]
      changed = true
    }
    if (changed) {
      updateProject(db, merged)
      current.projects.norm.set(id, merged)
      ctx.stats.projects.updated += 1
    } else {
      ctx.stats.projects.unchanged += 1
    }
  }
}

function finishProjectDeletesIncoming(db, ctx, { base, incoming, current }) {
  for (const [id, baseProject] of base.projects) {
    if (incoming.projects.has(id)) continue
    const cur = current.projects.norm.get(id) || null
    if (!cur) continue
    const modified = !recordsEqual(cur, baseProject)
    const referenced = Boolean(db.prepare('SELECT 1 AS found FROM items WHERE project_id = ? LIMIT 1').get(id))
    db.prepare('UPDATE items SET project_id = NULL WHERE project_id = ?').run(id)
    db.prepare('DELETE FROM projects WHERE id = ?').run(id)
    current.projects.norm.delete(id)
    ctx.stats.projects.deleted += 1
    if (modified) {
      addConflict(ctx, 'projects', id, null, 'local_modified_remote_deleted', { base: baseProject, local: cur })
    } else if (referenced) {
      addConflict(ctx, 'projects', id, null, 'project_referenced', { base: baseProject, local: cur })
    }
  }
}

function mergeItemsIncoming(db, ctx, { base, incoming, current }) {
  const keys = new Set([...base.items.keys(), ...incoming.items.keys()])
  for (const uid of keys) {
    const baseItem = base.items.get(uid) || null
    const inc = incoming.items.get(uid) || null
    const cur = current.items.norm.get(uid) || null

    if (inc && !baseItem) {
      if (!cur) {
        insertItem(db, inc)
        current.items.norm.set(uid, inc)
        ctx.stats.items.added += 1
      } else if (recordsEqual(cur, inc)) {
        ctx.stats.items.unchanged += 1
      } else {
        addConflict(ctx, 'items', uid, null, 'uid_collision', { local: cur, incoming: inc })
        updateItem(db, inc)
        current.items.norm.set(uid, inc)
        ctx.stats.items.updated += 1
      }
      continue
    }

    if (inc && baseItem) {
      if (recordsEqual(inc, baseItem)) {
        if (cur) ctx.stats.items.unchanged += 1
        continue
      }
      if (!cur) {
        addConflict(ctx, 'items', uid, null, 'local_deleted_remote_changed', { base: baseItem, incoming: inc })
        insertItem(db, inc)
        current.items.norm.set(uid, inc)
        ctx.stats.items.added += 1
        continue
      }
      if (recordsEqual(cur, baseItem)) {
        updateItem(db, inc)
        current.items.norm.set(uid, inc)
        ctx.stats.items.updated += 1
        continue
      }
      if (recordsEqual(cur, inc)) {
        ctx.stats.items.unchanged += 1
        continue
      }
      const merged = { ...cur }
      let changed = false
      for (const field of ITEM_FIELDS) {
        if (recordsEqual(inc[field], baseItem[field])) continue
        if (recordsEqual(cur[field], baseItem[field])) { merged[field] = inc[field]; changed = true; continue }
        if (recordsEqual(cur[field], inc[field])) continue
        addConflict(ctx, 'items', uid, field, 'both_modified', {
          base: baseItem[field], local: cur[field], incoming: inc[field],
        })
        merged[field] = inc[field]
        changed = true
      }
      if (changed) {
        updateItem(db, merged)
        current.items.norm.set(uid, merged)
        ctx.stats.items.updated += 1
      } else {
        ctx.stats.items.unchanged += 1
      }
      continue
    }

    if (!inc && baseItem) {
      if (!cur) continue
      if (recordsEqual(cur, baseItem)) {
        db.prepare('DELETE FROM items WHERE uid = ?').run(uid)
        current.items.norm.delete(uid)
        ctx.stats.items.deleted += 1
      } else {
        addConflict(ctx, 'items', uid, null, 'local_modified_remote_deleted', { base: baseItem, local: cur })
        db.prepare('DELETE FROM items WHERE uid = ?').run(uid)
        current.items.norm.delete(uid)
        ctx.stats.items.deleted += 1
      }
    }
  }
}

function mergeDaySummariesIncoming(db, ctx, { base, incoming, current }) {
  const occupied = new Map()
  const finalB = []
  const applied = []
  const droppedLocal = new Set()
  const sourceKey = (record) => daySlot(record, 'source_date')
  const displayKey = (record) => daySlot(record, 'display_date')
  const collides = (record) => occupied.has(sourceKey(record)) || occupied.has(displayKey(record))
  const occupy = (record, uid) => {
    occupied.set(sourceKey(record), uid)
    occupied.set(displayKey(record), uid)
  }
  const collisionBlocker = (record) => {
    const uid = occupied.get(sourceKey(record)) || occupied.get(displayKey(record))
    return finalB.find((entry) => entry.uid === uid) || current.day_summaries.norm.get(uid) || null
  }

  // 1. 需要采用导入方的记录：B 新增，或 B 修改了已有记录。
  for (const [uid, inc] of incoming.day_summaries) {
    const baseRec = base.day_summaries.get(uid) || null
    const cur = current.day_summaries.norm.get(uid) || null
    if (!baseRec) {
      applied.push({ uid, inc, baseRec: null, cur, reason: null })
      continue
    }
    if (recordsEqual(inc, baseRec)) continue
    let reason = null
    if (!cur) reason = 'local_deleted_remote_changed'
    else if (!recordsEqual(cur, baseRec) && !recordsEqual(cur, inc)) reason = 'both_modified'
    applied.push({ uid, inc, baseRec, cur, reason })
  }

  // 先占用导入记录，保证「采用导入」优先。
  for (const entry of applied) {
    if (collides(entry.inc)) {
      addConflict(ctx, 'day_summaries', entry.uid, 'display_date', 'unique_conflict', {
        base: entry.baseRec || null,
        local: entry.cur || null,
        incoming: entry.inc,
      })
      entry.skipped = true
      continue
    }
    occupy(entry.inc, entry.uid)
    finalB.push(entry.inc)
    if (entry.reason === 'local_deleted_remote_changed') {
      addConflict(ctx, 'day_summaries', entry.uid, null, 'local_deleted_remote_changed', { base: entry.baseRec, incoming: entry.inc })
    } else if (entry.reason === 'both_modified') {
      addConflict(ctx, 'day_summaries', entry.uid, null, 'both_modified', { base: entry.baseRec, local: entry.cur, incoming: entry.inc })
    }
  }

  // 2. B 未改的记录保留本机当前值（包括本机编辑）；若和导入记录撞槽，则采用导入并报告冲突。
  for (const [uid, cur] of current.day_summaries.norm) {
    if (!base.day_summaries.has(uid)) continue
    const baseRec = base.day_summaries.get(uid)
    const inc = incoming.day_summaries.get(uid) || null
    if (!inc) {
      if (!recordsEqual(cur, baseRec)) {
        addConflict(ctx, 'day_summaries', uid, null, 'local_modified_remote_deleted', { base: baseRec, local: cur })
      }
      continue
    }
    if (!recordsEqual(inc, baseRec)) continue
    if (collides(cur)) {
      addConflict(ctx, 'day_summaries', uid, 'display_date', 'unique_conflict', {
        base: baseRec, local: cur, incoming: collisionBlocker(cur),
      })
      continue
    }
    occupy(cur, uid)
    finalB.push(cur)
  }

  // 3. 本机独有记录：同 uid 让位给导入记录；撞槽时采用导入；其余保留。
  for (const [uid, cur] of current.day_summaries.norm) {
    if (base.day_summaries.has(uid)) continue
    const inc = incoming.day_summaries.get(uid) || null
    if (inc) {
      if (!recordsEqual(cur, inc)) {
        addConflict(ctx, 'day_summaries', uid, null, 'uid_collision', { local: cur, incoming: inc })
      }
      droppedLocal.add(uid)
      continue
    }
    if (collides(cur)) {
      addConflict(ctx, 'day_summaries', uid, 'display_date', 'unique_conflict', {
        base: null, local: cur, incoming: collisionBlocker(cur),
      })
      droppedLocal.add(uid)
      continue
    }
    occupy(cur, uid)
  }

  // 4. 删除本机 B 来源旧记录与让位的本机独有记录，再写入最终 B 来源记录。
  const beforeB = new Set([...current.day_summaries.norm.keys()].filter((uid) => base.day_summaries.has(uid)))
  for (const uid of base.day_summaries.keys()) db.prepare('DELETE FROM day_summaries WHERE uid = ?').run(uid)
  for (const uid of droppedLocal) db.prepare('DELETE FROM day_summaries WHERE uid = ?').run(uid)
  const insert = db.prepare(`
    INSERT INTO day_summaries (uid, source_date, display_date, workspace, summary, source_session_ids, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, datetime('now','localtime'))
  `)
  for (const record of finalB) {
    insert.run(record.uid, record.source_date, record.display_date, record.workspace, record.summary, JSON.stringify(record.source_session_ids))
  }
  const afterB = new Map(finalB.map((record) => [record.uid, record]))
  for (const [uid, record] of afterB) {
    if (!beforeB.has(uid)) ctx.stats.day_summaries.added += 1
    else if (!recordsEqual(current.day_summaries.norm.get(uid), record)) ctx.stats.day_summaries.updated += 1
    else ctx.stats.day_summaries.unchanged += 1
  }
  for (const uid of beforeB) {
    if (!afterB.has(uid)) ctx.stats.day_summaries.deleted += 1
  }
  // 采用导入时被让位的本机独有记录也计入删除，避免报告低估数据变化。
  ctx.stats.day_summaries.deleted += droppedLocal.size
}

function backupBeforeSync(db) {
  mkdirSync(BACKUP_DIR, { recursive: true })
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-')
  const target = join(BACKUP_DIR, `pre-sync-${stamp}-${randomUUID().slice(0, 8)}.db`)
  db.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`)
  return target
}

function finalizeStats(ctx) {
  const total = ctx.stats
  total.added = total.items.added + total.day_summaries.added + total.projects.added
  total.updated = total.items.updated + total.day_summaries.updated + total.projects.updated
  total.deleted = total.items.deleted + total.day_summaries.deleted + total.projects.deleted
  total.unchanged = total.items.unchanged + total.day_summaries.unchanged + total.projects.unchanged
  total.conflict_policy = ctx.policy || 'local'
}

export function importSnapshot(db, input, { dryRun = false, policy = 'local' } = {}) {
  if (!['local', 'incoming'].includes(policy)) throw new SyncError('conflict_policy 必须是 local 或 incoming')
  const bundle = validateBundle(input)
  const deviceId = ensureDeviceId(db)
  if (bundle.source_device === deviceId) throw new SyncError('不能导入本机自己导出的快照/数据库')
  ensureUids(db)

  const sourceRow = db.prepare('SELECT * FROM sync_sources WHERE source_device = ?').get(bundle.source_device)
  ensureUids(db)

  const base = readBase(sourceRow?.base_json)
  const incoming = indexRecords(bundle.records)
  const current = loadCurrent(db)
  const ctx = { conflicts: [], stats: makeStats(), baseOverrides: new Map(), policy }
  let backupPath = null
  if (!dryRun) backupPath = backupBeforeSync(db)

  db.exec('BEGIN IMMEDIATE')
  try {
    if (policy === 'incoming') {
      mergeProjectsIncoming(db, ctx, { base, incoming, current })
      mergeItemsIncoming(db, ctx, { base, incoming, current })
      mergeDaySummariesIncoming(db, ctx, { base, incoming, current })
      finishProjectDeletesIncoming(db, ctx, { base, incoming, current })
    } else {
      mergeProjects(db, ctx, { base, incoming, current })
      mergeItems(db, ctx, { base, incoming, current })
      mergeDaySummaries(db, ctx, { base, incoming, current, bundle })
      finishProjectDeletes(db, ctx, { base, incoming, current })
    }
    finalizeStats(ctx)

    if (dryRun) {
      db.exec('ROLLBACK')
      return {
        ok: true,
        dry_run: true,
        skipped: false,
        source_device: bundle.source_device,
        bundle_id: bundle.bundle_id,
        checksum: bundle.checksum,
        conflict_policy: policy,
        backup: null,
        stats: ctx.stats,
        conflicts: ctx.conflicts,
        base_updated: false,
      }
    }

    const importResult = db.prepare(`
      INSERT INTO sync_imports (source_device, bundle_id, bundle_hash, stats_json, conflicts_count)
      VALUES (?, ?, ?, ?, ?)
    `).run(bundle.source_device, bundle.bundle_id, bundle.checksum, JSON.stringify(ctx.stats), ctx.conflicts.length)
    const importId = Number(importResult.lastInsertRowid)
    const insertConflict = db.prepare(`
      INSERT INTO sync_conflicts (import_id, kind, uid, field, reason, base_value, local_value, incoming_value)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `)
    for (const conflict of ctx.conflicts) {
      insertConflict.run(
        importId,
        conflict.kind,
        conflict.uid,
        conflict.field,
        conflict.reason,
        JSON.stringify(conflict.base ?? null),
        JSON.stringify(conflict.local ?? null),
        JSON.stringify(conflict.incoming ?? null),
      )
    }
    const nextBase = buildNextBase(base, incoming, ctx.baseOverrides)
    db.prepare(`
      INSERT INTO sync_sources (source_device, last_bundle_id, last_bundle_hash, imported_at, base_json)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(source_device) DO UPDATE SET
        last_bundle_id = excluded.last_bundle_id,
        last_bundle_hash = excluded.last_bundle_hash,
        imported_at = excluded.imported_at,
        base_json = excluded.base_json
    `).run(bundle.source_device, bundle.bundle_id, bundle.checksum, localNow(), JSON.stringify(nextBase))
    db.exec('COMMIT')

    appendAudit({
      action: 'sync_import',
      source_device: bundle.source_device,
      bundle_id: bundle.bundle_id,
      stats: ctx.stats,
      conflicts: ctx.conflicts.length,
      dry_run: false,
    })
    return {
      ok: true,
      dry_run: false,
      skipped: false,
      import_id: importId,
      source_device: bundle.source_device,
      bundle_id: bundle.bundle_id,
      checksum: bundle.checksum,
      conflict_policy: policy,
      backup: backupPath,
      stats: ctx.stats,
      conflicts: ctx.conflicts,
      base_updated: true,
    }
  } catch (error) {
    try { db.exec('ROLLBACK') } catch {}
    if (error instanceof SyncError) throw error
    throw new SyncError(`合并失败（已回滚）: ${error.message}`, 500)
  }
}
