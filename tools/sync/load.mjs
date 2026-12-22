import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { initSchema } from '../db.mjs'
import { appendAudit } from '../items-store.mjs'
import { SyncError } from './bundle.mjs'
import { ensureUids } from './store.mjs'

/**
 * 加载 DB：完全采用上传的 DB（事项/项目/每日总结/同步基线等），
 * 保留当前运行环境的数据库文件路径，并生成本机新的 device_id。
 * 调用方负责当前 DB 连接与 dbPath 一致；加载期间必须没有其他写入。
 */
export function loadDatabaseBuffer({ currentDb, buffer, dbPath, backupDir, reopenDb, filename = '' }) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new SyncError('数据库文件为空')
  if (buffer.subarray(0, 16).toString('utf8') !== 'SQLite format 3\u0000') throw new SyncError('所选文件不是有效 SQLite 数据库')
  if (typeof reopenDb !== 'function') throw new SyncError('加载 DB 需要有效的重开回调', 500)

  const workDir = mkdtempSync(join(tmpdir(), 'wb-load-db-'))
  const stagedPath = join(workDir, 'staged.db')
  let staged
  let backup = null
  try {
    writeFileSync(stagedPath, buffer)
    try {
      staged = new DatabaseSync(stagedPath)
      const quick = staged.prepare('PRAGMA quick_check').get()
      if (!quick || Object.values(quick)[0] !== 'ok') throw new Error('quick_check 未通过')
      const tables = new Set(staged.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name))
      for (const name of ['items', 'day_summaries', 'projects']) {
        if (!tables.has(name)) throw new Error(`缺少 ${name} 表，不是 Workbench DB 或版本过旧`)
      }
      initSchema(staged)
      ensureUids(staged)
      const deviceId = `device-${randomUUID()}`
      staged.prepare("INSERT INTO sync_meta (key, value) VALUES ('device_id', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(deviceId)
      staged.prepare("DELETE FROM sync_meta WHERE key = 'role'").run()
      try { staged.exec('PRAGMA wal_checkpoint(TRUNCATE)') } catch {}
      const counts = {
        items: staged.prepare('SELECT count(*) AS n FROM items').get().n,
        day_summaries: staged.prepare('SELECT count(*) AS n FROM day_summaries').get().n,
        projects: staged.prepare('SELECT count(*) AS n FROM projects').get().n,
      }
      staged.close()
      staged = null
      for (const suffix of ['-wal', '-shm']) {
        try { rmSync(stagedPath + suffix, { force: true }) } catch {}
      }

      mkdirSync(backupDir, { recursive: true })
      const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-')
      backup = join(backupDir, `pre-load-${stamp}-${randomUUID().slice(0, 8)}.db`)
      currentDb.exec(`VACUUM INTO '${backup.replaceAll("'", "''")}'`)

      currentDb.close()
      try {
        copyFileSync(stagedPath, dbPath)
        for (const suffix of ['-wal', '-shm']) {
          try { rmSync(dbPath + suffix, { force: true }) } catch {}
        }
        const reopened = reopenDb()
        if (reopened) initSchema(reopened)
      } catch (error) {
        // 尝试用自动备份恢复原 DB。
        try {
          if (existsSync(backup)) copyFileSync(backup, dbPath)
          for (const suffix of ['-wal', '-shm']) {
            try { rmSync(dbPath + suffix, { force: true }) } catch {}
          }
          reopenDb()
        } catch {}
        throw new SyncError(`加载 DB 失败，已尝试恢复原数据库: ${error.message}`, 500)
      }

      appendAudit({ action: 'db_load', counts, backup, device_id: deviceId, filename: filename || undefined })
      return { ok: true, loaded: true, counts, device_id: deviceId, backup, filename: filename || null }
    } catch (error) {
      if (error instanceof SyncError) throw error
      throw new SyncError(`加载 DB 失败: ${error.message}`)
    }
  } finally {
    try { staged?.close() } catch {}
    try { rmSync(workDir, { recursive: true, force: true }) } catch {}
  }
}
