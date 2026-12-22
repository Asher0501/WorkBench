import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'

const root = mkdtempSync(join(tmpdir(), 'wb-migration-test-'))
const backupDir = join(root, 'backups')
const legacyDbPath = join(root, 'legacy.db')
const freshDbPath = join(root, 'fresh.db')

process.env.WORKBENCH_DB = legacyDbPath
process.env.WORKBENCH_BACKUP_DIR = backupDir
process.env.WORKBENCH_AUDIT_LOG = join(root, 'audit.log')

const old = new DatabaseSync(legacyDbPath)
old.exec(`
  CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT, status TEXT NOT NULL DEFAULT 'active', priority INTEGER DEFAULT 3, note TEXT);
  CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL, project_id TEXT, summary TEXT NOT NULL, detail TEXT, note TEXT, status TEXT NOT NULL DEFAULT '待办', created_at TEXT, updated_at TEXT);
  CREATE TABLE days (date TEXT PRIMARY KEY, project_id TEXT, main_task TEXT NOT NULL, status TEXT NOT NULL DEFAULT '进行中', time_spent TEXT, summary TEXT, next_steps TEXT, session_ids TEXT, tags TEXT, created_at TEXT, updated_at TEXT);
  CREATE TABLE results (id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL, project_id TEXT, metric TEXT NOT NULL, value TEXT, unit TEXT, protocol TEXT, evidence_path TEXT, note TEXT);
  CREATE TABLE session_summaries (session_id TEXT PRIMARY KEY, last_seq INTEGER NOT NULL DEFAULT 0, last_time INTEGER, message_count INTEGER NOT NULL DEFAULT 0, summary TEXT, updated_at TEXT);
  CREATE TABLE session_day_summaries (session_id TEXT NOT NULL, date TEXT NOT NULL, last_seq INTEGER NOT NULL DEFAULT 0, last_time INTEGER, message_count INTEGER NOT NULL DEFAULT 0, summary TEXT, updated_at TEXT, PRIMARY KEY (session_id, date));
`)
old.prepare('INSERT INTO projects (id, name, path) VALUES (?, ?, ?)').run('project-a', 'Project A', 'C:/project')
old.prepare("INSERT INTO items (date, project_id, summary, status) VALUES (?, ?, ?, ?)").run('2026-12-14', 'project-a', '保留的事项', '已完成')
old.prepare('INSERT INTO days (date, project_id, main_task) VALUES (?, ?, ?)').run('2026-12-13', 'project-a', '旧的一天')
old.prepare('INSERT INTO results (date, project_id, metric, value) VALUES (?, ?, ?, ?)').run('2026-12-13', 'project-a', 'fps', '60')
old.prepare("INSERT INTO session_summaries (session_id, last_seq, last_time, message_count, summary) VALUES ('session-old', 99, 1, 10, '旧累计总结')").run()
old.prepare("INSERT INTO session_day_summaries (session_id, date, last_seq, last_time, message_count, summary) VALUES ('session-old', '2026-12-13', 99, 1, 10, '旧日总结')").run()
old.close()

const { openDb, initSchema } = await import('../tools/db.mjs')

test.after(() => rmSync(root, { recursive: true, force: true }))

test('legacy DB migrates checkpoints, archives legacy tables, and preserves items', () => {
  const db = openDb(legacyDbPath)
  initSchema(db)

  assert.equal(db.prepare('SELECT summary FROM items WHERE date = ?').get('2026-12-14').summary, '保留的事项')
  const checkpoint = db.prepare('SELECT * FROM session_day_checkpoints WHERE session_id = ?').get('session-old')
  assert.equal(checkpoint.date, '2026-12-13')
  assert.equal(checkpoint.last_seq, 99)
  assert.equal(checkpoint.message_count, 10)
  assert.equal(checkpoint.summary, undefined)

  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name)
  for (const name of ['days', 'results', 'session_summaries', 'session_day_summaries']) {
    assert.equal(tables.includes(name), false, `${name} 应已归档并删除`)
  }
  for (const name of ['items', 'projects', 'day_summaries', 'session_date_cache', 'session_day_checkpoints', 'schema_migrations']) {
    assert.equal(tables.includes(name), true, `${name} 应存在`)
  }

  const migrations = db.prepare('SELECT id, name FROM schema_migrations ORDER BY id').all()
  assert.deepEqual(migrations.map((row) => row.id), [1, 2, 3, 4, 5])

  const backups = readdirSync(backupDir).filter((name) => name.startsWith('legacy-tables-'))
  assert.equal(backups.length, 1)
  const archived = JSON.parse(readFileSync(join(backupDir, backups[0]), 'utf8'))
  assert.equal(archived.tables.days.length, 1)
  assert.equal(archived.tables.results.length, 1)
  assert.equal(archived.tables.session_day_summaries[0].summary, '旧日总结')
  assert.equal(archived.tables.session_summaries[0].summary, '旧累计总结')

  initSchema(db)
  assert.equal(db.prepare('SELECT count(*) AS n FROM schema_migrations').get().n, 5)
  assert.equal(readdirSync(backupDir).filter((name) => name.startsWith('legacy-tables-')).length, 1)
  db.close()
})

test('fresh DB starts from migrations with core tables only', () => {
  const db = openDb(freshDbPath)
  initSchema(db)
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name)
  assert.equal(tables.includes('schema_migrations'), true)
  assert.equal(tables.includes('session_day_checkpoints'), true)
  assert.equal(tables.includes('summary_jobs'), true)
  assert.equal(tables.includes('days'), false)
  assert.equal(tables.includes('session_summaries'), false)
  assert.deepEqual(db.prepare('SELECT id FROM schema_migrations ORDER BY id').all().map((row) => row.id), [1, 2, 3, 4, 5])
  assert.equal(tables.includes('sync_sources'), true)
  assert.equal(tables.includes('sync_conflicts'), true)
  assert.equal(db.prepare('SELECT count(*) AS n FROM items WHERE uid IS NULL').get().n, 0)
  assert.equal(db.prepare('SELECT count(*) AS n FROM day_summaries WHERE uid IS NULL').get().n, 0)
  db.close()
})
