import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { openDb, initSchema, DB_PATH, BACKUP_DIR } from '../tools/db.mjs'
import { loadEnv } from '../tools/env.mjs'
import { ItemError } from '../tools/items-store.mjs'
import { HttpError } from './http/errors.mjs'
import { sendData, sendError } from './http/json.mjs'
import { serveStatic } from './http/static.mjs'
import { handleMetaRoutes } from './routes/meta.mjs'
import { handleItemRoutes } from './routes/items.mjs'
import { handleSessionRoutes } from './routes/sessions.mjs'
import { handleDaySummaryRoutes } from './routes/day-summaries.mjs'
import { handleSyncRoutes } from './routes/sync.mjs'
import { recoverSummaryJobs } from '../tools/summary/jobs.mjs'
import { ensureDeviceId } from '../tools/sync/store.mjs'
import { loadDatabaseBuffer } from '../tools/sync/load.mjs'

const PORT = Number(process.env.WORKBENCH_PORT || 8765)
const HOST = process.env.WORKBENCH_HOST || '127.0.0.1'
const STATIC_ROOT = fileURLToPath(new URL('./static/', import.meta.url))

loadEnv()
let db = openDb()
initSchema(db)
recoverSummaryJobs(db)
ensureDeviceId(db)

function replaceDb(buffer, filename = '') {
  return loadDatabaseBuffer({
    currentDb: db,
    buffer,
    dbPath: DB_PATH,
    backupDir: BACKUP_DIR,
    filename,
    reopenDb: () => {
      db = openDb()
      initSchema(db)
      recoverSummaryJobs(db)
      ensureDeviceId(db)
      return db
    },
  })
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`)
  const path = url.pathname

  try {
    if (handleMetaRoutes(req, res, path, db)) return
    if (path.startsWith('/api/sync') && await handleSyncRoutes(req, res, path, db, { replaceDb })) return
    if (path.startsWith('/api/day-summaries') && await handleDaySummaryRoutes(req, res, path, db, url)) return
    if (path.startsWith('/api/sessions') && await handleSessionRoutes(req, res, path, db)) return
    if (path.startsWith('/api/items') && await handleItemRoutes(req, res, url, path, db)) return
    if (path.startsWith('/api/')) {
      sendError(res, 404, 'unknown api endpoint')
      return
    }
    if (serveStatic(req, res, STATIC_ROOT, path)) return
    sendError(res, 404, 'not found')
  } catch (error) {
    const status = error instanceof ItemError || error instanceof HttpError ? error.status : Number(error.status) || 500
    sendError(res, status, error.message)
  }
})

server.listen(PORT, HOST, () => {
  console.log(`Workbench: http://${HOST}:${PORT}`)
  console.log('API: /api/items, /api/sessions/*; static: /static/*')
})

process.on('SIGINT', () => {
  server.close()
  db.close()
  process.exit(0)
})
