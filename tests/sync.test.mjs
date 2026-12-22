import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const dir = mkdtempSync(join(tmpdir(), 'wb-sync-test-'))
process.env.WORKBENCH_BACKUP_DIR = join(dir, 'backups')
process.env.WORKBENCH_AUDIT_LOG = join(dir, 'audit.log')
process.env.WORKBENCH_ENV_FILE = join(dir, 'empty.env')
process.env.WORKBENCH_SUMMARY_CONFIG = join(dir, 'missing-summary.json')

const { initSchema } = await import('../tools/db.mjs')
const { exportSnapshot, importSnapshot, readBundleFromDbFile, syncStatus } = await import('../tools/sync/store.mjs')
const { validateBundle } = await import('../tools/sync/bundle.mjs')

const bDb = new DatabaseSync(join(dir, 'b.db'))
const aDb = new DatabaseSync(join(dir, 'a.db'))
initSchema(bDb)
initSchema(aDb)

test.after(() => {
  bDb.close()
  aDb.close()
  rmSync(dir, { recursive: true, force: true })
})

function project(db, id, name, extra = {}) {
  db.prepare('INSERT INTO projects (id, name, status, priority, note) VALUES (?, ?, ?, ?, ?)').run(
    id, name, extra.status || 'active', extra.priority ?? 3, extra.note ?? null,
  )
}
function item(db, record) {
  db.prepare('INSERT INTO items (uid, date, project_id, summary, detail, note, status) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    record.uid, record.date, record.project_id ?? null, record.summary, record.detail ?? null, record.note ?? null, record.status || '待办',
  )
}
function day(db, record) {
  db.prepare('INSERT INTO day_summaries (uid, source_date, display_date, workspace, summary, source_session_ids) VALUES (?, ?, ?, ?, ?, ?)').run(
    record.uid, record.source_date, record.display_date || record.source_date, record.workspace, record.summary, JSON.stringify(record.ids || []),
  )
}
function readItem(db, uid) {
  return db.prepare('SELECT date, project_id, summary, detail, note, status FROM items WHERE uid = ?').get(uid)
}
function readDay(db, uid) {
  return db.prepare('SELECT source_date, display_date, workspace, summary FROM day_summaries WHERE uid = ?').get(uid)
}
function bExport() {
  return exportSnapshot(bDb).bundle
}

test('snapshot export/import is generic (no roles), keeps local-only data, and is idempotent', () => {
  project(bDb, 'p1', '项目一')
  item(bDb, { uid: 'b-item-1', date: '2026-12-20', project_id: 'p1', summary: 'B 事项一', detail: 'B 详情', status: '进行中' })
  day(bDb, { uid: 'b-day-1', source_date: '2026-12-20', workspace: 'p1', summary: 'B 每日总结', ids: ['s-b'] })
  project(aDb, 'pa', 'A 私有项目')
  item(aDb, { uid: 'a-only-1', date: '2026-12-19', project_id: 'pa', summary: 'A 敏感事项' })
  day(aDb, { uid: 'a-only-day', source_date: '2026-12-19', workspace: 'pa', summary: 'A 私有总结' })

  const bundle = bExport()
  assert.equal(bundle.role, undefined)
  assert.equal(bundle.records.items.some((entry) => entry.uid === 'a-only-1'), false)
  validateBundle(bundle)

  const preview = importSnapshot(aDb, bundle, { dryRun: true })
  assert.equal(preview.dry_run, true)
  assert.equal(preview.conflicts.length, 0)
  assert.equal(aDb.prepare('SELECT count(*) AS n FROM items').get().n, 1)
  assert.equal(aDb.prepare('SELECT count(*) AS n FROM sync_sources').get().n, 0)

  const applied = importSnapshot(aDb, bundle)
  assert.equal(applied.stats.items.added, 1)
  assert.equal(applied.stats.day_summaries.added, 1)
  assert.equal(applied.stats.projects.added, 1)
  assert.equal(readItem(aDb, 'b-item-1').summary, 'B 事项一')
  assert.equal(readItem(aDb, 'a-only-1').summary, 'A 敏感事项')
  assert.equal(readDay(aDb, 'b-day-1').summary, 'B 每日总结')
  assert.equal(readDay(aDb, 'a-only-day').summary, 'A 私有总结')
  assert.ok(applied.backup)

  const again = importSnapshot(aDb, bundle)
  assert.equal(again.skipped, false)
  assert.equal(again.stats.added, 0)
  assert.equal(again.stats.updated, 0)
  assert.equal(again.stats.deleted, 0)
  assert.equal(again.conflicts.length, 0)
  assert.equal(aDb.prepare('SELECT count(*) AS n FROM sync_imports').get().n, 2)
})

