import { workbenchRoot } from './paths.mjs'
import { loadEnvFile } from './dotenv.mjs'
import { join } from 'node:path'

export const ENV_PATH = process.env.WORKBENCH_ENV_FILE || join(workbenchRoot, '.env')

/**
 * 读取本地 .env（KEY=VALUE），只补充进程里尚未存在的变量。
 * 每次调用都重新读，方便改完 .env 后直接重试，不必重启服务。
 * 路径类变量（DSH_HOME / WORKBENCH_DB / ...）由 db.mjs 在模块加载前先读取一次。
 */
export function loadEnv() {
  return loadEnvFile(ENV_PATH)
}

export function envFilePath() {
  return ENV_PATH
}
