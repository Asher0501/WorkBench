#!/usr/bin/env node
/**
 * restore.mjs — 用备份文件替换当前数据库；必须先停服务。
 *   npm run restore -- path/to/workbench-xxxx.db
 *
 * 恢复前会把当前 DB 另存一份到 data/backups/pre-restore-*.db。
 */
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { join, resolve } from 'node:path'
import { openDb, initSchema, DB_PATH, BACKUP_DIR } from './db.mjs'

const source = process.argv[2] ? resolve(process.argv[2]) : ''
if (!source || !existsSync(source)) {
  console.error('用法: npm run restore -- <backup.db>')
  process.exit(1)
}

const port = process.env.WORKBENCH_PORT || 8765
try {
  const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(800) })
  if (response.ok) {
    console.error(`服务正在 ${port} 端口运行；请先停止服务（Ctrl+C 或 npm run stop），再恢复 DB。`)
    process.exit(1)
  }
} catch {}

// 先验证备份是可读的 SQLite
try {
  const check = new DatabaseSync(source, { readOnly: true })
  const quick = check.prepare('PRAGMA quick_check').get()
  check.close()
  if (!quick || Object.values(quick)[0] !== 'ok') throw new Error('quick_check 未通过')
} catch (error) {
  console.error(`备份文件不可用: ${error.message}`)
  process.exit(1)
}

mkdirSync(resolve(BACKUP_DIR), { recursive: true })
if (existsSync(DB_PATH)) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-')
  const current = join(BACKUP_DIR, `pre-restore-${stamp}.db`)
  try {
    const db = new DatabaseSync(DB_PATH)
    db.exec(`VACUUM INTO '${current.replaceAll("'", "''")}'`)
    db.close()
    console.log(`当前 DB 已备份到 ${current}`)
  } catch (error) {
    console.warn(`当前 DB 备份失败（继续恢复）: ${error.message}`)
  }
}

copyFileSync(source, DB_PATH)
for (const suffix of ['-wal', '-shm']) {
  try { rmSync(DB_PATH + suffix, { force: true }) } catch {}
}

const db = openDb()
initSchema(db)
const counts = {
  items: db.prepare('SELECT count(*) AS n FROM items').get().n,
  day_summaries: db.prepare('SELECT count(*) AS n FROM day_summaries').get().n,
}
db.close()
console.log(JSON.stringify({ ok: true, restored_from: source, db: DB_PATH, counts }, null, 2))