test('B updates propagate to A; A-only records and A-protected edits survive', () => {
  bDb.prepare("UPDATE items SET detail = 'B 详情 v2' WHERE uid = 'b-item-1'").run()
  let applied = importSnapshot(aDb, bExport())
  assert.equal(applied.conflicts.length, 0)
  assert.equal(readItem(aDb, 'b-item-1').detail, 'B 详情 v2')
  assert.equal(readItem(aDb, 'a-only-1').summary, 'A 敏感事项')

  // A 编辑了 B 记录的 note；B 改 summary（不同字段）→ 自动合并。
  aDb.prepare("UPDATE items SET note = 'A 本地敏感备注' WHERE uid = 'b-item-1'").run()
  bDb.prepare("UPDATE items SET summary = 'B 事项一（改）' WHERE uid = 'b-item-1'").run()
  applied = importSnapshot(aDb, bExport())
  assert.equal(applied.conflicts.length, 0)
  assert.deepEqual({ ...readItem(aDb, 'b-item-1') }, {
    date: '2026-12-20', project_id: 'p1', summary: 'B 事项一（改）', detail: 'B 详情 v2', note: 'A 本地敏感备注', status: '进行中',
  })

  // 两边改同一字段 → 默认保护 A，报告冲突。
  aDb.prepare("UPDATE items SET note = 'A note 2' WHERE uid = 'b-item-1'").run()
  bDb.prepare("UPDATE items SET note = 'B note 2' WHERE uid = 'b-item-1'").run()
  applied = importSnapshot(aDb, bExport())
  assert.equal(readItem(aDb, 'b-item-1').note, 'A note 2')
  assert.equal(applied.conflicts.length, 1)
  assert.equal(applied.conflicts[0].kind, 'items')
  assert.equal(applied.conflicts[0].field, 'note')
  assert.equal(applied.conflicts[0].reason, 'both_modified')
  const status = syncStatus(aDb)
  assert.equal(status.last_conflicts.length, 1)
  assert.equal(status.last_conflicts[0].local, 'A note 2')
  assert.equal(status.last_conflicts[0].incoming, 'B note 2')
})

test('B deletions propagate when A untouched; A-only records are never deleted', () => {
  bDb.prepare("INSERT INTO items (uid, date, project_id, summary, status) VALUES ('b-item-delete', '2026-12-20', 'p1', '待删除', '待办')").run()
  importSnapshot(aDb, bExport())
  assert.ok(readItem(aDb, 'b-item-delete'))
  bDb.prepare("DELETE FROM items WHERE uid = 'b-item-delete'").run()
  const applied = importSnapshot(aDb, bExport())
  assert.equal(applied.stats.items.deleted, 1)
  assert.equal(readItem(aDb, 'b-item-delete'), undefined)
  assert.ok(readItem(aDb, 'a-only-1'))
  assert.ok(readItem(aDb, 'b-item-1'))
})

