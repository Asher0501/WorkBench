#!/usr/bin/env node
/**
 * doctor.mjs — 检查本机运行条件；不打印密钥。
 *   npm run doctor
 */
import { existsSync } from 'node:fs'
import { openDb, initSchema, DB_PATH, WORKBENCH_ROOT } from './db.mjs'
import { loadEnv } from './env.mjs'
import { loadConfig } from './summary/config.mjs'
import { scanProjectSessions } from './sessions-store.mjs'
import { syncStatus } from './sync/store.mjs'
import { projectRoot } from './paths.mjs'
import { DSH_ROOT, WORKSPACE_FILE } from './dsh-store.mjs'

const checks = []
function add(level, label, detail) {
  checks.push({ level, label, detail })
}

const [major] = process.versions.node.split('.').map(Number)
add(major >= 24 ? 'ok' : 'fail', 'Node', `${process.versions.node}（需要 >=24，node:sqlite / zstd）`)
add('info', '仓库目录', WORKBENCH_ROOT)
add('info', '工作区根目录', `${projectRoot()}（会话扫描范围；用 WORKBENCH_PROJECT_ROOT 修改）`)
add('info', 'DB 路径', DB_PATH)

try {
  const db = openDb()
  initSchema(db)
  const counts = {
    items: db.prepare('SELECT count(*) AS n FROM items').get().n,
    day_summaries: db.prepare('SELECT count(*) AS n FROM day_summaries').get().n,
    checkpoints: db.prepare('SELECT count(*) AS n FROM session_day_checkpoints').get().n,
  }
  const sync = syncStatus(db)
  db.close()
  add('ok', 'DB', `可读写；items ${counts.items} / day_summaries ${counts.day_summaries} / checkpoints ${counts.checkpoints}`)
  add('info', '同步', `device ${sync.device_id || '—'}；来源 ${sync.sources.length}；最近导入 ${sync.last_import?.imported_at || '无'}；冲突 ${sync.last_import?.conflicts_count || 0}`)
} catch (error) {
  add('fail', 'DB', error.message)
}

loadEnv()
try {
  const config = loadConfig()
  add('ok', '总结配置', `${config.provider}；config 可读`)
  const keyName = config.api?.api_key_env || 'DEEPSEEK_API_KEY'
  if (config.provider === 'api') {
    add(process.env[keyName] ? 'ok' : 'warn', 'API Key', process.env[keyName] ? `${keyName} 已配置（不显示）` : `${keyName} 未配置；可写入 .env`)
  }
} catch (error) {
  add('warn', '总结配置', `${error.message}（可复制 config/summary.example.json 为 config/summary.json）`)
}

if (existsSync(DSH_ROOT) && existsSync(WORKSPACE_FILE)) {
  let sessions = []
  try { sessions = scanProjectSessions() } catch (error) { add('warn', 'DSH', error.message) }
  add('ok', 'DSH', `${DSH_ROOT}；可总结会话 ${sessions.length} 个`)
  if (!sessions.length) {
    add('warn', '会话', `当前没有可总结会话；工作区根目录 ${projectRoot()}（可用 WORKBENCH_PROJECT_ROOT 修改）；DB-only 模式仍可使用事项和每日总结`)
  }
} else {
  add('warn', 'DSH', `未找到 ${DSH_ROOT}/storages/workspace.json；会话不可用，但事项与每日总结仍可使用`)
  add('info', 'DSH 配置', '如需会话功能：安装 DSH，或设置 DSH_HOME / WORKBENCH_PROJECT_ROOT')}

const hasFail = checks.some((check) => check.level === 'fail')
for (const check of checks) {
  const tag = check.level === 'ok' ? 'OK  ' : check.level === 'warn' ? 'WARN' : check.level === 'fail' ? 'FAIL' : 'INFO'
  console.log(`${tag} ${check.label}: ${check.detail}`)
}
if (hasFail) {
  console.error('\n存在必需项失败；请先修复 FAIL 项。')
  process.exit(1)
}
console.log('\n检查完成；WARN 不代表不能启动。')
