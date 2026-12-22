#!/usr/bin/env node
/** sync:status — 查看本机同步状态（不打印敏感内容）。 */
import { openDb, initSchema } from './db.mjs'
import { syncStatus } from './sync/store.mjs'

const db = openDb()
initSchema(db)
console.log(JSON.stringify(syncStatus(db), null, 2))
db.close()
