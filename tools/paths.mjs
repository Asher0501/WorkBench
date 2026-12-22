import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'

/** 纯路径工具，不依赖 db/env，避免在加载 .env 前形成循环。 */
export const workbenchRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))
export const dataDir = join(workbenchRoot, 'data')

function fromRoot(value, fallback) {
  if (!value) return fallback
  return resolve(workbenchRoot, value)
}

export function backupsDir() {
  return fromRoot(process.env.WORKBENCH_BACKUP_DIR, join(dataDir, 'backups'))
}

export function summaryConfigPath() {
  return fromRoot(process.env.WORKBENCH_SUMMARY_CONFIG, join(workbenchRoot, 'config', 'summary.json'))
}

export function summaryExamplePath() {
  return join(workbenchRoot, 'config', 'summary.example.json')
}

/** 工作区根目录：会话扫描只看这个目录下的项目。默认是 Workbench 同级的 `workspace`。 */
export function projectRoot() {
  return fromRoot(process.env.WORKBENCH_PROJECT_ROOT, join(workbenchRoot, '..', 'workspace'))
}

export function dshRoot() {
  if (process.env.DSH_HOME) return fromRoot(process.env.DSH_HOME, '')
  return join(process.env.USERPROFILE || process.env.HOME || '', '.dsh')
}

export function dbPath() {
  return fromRoot(process.env.WORKBENCH_DB, join(dataDir, 'workbench.db'))
}

export function auditLogPath() {
  return fromRoot(process.env.WORKBENCH_AUDIT_LOG, join(dataDir, 'audit.log'))
}

export function envFilePath() {
  return fromRoot(process.env.WORKBENCH_ENV_FILE, join(workbenchRoot, '.env'))
}

export function envDir() {
  return dirname(envFilePath())
}
