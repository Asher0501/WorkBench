#!/usr/bin/env node
/**
 * sync:export — 导出本机全量快照（JSON）。
 *   npm run sync:export -- path/to/snapshot.json
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { openDb, initSchema } from './db.mjs'
import { exportSnapshot, syncStatus } from './sync/store.mjs'

const db = openDb()
initSchema(db)
try {
  const result = exportSnapshot(db)
  const target = resolve(process.argv[2] || `data/sync/snapshot-${new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-')}.json`)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, JSON.stringify(result.bundle, null, 2), 'utf8')
  const status = syncStatus(db)
  console.log(JSON.stringify({
    ok: true,
    bundle: target,
    device: status.device_id,
    counts: status.counts,
    checksum: result.bundle.checksum,
  }, null, 2))
} catch (error) {
  console.error(error.message)
  process.exit(1)
} finally {
  db.close()
}
