import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const dir = mkdtempSync(join(tmpdir(), 'wb-http-test-'))
const port = 20000 + Math.floor(Math.random() * 20000)
const base = `http://127.0.0.1:${port}`
const serverPath = fileURLToPath(new URL('../app/serve.mjs', import.meta.url))
const child = spawn(process.execPath, [serverPath], {
  env: {
    ...process.env,
    WORKBENCH_DB: join(dir, 'test.db'),
    WORKBENCH_AUDIT_LOG: join(dir, 'audit.log'),
    WORKBENCH_ENV_FILE: join(dir, '.env'),
    WORKBENCH_PORT: String(port),
  },
  stdio: 'ignore',
  windowsHide: true,
})

async function waitForServer() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const response = await fetch(`${base}/api/health`)
      if (response.ok) return
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error('HTTP test server did not start')
}

test.before(waitForServer)

test.after(async () => {
  if (child.exitCode === null) {
    child.kill()
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 2000)
      child.once('exit', () => { clearTimeout(timer); resolve() })
    })
  }
  await new Promise((resolve) => setTimeout(resolve, 100))
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

test('serves page and static assets', async () => {
  const page = await fetch(`${base}/`)
  assert.equal(page.status, 200)
  assert.match(await page.text(), /static\/js\/app\.js/)
  assert.equal((await fetch(`${base}/static/css/app.css`)).status, 200)
  assert.equal((await fetch(`${base}/static/js/api.js`)).status, 200)
})

test('uses a consistent success envelope', async () => {
  const health = await (await fetch(`${base}/api/health`)).json()
  assert.equal(health.ok, true)
  assert.ok(health.data.time)
  const projects = await (await fetch(`${base}/api/projects`)).json()
  assert.equal(projects.ok, true)
  assert.ok(Array.isArray(projects.data.projects))
})

test('items CRUD endpoints', async () => {
  const createdResponse = await fetch(`${base}/api/items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date: '2026-12-01', summary: 'HTTP 测试事项', status: '待办' }),
  })
  assert.equal(createdResponse.status, 201)
  const created = await createdResponse.json()
  assert.equal(created.ok, true)
  const id = created.data.item.id

  const patched = await (await fetch(`${base}/api/items/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: '进行中' }),
  })).json()
  assert.equal(patched.data.item.status, '进行中')

  const rejected = await fetch(`${base}/api/items/${id}`, { method: 'DELETE' })
  assert.equal(rejected.status, 400)
  assert.equal((await rejected.json()).ok, false)

  const deleted = await fetch(`${base}/api/items/${id}?confirm=1`, { method: 'DELETE' })
  assert.equal(deleted.status, 200)
  assert.equal((await deleted.json()).ok, true)
})

test('apply-plan is transactional and uses the envelope', async () => {
  const created = await (await fetch(`${base}/api/items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date: '2026-12-02', summary: '待应用事项', status: '待办' }),
  })).json()
  const id = created.data.item.id

  const applied = await fetch(`${base}/api/items/apply-plan`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      operations: [
        { op: 'create', item: { date: '2026-12-03', summary: '计划新增', status: '待办' } },
        { op: 'update', id, patch: { status: '已完成' } },
      ],
      confirm_deletes: false,
    }),
  })
  const body = await applied.json()
  assert.equal(applied.status, 200)
  assert.equal(body.ok, true)
  assert.equal(body.data.count, 2)
})
