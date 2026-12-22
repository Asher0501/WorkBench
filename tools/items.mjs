#!/usr/bin/env node
/**
 * items.mjs — 事项 CRUD 命令（与 HTTP /api/items 共用 items-store）
 *
 *   node tools/items.mjs add --date YYYY-MM-DD --summary "..." [--detail ...] [--note ...] [--status 待办|进行中|已完成] [--project ID]
 *   node tools/items.mjs list [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--status ...] [--project ID] [--q ...]
 *   node tools/items.mjs show --id 1
 *   node tools/items.mjs update --id 1 [--date ...] [--summary ...] [--detail ...] [--note ...] [--status ...] [--project ID]
 *   node tools/items.mjs delete --id 1 --confirm
 */
import { openDb, initSchema, localDateString } from './db.mjs'
import { appendAudit, createItem, deleteItem, getItem, listItems, updateItem } from './items-store.mjs'

function parseArgs(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (!arg.startsWith('--')) {
      out._.push(arg)
      continue
    }
    const key = arg.slice(2)
    const next = argv[i + 1]
    if (next !== undefined && !next.startsWith('--')) {
      out[key] = next
      i += 1
    } else {
      out[key] = true
    }
  }
  return out
}

function pad(n) { return String(n).padStart(2, '0') }
function currentMonthBounds() {
  const now = new Date()
  const year = now.getFullYear()
  const month = now.getMonth() + 1
  const last = new Date(year, month, 0).getDate()
  return { from: `${year}-${pad(month)}-01`, to: `${year}-${pad(month)}-${pad(last)}` }
}

function fail(message) {
  console.error(JSON.stringify({ ok: false, error: message }, null, 2))
  process.exitCode = 1
}

const usage = `usage:
  node tools/items.mjs add --date YYYY-MM-DD --summary "..." [--detail ...] [--note ...] [--status 待办|进行中|已完成] [--project ID]
  node tools/items.mjs list [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--status ...] [--project ID] [--q ...]
  node tools/items.mjs show --id 1
  node tools/items.mjs update --id 1 [--date ...] [--summary ...] [--detail ...] [--note ...] [--status ...] [--project ID]
  node tools/items.mjs delete --id 1 --confirm
`

function main() {
  const argv = process.argv.slice(2)
  const command = argv[0]
  const args = parseArgs(argv.slice(1))
  if (!command || command === 'help' || args.help) {
    console.log(usage)
    return
  }

  const db = openDb()
  initSchema(db)
  try {
    if (command === 'add') {
      const item = createItem(db, {
        date: args.date,
        summary: args.summary,
        detail: args.detail,
        note: args.note,
        status: args.status,
        project_id: args.project || args.project_id,
      })
      appendAudit({ action: 'item_cli_add', item })
      console.log(JSON.stringify({ ok: true, item }, null, 2))
      return
    }

    if (command === 'list') {
      const bounds = currentMonthBounds()
      const items = listItems(db, {
        from: args.from === undefined ? bounds.from : args.from,
        to: args.to === undefined ? bounds.to : args.to,
        status: args.status,
        project: args.project || args.project_id,
        q: args.q,
      })
      console.log(JSON.stringify({ ok: true, count: items.length, items }, null, 2))
      return
    }

    if (command === 'show') {
      if (args.id === undefined) throw new Error('--id is required')
      console.log(JSON.stringify({ ok: true, item: getItem(db, args.id) }, null, 2))
      return
    }

    if (command === 'update') {
      if (args.id === undefined) throw new Error('--id is required')
      const item = updateItem(db, args.id, {
        date: args.date,
        summary: args.summary,
        detail: args.detail,
        note: args.note,
        status: args.status,
        project_id: args.project !== undefined ? args.project : args.project_id,
      })
      appendAudit({ action: 'item_cli_update', item })
      console.log(JSON.stringify({ ok: true, item }, null, 2))
      return
    }

    if (command === 'delete') {
      if (args.id === undefined) throw new Error('--id is required')
      if (!args.confirm) throw new Error('拒绝删除：请加 --confirm')
      const item = deleteItem(db, args.id)
      appendAudit({ action: 'item_cli_delete', item })
      console.log(JSON.stringify({ ok: true, deleted: item }, null, 2))
      return
    }

    throw new Error(`unknown command: ${command}`)
  } finally {
    db.close()
  }
}

try {
  main()
} catch (error) {
  fail(error.message)
}
