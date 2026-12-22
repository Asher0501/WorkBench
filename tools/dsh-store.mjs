import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import zlib from 'node:zlib'
import { loadEnvFile } from './dotenv.mjs'
import { dshRoot, envFilePath } from './paths.mjs'

// 允许 .env 配置 DSH_HOME；即使单独 import 本模块也能生效。
loadEnvFile(envFilePath())

export const DSH_ROOT = dshRoot()
export const WORKSPACE_FILE = join(DSH_ROOT, 'storages', 'workspace.json')
export const PROJCACHE_DIR = join(DSH_ROOT, 'storages', 'session_projcache', 'sessions')
export const SESSION_LOG_DIR = join(DSH_ROOT, 'sessions')

export function safeJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

export function safeStat(path) {
  try {
    return statSync(path)
  } catch {
    return null
  }
}

/** sessionId -> session.v4.jsonl.zstd 路径 */
export function listSessionLogPaths() {
  const paths = new Map()
  let workspaceDirs = []
  try {
    workspaceDirs = readdirSync(SESSION_LOG_DIR, { withFileTypes: true })
  } catch {
    return paths
  }
  for (const workspaceDir of workspaceDirs) {
    if (!workspaceDir.isDirectory()) continue
    let sessionDirs = []
    try {
      sessionDirs = readdirSync(join(SESSION_LOG_DIR, workspaceDir.name), { withFileTypes: true })
    } catch {
      continue
    }
    for (const sessionDir of sessionDirs) {
      if (!sessionDir.isDirectory() || !sessionDir.name.startsWith('session-')) continue
      paths.set(sessionDir.name, join(SESSION_LOG_DIR, workspaceDir.name, sessionDir.name, 'session.v4.jsonl.zstd'))
    }
  }
  return paths
}

export function readSessionLogEvents(sessionId) {
  const path = listSessionLogPaths().get(sessionId)
  if (!path) throw new Error(`找不到会话日志: ${sessionId}`)
  let raw
  try {
    raw = zlib.zstdDecompressSync(readFileSync(path))
  } catch (error) {
    throw new Error(`解压会话日志失败: ${sessionId} (${error.message})`)
  }
  return raw.toString('utf8').split('\n').filter(Boolean).map((line) => {
    try { return JSON.parse(line) } catch { return null }
  }).filter(Boolean)
}
