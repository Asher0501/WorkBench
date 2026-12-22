#!/usr/bin/env node
/**
 * migrate_items.mjs — 历史脚本：把旧的 days/results/issues/evidence/todos 折叠成 items
 *
 * 旧表现已由 schema migration 归档到 data/backups/legacy-tables-*.json 并删除；
 * 只有在一个尚未迁移的旧库上才可运行（不会触发自动迁移）。
 *   node tools/migrate_items.mjs           # items 非空时拒绝
 *   node tools/migrate_items.mjs --force   # 清空 items 后重新迁移
 */
import { openDb, parseJson } from './db.mjs'
import { appendAudit } from './items-store.mjs'

const force = process.argv.includes('--force')
const db = openDb()
const hasLegacyTables = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'days'").get())
if (!hasLegacyTables) {
  console.log(JSON.stringify({
    ok: true,
    skipped: true,
    message: '旧表已归档并删除；无需再迁移。旧数据见 data/backups/legacy-tables-*.json，事项已在 items 中。',
  }, null, 2))
  db.close()
  process.exit(0)
}

const existing = db.prepare('SELECT COUNT(*) AS count FROM items').get().count
if (existing > 0 && !force) {
  console.error(JSON.stringify({ ok: false, error: `items 已有 ${existing} 条，拒绝重复迁移；需要重建请加 --force` }, null, 2))
  process.exit(1)
}

const dayStatusMap = {
  待排期: '待办',
  进行中: '进行中',
  待验收: '进行中',
  阻塞: '进行中',
  已完成: '已完成',
  已归档: '已完成',
}
const todoStatusMap = {
  待办: '待办',
  进行中: '进行中',
  已完成: '已完成',
  已取消: '已完成',
}

const insertDayItem = db.prepare(`
  INSERT INTO items (date, project_id, summary, detail, note, status, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`)
const insertTodoItem = db.prepare(`
  INSERT INTO items (date, project_id, summary, detail, note, status)
  VALUES (?, ?, ?, ?, ?, ?)
`)

const days = db.prepare('SELECT * FROM days ORDER BY date').all()
const todos = db.prepare('SELECT * FROM todos ORDER BY date, id').all()

db.exec('BEGIN')
try {
  if (force) db.exec('DELETE FROM items')
  let inserted = 0

  for (const day of days) {
    const results = db.prepare('SELECT * FROM results WHERE date = ? ORDER BY id').all(day.date)
    const issues = db.prepare('SELECT * FROM issues WHERE date = ? ORDER BY id').all(day.date)
    const evidence = db.prepare('SELECT * FROM evidence WHERE date = ? ORDER BY id').all(day.date)
    const nextSteps = parseJson(day.next_steps, [])
    const tags = parseJson(day.tags, [])

    const detailParts = []
    if (day.summary) detailParts.push(day.summary)
    for (const result of results) {
      const value = [result.value, result.unit].filter(Boolean).join(' ')
      const protocol = result.protocol ? `（${result.protocol}）` : ''
      const evidencePath = result.evidence_path ? `\n证据：${result.evidence_path}` : ''
      detailParts.push(`[结果] ${result.metric}${value ? `：${value}` : ''}${protocol}${evidencePath}`)
    }
    for (const issue of issues) {
      const cause = issue.cause ? `\n原因：${issue.cause}` : ''
      const action = issue.action ? `\n处理：${issue.action}` : ''
      detailParts.push(`[问题] ${issue.symptom}（${issue.status}）${cause}${action}`)
    }
    for (const file of evidence) {
      const note = file.note ? `（${file.note}）` : ''
      detailParts.push(`[证据] ${file.path}${note}`)
    }

    const noteParts = []
    if (nextSteps.length) noteParts.push(`下一步：${nextSteps.join('；')}`)
    if (tags.length) noteParts.push(`标签：${tags.join('、')}`)

    insertDayItem.run(
      day.date,
      day.project_id,
      day.main_task,
      detailParts.length ? detailParts.join('\n\n') : null,
      noteParts.length ? noteParts.join('\n') : null,
      dayStatusMap[day.status] || '进行中',
      day.created_at || null,
      day.updated_at || null,
    )
    inserted += 1
  }

  for (const todo of todos) {
    const detail = todo.deliverable ? `产出：${todo.deliverable}` : null
    const noteParts = []
    if (todo.note) noteParts.push(todo.note)
    if (todo.due) noteParts.push(`截止：${todo.due}`)
    if (todo.status === '已取消') noteParts.push('（原状态：已取消）')
    insertTodoItem.run(
      todo.date,
      todo.project_id,
      todo.task,
      detail,
      noteParts.length ? noteParts.join('\n') : null,
      todoStatusMap[todo.status] || '待办',
    )
    inserted += 1
  }

  db.exec('COMMIT')
  appendAudit({ action: 'items_migrated', inserted, force })
  console.log(JSON.stringify({
    ok: true,
    inserted,
    days: days.length,
    todos: todos.length,
    note: '旧表保留未删除；items 是新的前端事实源',
  }, null, 2))
} catch (error) {
  db.exec('ROLLBACK')
  console.error(JSON.stringify({ ok: false, error: error.message }, null, 2))
  process.exitCode = 1
} finally {
  db.close()
}
