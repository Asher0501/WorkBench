import { openDb, initSchema, DB_PATH } from './db.mjs'

const db = openDb()
initSchema(db)
db.close()
console.log('initialized:', DB_PATH)