test('day summary slot conflicts keep A and are reported; new non-conflicting summaries import', () => {
  day(aDb, { uid: 'a-slot', source_date: '2026-12-22', workspace: 'p1', summary: 'A 占用 12-22' })
  day(bDb, { uid: 'b-slot', source_date: '2026-12-22', workspace: 'p1', summary: 'B 也想占 12-22' })
  day(bDb, { uid: 'b-day-free', source_date: '2026-12-23', workspace: 'p1', summary: 'B 12-23' })
  const applied = importSnapshot(aDb, bExport())
  assert.equal(readDay(aDb, 'a-slot').summary, 'A 占用 12-22')
  assert.equal(readDay(aDb, 'b-slot'), undefined)
  assert.equal(readDay(aDb, 'b-day-free').summary, 'B 12-23')
  const slotConflict = applied.conflicts.find((conflict) => conflict.uid === 'b-slot')
  assert.ok(slotConflict)
  assert.equal(slotConflict.reason, 'unique_conflict')
  assert.equal(slotConflict.incoming.summary, 'B 也想占 12-22')
  assert.equal(slotConflict.local.summary, 'A 占用 12-22')

  // 移除 A 的阻塞后，重新导入同一 B 快照：之前被跳过的 B 总结应能导入（重试）。
  aDb.prepare("DELETE FROM day_summaries WHERE uid = 'a-slot'").run()
  const retried = importSnapshot(aDb, bExport())
  assert.equal(retried.conflicts.length, 0)
  assert.equal(readDay(aDb, 'b-slot').summary, 'B 也想占 12-22')
})

test('B moves a day summary to a free display date; A-only slot blocks it and A is protected', () => {
  day(bDb, { uid: 'b-day-move', source_date: '2026-12-20', workspace: 'p2', summary: 'B 移动总结' })
  day(aDb, { uid: 'a-slot-p2', source_date: '2026-12-24', workspace: 'p2', summary: 'A 占 12-24' })
  importSnapshot(aDb, bExport())
  assert.equal(readDay(aDb, 'b-day-move').display_date, '2026-12-20')
  bDb.prepare("UPDATE day_summaries SET display_date = '2026-12-24' WHERE uid = 'b-day-move'").run()
  const applied = importSnapshot(aDb, bExport())
  assert.equal(readDay(aDb, 'b-day-move').display_date, '2026-12-20')
  assert.equal(readDay(aDb, 'a-slot-p2').summary, 'A 占 12-24')
  const conflict = applied.conflicts.find((entry) => entry.uid === 'b-day-move')
  assert.ok(conflict)
  assert.equal(conflict.reason, 'unique_conflict')

  // 移除 A 的阻塞后，重新导入：B 的展示日期移动应被应用。
  aDb.prepare("DELETE FROM day_summaries WHERE uid = 'a-slot-p2'").run()
  const retried = importSnapshot(aDb, bExport())
  assert.equal(retried.conflicts.length, 0)
  assert.equal(readDay(aDb, 'b-day-move').display_date, '2026-12-24')
})

test('projects follow B unless A-only, modified, or still referenced by A items', () => {
  project(bDb, 'p2', '项目二')
  let applied = importSnapshot(aDb, bExport())
  assert.equal(applied.stats.projects.added, 1)
  assert.ok(aDb.prepare("SELECT 1 AS found FROM projects WHERE id = 'p2'").get())
  assert.ok(aDb.prepare("SELECT 1 AS found FROM projects WHERE id = 'pa'").get())

  bDb.prepare("UPDATE projects SET name = '项目二（改）' WHERE id = 'p2'").run()
  applied = importSnapshot(aDb, bExport())
  assert.equal(aDb.prepare("SELECT name FROM projects WHERE id = 'p2'").get().name, '项目二（改）')

  item(aDb, { uid: 'a-ref-p2', date: '2026-12-25', project_id: 'p2', summary: 'A 引用 p2' })
  bDb.prepare("DELETE FROM projects WHERE id = 'p2'").run()
  applied = importSnapshot(aDb, bExport())
  assert.ok(aDb.prepare("SELECT 1 AS found FROM projects WHERE id = 'p2'").get())
  assert.ok(applied.conflicts.some((conflict) => conflict.uid === 'p2' && conflict.reason === 'project_referenced'))

  aDb.prepare("DELETE FROM items WHERE uid = 'a-ref-p2'").run()
  applied = importSnapshot(aDb, bExport())
  assert.equal(applied.conflicts.length, 0)
  assert.equal(aDb.prepare("SELECT 1 AS found FROM projects WHERE id = 'p2'").get(), undefined)
})

