import { readdirSync } from 'node:fs'
import { basename, join, relative, resolve, sep } from 'node:path'
import { projectRoot, envFilePath } from './paths.mjs'
import { loadEnvFile } from './dotenv.mjs'
import { PROJCACHE_DIR, WORKSPACE_FILE, listSessionLogPaths, safeJson, safeStat } from './dsh-store.mjs'

loadEnvFile(envFilePath())
const PROJECT_ROOT = projectRoot()

function isProjectPath(value) {
  if (typeof value !== 'string' || !value.trim()) return false
  const path = resolve(value)
  const root = PROJECT_ROOT.toLowerCase()
  const normalized = path.toLowerCase()
  return normalized === root || normalized.startsWith(root + sep)
}

function toIso(ms) {
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null
}

function buildSessionLogTimes() {
  const map = new Map()
  for (const [sessionId, path] of listSessionLogPaths()) {
    const stat = safeStat(path)
    if (stat) map.set(sessionId, stat.mtimeMs)
  }
  return map
}

function projectIdOf(cwd, workspacePath) {
  const base = cwd || workspacePath
  if (!isProjectPath(base)) return null
  const rel = relative(PROJECT_ROOT, resolve(base))
  if (!rel || rel === '') return null
  return rel.split(sep)[0] || null
}

/** 工作区根目录名，用于会话默认分组名（无 project 子目录时的 fallback）。 */
function rootLabel() {
  return basename(PROJECT_ROOT) || 'workspace'
}

/**
 * 扫描 DSH 会话元数据；只返回配置的工作区根目录下的会话；归档会话隐藏。
 */
export function scanProjectSessions() {
  const workspaceRegistry = safeJson(WORKSPACE_FILE) || {}
  const archived = new Set(workspaceRegistry.global?.archivedSessionIds || [])
  const workspaces = workspaceRegistry.tables?.workspaces || {}
  const projectWorkspaces = new Map()
  for (const workspace of Object.values(workspaces)) {
    if (!workspace || !isProjectPath(workspace.path)) continue
    projectWorkspaces.set(workspace.path, workspace)
  }

  const sessionWorkspace = new Map()
  for (const workspace of projectWorkspaces.values()) {
    for (const sessionId of workspace.sessionIds || []) {
      sessionWorkspace.set(sessionId, workspace)
    }
  }

  const projcacheSessions = new Map()
  let files = []
  try {
    files = readdirSync(PROJCACHE_DIR, { withFileTypes: true })
  } catch {
    files = []
  }
  for (const file of files) {
    if (!file.isFile() || !file.name.endsWith('.json')) continue
    const sessionId = file.name.slice(0, -'.json'.length)
    if (!sessionId.startsWith('session-')) continue
    const cachePath = join(PROJCACHE_DIR, file.name)
    const cache = safeJson(cachePath)
    const cwd = cache?.record?.identity?.cwd
    if (!isProjectPath(cwd) && !sessionWorkspace.has(sessionId)) continue
    projcacheSessions.set(sessionId, { cache, cachePath })
  }

  const allIds = new Set([...sessionWorkspace.keys(), ...projcacheSessions.keys()])
  const logTimes = buildSessionLogTimes()
  const sessions = []

  for (const sessionId of allIds) {
    if (archived.has(sessionId)) continue
    const workspace = sessionWorkspace.get(sessionId) || null
    const cached = projcacheSessions.get(sessionId) || null
    const cache = cached?.cache || null
    const rows = cache?.record?.rows || {}
    const cwd = cache?.record?.identity?.cwd || workspace?.path || null
    if (!isProjectPath(cwd)) continue

    const title = rows.title?.val
      || rows.titleInput?.val?.first?.text
      || workspace?.title
      || sessionId
    const createdAt = Number(cache?.record?.identity?.createdAt) || 0
    const lastMessageAt = Number(rows.timeContext?.val?.lastMessageTime) || 0
    const lastPromptAt = Number(rows.sessionListMetadata?.val?.lastPromptAt) || 0
    const cacheMtime = cached ? (safeStat(cached.cachePath)?.mtimeMs || 0) : 0
    const logMtime = logTimes.get(sessionId) || 0
    const updatedMs = Math.max(createdAt, lastMessageAt, lastPromptAt, cacheMtime, logMtime)
    if (!updatedMs) continue

    const turns = Number(rows.sessionStats?.val?.turns) || 0
    const steps = Number(rows.sessionStats?.val?.steps) || 0
    const seq = Number(rows.turnBoundary?.val?.seq) || 0
    const model = rows.modelSelection?.val?.lastUsed?.model || null
    const kind = cache ? 'projcache' : 'session-file'

    sessions.push({
      id: sessionId,
      title: String(title).replace(/\s+/g, ' ').trim().slice(0, 200),
      cwd,
      workspace: workspace?.title || (projectIdOf(cwd, workspace?.path) || rootLabel()),
      project_id: projectIdOf(cwd, workspace?.path),
      archived: false,
      kind,
      model,
      turns,
      steps,
      seq,
      created_at: toIso(createdAt),
      last_message_at: toIso(lastMessageAt),
      last_prompt_at: toIso(lastPromptAt),
      updated_at: toIso(updatedMs),
      updated_ms: updatedMs,
    })
  }

  sessions.sort((a, b) => b.updated_ms - a.updated_ms)
  return sessions
}

export function checkProjectSessions(db, { mark = true } = {}) {
  const row = db.prepare('SELECT last_checked_at FROM session_check WHERE id = 1').get()
  const previous = row?.last_checked_at || null
  const previousMs = previous ? Date.parse(previous) : NaN
  const checkedAt = new Date().toISOString()
  const sessions = scanProjectSessions().map((session) => ({
    ...session,
    has_update: !Number.isFinite(previousMs) || session.updated_ms > previousMs,
  })).map(({ updated_ms, ...session }) => session)

  if (mark) {
    db.prepare(`
      INSERT INTO session_check (id, last_checked_at, updated_at)
      VALUES (1, ?, datetime('now','localtime'))
      ON CONFLICT(id) DO UPDATE SET
        last_checked_at = excluded.last_checked_at,
        updated_at = datetime('now','localtime')
    `).run(checkedAt)
  }

  return {
    checked_at: checkedAt,
    previous_checked_at: previous,
    project_root: PROJECT_ROOT,
    project_root_label: rootLabel(),
    total: sessions.length,
    updated: sessions.filter((session) => session.has_update).length,
    sessions,
  }
}
