#!/usr/bin/env node
/**
 * backup.mjs — WAL 安全地导出当前数据库快照（VACUUM INTO）。
 *   npm run backup
 *   npm run backup -- path/to/workbench.db
 */
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { openDb, initSchema, DB_PATH, BACKUP_DIR } from './db.mjs'

const db = openDb()
initSchema(db)
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-')
const target = resolve(process.argv[2] || join(BACKUP_DIR, `workbench-${stamp}.db`))
mkdirSync(resolve(target, '..'), { recursive: true })
const escaped = target.replaceAll("'", "''")
db.exec(`VACUUM INTO '${escaped}'`)
const counts = {
  items: db.prepare('SELECT count(*) AS n FROM items').get().n,
  day_summaries: db.prepare('SELECT count(*) AS n FROM day_summaries').get().n,
}
db.close()
console.log(JSON.stringify({ ok: true, db: DB_PATH, backup: target, counts }, null, 2))