test('checksum validation, self-import guard and raw DB loading work', () => {
  const own = exportSnapshot(aDb).bundle
  assert.throws(() => importSnapshot(aDb, own), /自己/)
  const bad = { ...bExport(), checksum: 'bad' }
  assert.throws(() => validateBundle(bad), /checksum/)
  const fromDb = readBundleFromDbFile(join(dir, 'b.db'))
  assert.equal(fromDb.source_device, exportSnapshot(bDb).bundle.source_device)
  assert.ok(fromDb.records.items.some((entry) => entry.uid === 'b-item-1'))
})

test('conflict policy incoming overwrites local conflicts and evicts blocking local-only day summaries', () => {
  const a2 = new DatabaseSync(join(dir, 'a2.db'))
  const b2 = new DatabaseSync(join(dir, 'b2.db'))
  initSchema(a2)
  initSchema(b2)
  try {
    project(b2, 'p2', '共享项目')
    item(b2, { uid: 'x-item', date: '2026-12-20', project_id: 'p2', summary: '原始', note: '原始备注' })
    day(b2, { uid: 'x-day-base', source_date: '2026-12-20', workspace: 'p2', summary: '基础总结' })
    importSnapshot(a2, exportSnapshot(b2).bundle)

    // 本机修改 + 本机独有数据；导入方也修改并新增同槽位总结。
    a2.prepare("UPDATE items SET note = '本机备注' WHERE uid = 'x-item'").run()
    item(a2, { uid: 'a-local', date: '2026-12-21', summary: '本机独有' })
    day(a2, { uid: 'a-local-day', source_date: '2026-12-21', workspace: 'p2', summary: '本机占槽总结' })
    b2.prepare("UPDATE items SET note = '导入备注' WHERE uid = 'x-item'").run()
    day(b2, { uid: 'x-day-new', source_date: '2026-12-21', workspace: 'p2', summary: '导入新总结' })
    const incoming = exportSnapshot(b2).bundle

    const preview = importSnapshot(a2, incoming, { dryRun: true, policy: 'incoming' })
    assert.equal(preview.conflict_policy, 'incoming')
    assert.equal(preview.conflicts.every((conflict) => conflict.resolution === 'incoming'), true)
    assert.equal(a2.prepare("SELECT note FROM items WHERE uid = 'x-item'").get().note, '本机备注')

    const applied = importSnapshot(a2, incoming, { policy: 'incoming' })
    assert.equal(a2.prepare("SELECT note FROM items WHERE uid = 'x-item'").get().note, '导入备注')
    assert.equal(a2.prepare("SELECT summary FROM items WHERE uid = 'a-local'").get().summary, '本机独有')
    assert.equal(a2.prepare("SELECT count(*) AS n FROM day_summaries WHERE uid = 'a-local-day'").get().n, 0)
    assert.equal(a2.prepare("SELECT summary FROM day_summaries WHERE uid = 'x-day-new'").get().summary, '导入新总结')
    assert.equal(applied.stats.items.updated, 1)
    assert.ok(applied.conflicts.some((conflict) => conflict.uid === 'x-item' && conflict.reason === 'both_modified' && conflict.resolution === 'incoming'))
    assert.ok(applied.conflicts.some((conflict) => conflict.uid === 'a-local-day' && conflict.reason === 'unique_conflict' && conflict.resolution === 'incoming'))
  } finally {
    a2.close()
    b2.close()
  }
})
