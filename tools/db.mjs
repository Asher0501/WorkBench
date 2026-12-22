import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnvFile } from './dotenv.mjs'
import { workbenchRoot, dataDir, backupsDir, dbPath, envFilePath } from './paths.mjs'

// 在读取任何路径类 env 之前先加载 .env；shell 显式传入的值优先。
loadEnvFile(envFilePath())

export const WORKBENCH_ROOT = workbenchRoot
export const DB_PATH = dbPath()
const BACKUP_DIR = backupsDir()
export { BACKUP_DIR, dataDir }

export const CORE_SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  priority INTEGER DEFAULT 3,
  note TEXT
);

CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  project_id TEXT REFERENCES projects(id),
  summary TEXT NOT NULL,
  detail TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT '待办',
  created_at TEXT DEFAULT (datetime('now','localtime')),
  updated_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS session_check (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_checked_at TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS session_day_checkpoints (
  session_id TEXT NOT NULL,
  date TEXT NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0,
  last_time INTEGER,
  message_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT,
  PRIMARY KEY (session_id, date)
);

CREATE TABLE IF NOT EXISTS day_summaries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_date TEXT NOT NULL,
  display_date TEXT NOT NULL,
  workspace TEXT NOT NULL,
  summary TEXT NOT NULL,
  source_session_ids TEXT NOT NULL DEFAULT '[]',
  created_at TEXT DEFAULT (datetime('now','localtime')),
  updated_at TEXT DEFAULT (datetime('now','localtime')),
  UNIQUE (source_date, workspace)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_day_summaries_display_workspace
  ON day_summaries (display_date, workspace);

CREATE TABLE IF NOT EXISTS session_date_cache (
  session_id TEXT PRIMARY KEY,
  mtime_ms INTEGER NOT NULL,
  size INTEGER NOT NULL,
  dates TEXT NOT NULL,
  updated_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_items_date ON items(date);
CREATE INDEX IF NOT EXISTS idx_items_status ON items(status);
CREATE TABLE IF NOT EXISTS summary_jobs (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  session_ids TEXT NOT NULL,
  dates TEXT NOT NULL DEFAULT '[]',
  mode TEXT NOT NULL DEFAULT 'incremental',
  progress_current INTEGER NOT NULL DEFAULT 0,
  progress_total INTEGER NOT NULL DEFAULT 0,
  result TEXT,
  error TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  updated_at TEXT
);
`

export const SCHEMA = CORE_SCHEMA

/** 历史表：迁移时先归档到 data/backups，再删除。 */
const LEGACY_TABLES = [
  'evidence',
  'issues',
  'results',
  'todos',
  'days',
  'ledger_items',
  'schedule',
  'sessions',
  'session_summaries',
  'session_day_summaries',
]

function tableExists(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name))
}

function archiveLegacyTables(db) {
  const existing = LEGACY_TABLES.filter((name) => tableExists(db, name))
  if (!existing.length) return null
  const tables = {}
  for (const name of existing) {
    tables[name] = db.prepare(`SELECT * FROM "${name}"`).all()
  }
  mkdirSync(BACKUP_DIR, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const path = join(BACKUP_DIR, `legacy-tables-${stamp}.json`)
  writeFileSync(path, JSON.stringify({
    created_at: new Date().toISOString(),
    note: '旧表归档；迁移完成后旧表已从主库删除，数据仍可从此文件恢复',
    tables,
  }, null, 2), 'utf8')
  for (const name of existing) db.exec(`DROP TABLE "${name}"`)
  return { path, tables: Object.fromEntries(existing.map((name) => [name, tables[name].length])) }
}

const MIGRATIONS = [
  {
    id: 1,
    name: 'core-schema',
    up(db) {
      db.exec(CORE_SCHEMA)
    },
  },
  {
    id: 2,
    name: 'copy-session-day-checkpoints',
    up(db) {
      if (!tableExists(db, 'session_day_summaries')) return
      db.exec(`
        INSERT OR IGNORE INTO session_day_checkpoints
          (session_id, date, last_seq, last_time, message_count, updated_at)
        SELECT session_id, date, last_seq, last_time, message_count, updated_at
        FROM session_day_summaries
      `)
    },
  },
  {
    id: 3,
    name: 'archive-legacy-tables',
    up(db) {
      archiveLegacyTables(db)
    },
  },
  {
    id: 4,
    name: 'summary-jobs',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS summary_jobs (
          id TEXT PRIMARY KEY,
          status TEXT NOT NULL,
          session_ids TEXT NOT NULL,
          dates TEXT NOT NULL DEFAULT '[]',
          mode TEXT NOT NULL DEFAULT 'incremental',
          progress_current INTEGER NOT NULL DEFAULT 0,
          progress_total INTEGER NOT NULL DEFAULT 0,
          result TEXT,
          error TEXT,
          created_at TEXT DEFAULT (datetime('now','localtime')),
          updated_at TEXT
        )
      `)
    },
  },
  {
    id: 5,
    name: 'sync',
    up(db) {
      const itemColumns = db.prepare('PRAGMA table_info(items)').all().map((row) => row.name)
      if (!itemColumns.includes('uid')) db.exec('ALTER TABLE items ADD COLUMN uid TEXT')
      const dayColumns = db.prepare('PRAGMA table_info(day_summaries)').all().map((row) => row.name)
      if (!dayColumns.includes('uid')) db.exec('ALTER TABLE day_summaries ADD COLUMN uid TEXT')
      for (const row of db.prepare('SELECT id FROM items WHERE uid IS NULL OR uid = ?').all('')) {
        db.prepare('UPDATE items SET uid = ? WHERE id = ?').run(randomUUID(), row.id)
      }
      for (const row of db.prepare('SELECT id FROM day_summaries WHERE uid IS NULL OR uid = ?').all('')) {
        db.prepare('UPDATE day_summaries SET uid = ? WHERE id = ?').run(randomUUID(), row.id)
      }
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_items_uid ON items(uid);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_day_summaries_uid ON day_summaries(uid);
        CREATE TABLE IF NOT EXISTS sync_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sync_sources (
          source_device TEXT PRIMARY KEY,
          last_bundle_id TEXT,
          last_bundle_hash TEXT,
          imported_at TEXT,
          base_json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sync_imports (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          source_device TEXT NOT NULL,
          bundle_id TEXT,
          bundle_hash TEXT,
          imported_at TEXT DEFAULT (datetime('now','localtime')),
          stats_json TEXT,
          conflicts_count INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS sync_conflicts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          import_id INTEGER,
          kind TEXT NOT NULL,
          uid TEXT,
          field TEXT,
          reason TEXT,
          base_value TEXT,
          local_value TEXT,
          incoming_value TEXT,
          created_at TEXT DEFAULT (datetime('now','localtime'))
        );
      `)
    },
  },
]

export function openDb(path = DB_PATH) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA foreign_keys = ON')
  return db
}

/**
 * 逐条执行未应用的 schema 迁移。
 * - 新库：创建核心表
 * - 旧库：复制 checkpoint、归档并删除旧表
 * - 每次迁移在事务里执行，失败回滚
 */
export function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT DEFAULT (datetime('now','localtime'))
    )
  `)
  const applied = new Set(db.prepare('SELECT id FROM schema_migrations').all().map((row) => Number(row.id)))
  for (const migration of MIGRATIONS) {
    if (applied.has(migration.id)) continue
    db.exec('BEGIN IMMEDIATE')
    try {
      migration.up(db)
      db.prepare('INSERT INTO schema_migrations (id, name) VALUES (?, ?)').run(migration.id, migration.name)
      db.exec('COMMIT')
    } catch (error) {
      try { db.exec('ROLLBACK') } catch {}
      throw error
    }
  }
}

export function parseJson(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback
  try {
    return JSON.parse(value)
  } catch {
    return fallback
  }
}

export function toJson(value) {
  return JSON.stringify(value ?? [])
}

export function localDateString(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function weekStartString(dateStr) {
  const d = new Date(`${dateStr}T00:00:00`)
  const offset = (d.getDay() + 6) % 7 // Monday = 0
  d.setDate(d.getDate() - offset)
  return localDateString(d)
}

export function isoWeekKey(dateStr) {
  const d = new Date(`${dateStr}T00:00:00`)
  const target = new Date(d.valueOf())
  const dayNr = (d.getDay() + 6) % 7
  target.setDate(target.getDate() - dayNr + 3)
  const firstThursday = new Date(target.getFullYear(), 0, 4)
  const diff = target - firstThursday
  const week = 1 + Math.round(diff / 604800000)
  return `${target.getFullYear()}-W${String(week).padStart(2, '0')}`
}
