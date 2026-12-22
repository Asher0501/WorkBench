import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const dir = mkdtempSync(join(tmpdir(), 'wb-items-test-'))
process.env.WORKBENCH_DB = join(dir, 'test.db')
process.env.WORKBENCH_AUDIT_LOG = join(dir, 'audit.log')

const { openDb, initSchema } = await import('../tools/db.mjs')
const { createItem, listItems, updateItem, deleteItem, applyItemPlan } = await import('../tools/items-store.mjs')
const db = openDb()
initSchema(db)

test.after(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

test('items CRUD', () => {
  const a = createItem(db, { date: '2026-01-01', summary: 'A', status: '待办' })
  const b = createItem(db, { date: '2026-01-02', summary: 'B', detail: 'detail' })
  assert.equal(listItems(db).length, 2)

  const updated = updateItem(db, a.id, { status: '已完成', note: 'done' })
  assert.equal(updated.status, '已完成')
  assert.equal(updated.note, 'done')

  deleteItem(db, b.id)
  assert.deepEqual(listItems(db).map((item) => item.id), [a.id])
})

test('apply plan creates, updates and deletes in one transaction', () => {
  const a = createItem(db, { date: '2026-02-01', summary: '计划 A', status: '待办' })
  const b = createItem(db, { date: '2026-02-02', summary: '计划 B', status: '待办' })

  assert.throws(
    () => applyItemPlan(db, [{ op: 'delete', id: b.id }]),
    /显式确认/,
  )

  const result = applyItemPlan(db, [
    { op: 'create', item: { date: '2026-02-03', summary: '计划 C', status: '进行中' } },
    { op: 'update', id: a.id, patch: { status: '已完成', note: '已收口' } },
    { op: 'delete', id: b.id },
  ], { confirmDeletes: true })

  assert.equal(result.count, 3)
  const rows = listItems(db)
  assert.equal(rows.find((item) => item.summary === '计划 C')?.status, '进行中')
  assert.equal(rows.find((item) => item.id === a.id)?.note, '已收口')
  assert.equal(rows.some((item) => item.id === b.id), false)
})

test('apply plan rolls back the whole batch on failure', () => {
  const before = listItems(db).length
  assert.throws(
    () => applyItemPlan(db, [
      { op: 'create', item: { date: '2026-03-01', summary: '应回滚', status: '待办' } },
      { op: 'update', id: 999999, patch: { status: '已完成' } },
    ]),
    /事项不存在/,
  )
  assert.equal(listItems(db).length, before)
})
