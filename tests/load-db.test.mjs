import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const dir = mkdtempSync(join(tmpdir(), 'wb-load-db-test-'))
process.env.WORKBENCH_BACKUP_DIR = join(dir, 'backups')
process.env.WORKBENCH_AUDIT_LOG = join(dir, 'audit.log')
process.env.WORKBENCH_ENV_FILE = join(dir, 'empty.env')

const { initSchema } = await import('../tools/db.mjs')
const { ensureDeviceId } = await import('../tools/sync/store.mjs')
const { loadDatabaseBuffer } = await import('../tools/sync/load.mjs')

test.after(() => {
  rmSync(dir, { recursive: true, force: true })
})

function makeDb(name) {
  const path = join(dir, name)
  const db = new DatabaseSync(path)
  initSchema(db)
  return { path, db }
}

test('load DB completely replaces current content, backs up old DB, and assigns a new device id', () => {
  const current = makeDb('current.db')
  current.db.prepare("INSERT INTO items (uid, date, summary, status) VALUES ('old-item', '2026-12-20', '旧事项', '待办')").run()
  const oldDevice = ensureDeviceId(current.db)

  const source = makeDb('source.db')
  source.db.prepare("INSERT INTO projects (id, name, status, priority) VALUES ('p9', '来源项目', 'active', 1)").run()
  source.db.prepare("INSERT INTO items (uid, date, project_id, summary, status) VALUES ('new-item', '2026-12-21', 'p9', '新事项', '进行中')").run()
  source.db.prepare("INSERT INTO day_summaries (uid, source_date, display_date, workspace, summary) VALUES ('new-day', '2026-12-21', '2026-12-21', 'p9', '新总结')").run()
  const sourceDevice = ensureDeviceId(source.db)
  source.db.close()
  const buffer = readFileSync(source.path)

  let loadedDb = null
  const result = loadDatabaseBuffer({
    currentDb: current.db,
    buffer,
    dbPath: current.path,
    backupDir: join(dir, 'backups'),
    filename: 'source.db',
    reopenDb: () => {
      loadedDb = new DatabaseSync(current.path)
      initSchema(loadedDb)
      return loadedDb
    },
  })
  loadedDb.close()

  assert.equal(result.ok, true)
  assert.equal(result.counts.items, 1)
  assert.equal(result.counts.day_summaries, 1)
  assert.equal(result.counts.projects, 1)
  assert.notEqual(result.device_id, oldDevice)
  assert.notEqual(result.device_id, sourceDevice)
  assert.ok(existsSync(result.backup))
  assert.equal(readdirSync(join(dir, 'backups')).some((name) => name.startsWith('pre-load-')), true)

  const reopened = new DatabaseSync(current.path)
  const old = reopened.prepare("SELECT count(*) AS n FROM items WHERE uid = 'old-item'").get().n
  const item = reopened.prepare("SELECT summary FROM items WHERE uid = 'new-item'").get()
  const day = reopened.prepare("SELECT summary FROM day_summaries WHERE uid = 'new-day'").get()
  const device = reopened.prepare("SELECT value FROM sync_meta WHERE key = 'device_id'").get().value
  reopened.close()
  assert.equal(old, 0)
  assert.equal(item.summary, '新事项')
  assert.equal(day.summary, '新总结')
  assert.equal(device, result.device_id)
})

test('invalid uploads are rejected and leave the current DB untouched', () => {
  const current = makeDb('current2.db')
  current.db.prepare("INSERT INTO items (uid, date, summary, status) VALUES ('keep', '2026-12-20', '保留', '待办')").run()
  assert.throws(
    () => loadDatabaseBuffer({
      currentDb: current.db,
      buffer: Buffer.from('not a sqlite file'),
      dbPath: current.path,
      backupDir: join(dir, 'backups'),
      reopenDb: () => new DatabaseSync(current.path),
    }),
    /SQLite/,
  )
  assert.equal(current.db.prepare("SELECT count(*) AS n FROM items WHERE uid = 'keep'").get().n, 1)
  current.db.close()
})
