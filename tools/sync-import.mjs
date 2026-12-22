#!/usr/bin/env node
/**
 * sync:import — 从另一个 Workbench 数据库（.db）或 JSON 快照加载并合并。
 *   npm run sync:import -- path/to/other.db --dry-run
 *   npm run sync:import -- path/to/other.db
 *   npm run sync:import -- path/to/snapshot.json --prefer-incoming
 *
 * 服务运行时请通过页面「同步」导入；CLI 会在检测到服务运行时拒绝。
 */
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { openDb, initSchema } from './db.mjs'
import { importSnapshot, readBundleFromDbFile } from './sync/store.mjs'

const args = process.argv.slice(2)
const file = args.find((arg) => !arg.startsWith('--'))
const dryRun = args.includes('--dry-run')
const policy = args.includes('--prefer-incoming') || args.includes('--conflict-policy=incoming') ? 'incoming' : 'local'
if (!file) {
  console.error('用法: npm run sync:import -- <other.db|snapshot.json> [--dry-run] [--prefer-incoming]')
  process.exit(1)
}
const source = resolve(file)
if (!existsSync(source)) {
  console.error(`找不到来源文件: ${source}`)
  process.exit(1)
}

const port = process.env.WORKBENCH_PORT || 8765
try {
  const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(700) })
  if (response.ok) {
    console.error(`服务正在 ${port} 端口运行；请通过页面「同步」导入，或先停服务再执行 CLI 导入。`)
    process.exit(1)
  }
} catch {}

const db = openDb()
initSchema(db)
try {
  const header = readFileSync(source).subarray(0, 16).toString('utf8')
  const bundle = header === 'SQLite format 3\u0000'
    ? readBundleFromDbFile(source)
    : JSON.parse(readFileSync(source, 'utf8').replace(/^\uFEFF/, ''))
  const result = importSnapshot(db, bundle, { dryRun, policy })
  console.log(JSON.stringify(result, null, 2))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  db.close()
}
