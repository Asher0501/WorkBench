import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import zlib from 'node:zlib'

const root = mkdtempSync(join(tmpdir(), 'wb-summary-flow-'))
const dshRoot = join(root, 'dsh')
const projectRoot = join(root, 'project')
const promptLog = join(root, 'engine-prompts.jsonl')
const fakeEngine = join(root, 'fake-engine.mjs')
const configPath = join(root, 'summary.json')
const envFile = join(root, 'empty.env')
const auditLog = join(root, 'audit.log')
const dbPath = join(root, 'test.db')

mkdirSync(join(projectRoot, 'synth-a'), { recursive: true })
mkdirSync(join(dshRoot, 'storages'), { recursive: true })
writeFileSync(envFile, '', 'utf8')
writeFileSync(configPath, JSON.stringify({
  provider: 'cli',
  system: 'test system',
  context: 'test context',
  plan_prompt: 'test plan prompt',
  day_prompt: 'test day prompt',
  max_sessions: 5,
  max_chars_per_day: 2000,
  max_total_chars: 20000,
  max_dates_per_call: 3,
  cli: { command: 'node', args: [fakeEngine], timeout_ms: 30000 },
  api: {
    base_url: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    api_key_env: 'DEEPSEEK_API_KEY',
    timeout_ms: 30000,
    max_tokens: 8192,
    json_mode: true,
  },
}), 'utf8')
writeFileSync(fakeEngine, `
import fs from 'node:fs'
let input = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => { input += chunk })
process.stdin.on('end', () => {
  const isPlan = input.includes('[日期规则]')
  fs.appendFileSync(${JSON.stringify(promptLog)}, JSON.stringify({ kind: isPlan ? 'plan' : 'day', input }) + '\\n')
  if (isPlan) {
    const base = { project_id: 'synth-a', detail: '', note: '', status: '待办' }
    console.log(JSON.stringify({
      summary: '测试提案',
      operations: [
        { op: 'create', item: { ...base, date: '2026-12-16', summary: '展示日期改到 12-16 的事项' }, reason: 'test', source_sessions: ['session-synth-a1'] },
        { op: 'create', item: { ...base, date: '2026-12-14', summary: '原始日期 12-14 的事项' }, reason: 'test', source_sessions: ['session-synth-a1'] },
        { op: 'create', item: { ...base, date: '2026-12-17', summary: '不应出现的 12-17 事项' }, reason: 'test', source_sessions: ['session-synth-a1'] },
      ],
    }))
    return
  }
  const days = []
  for (const block of input.split('### 日期 ').slice(1)) {
    const date = block.slice(0, 10)
    const workspaces = [...block.matchAll(/#### 工作区 ([^\\n]+)/g)].map((match) => match[1].trim())
    days.push({ date, workspaces: [...new Set(workspaces)].map((workspace) => ({ workspace, summary: 'SUMMARY ' + date + ' / ' + workspace })) })
  }
  console.log(JSON.stringify({ days }))
})
`, 'utf8')

process.env.DSH_HOME = dshRoot
process.env.WORKBENCH_PROJECT_ROOT = projectRoot
process.env.WORKBENCH_DB = dbPath
process.env.WORKBENCH_AUDIT_LOG = auditLog
process.env.WORKBENCH_ENV_FILE = envFile
process.env.WORKBENCH_SUMMARY_CONFIG = configPath

const localMs = (month, day, hour = 10) => new Date(2026, month - 1, day, hour, 0, 0).getTime()

function sessionEvents(sessionId, label) {
  const day14 = localMs(12, 14)
  const day15 = localMs(12, 15)
  const events = []
  let seq = 1
  events.push({ type: 'user/message', seq: seq++, time: day14, data: { content: [
    { type: 'text', text: `真实需求 ${label} 12-14` },
    { type: 'text', text: '<system-reminder>\nINJECTED_SECRET workspace rules\n</system-reminder>' },
  ] } })
  events.push({ type: 'assistant/message', seq: seq++, time: day14 + 60000, data: { message: { content: [{ type: 'text', text: `完成 ${label} 12-14` }] } } })
  if (label === 'a1') {
    events.push({ type: 'user/message', seq: seq++, time: day15, data: { content: [{ type: 'text', text: '真实需求 a1 12-15' }] } })
    events.push({ type: 'assistant/message', seq: seq++, time: day15 + 60000, data: { message: { content: [{ type: 'text', text: '完成 a1 12-15' }] } } })
  }
  return events
}

function writeSession(sessionId, label) {
  const dir = join(dshRoot, 'sessions', '--synth-a--', sessionId)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(sessionEvents(sessionId, label).map((e) => JSON.stringify(e)).join('\n'), 'utf8')))
}

writeSession('session-synth-a1', 'a1')
writeSession('session-synth-a2', 'a2')
writeFileSync(join(dshRoot, 'storages', 'workspace.json'), JSON.stringify({
  global: { archivedSessionIds: [] },
  tables: { workspaces: { wa: { path: join(projectRoot, 'synth-a'), title: 'synth-a', sessionIds: ['session-synth-a1', 'session-synth-a2'] } } },
}), 'utf8')

const { openDb, initSchema } = await import('../tools/db.mjs')
const { summarizeSessions, planSessions } = await import('../tools/session-summarizer.mjs')
const { listSummaryDates, updateDaySummary } = await import('../tools/summary/day-summaries.mjs')
const { createSummaryJob, startSummaryJob, getSummaryJob, cancelSummaryJob, recoverSummaryJobs } = await import('../tools/summary/jobs.mjs')
const db = openDb()
initSchema(db)
db.prepare("INSERT INTO items (date, project_id, summary, detail, status) VALUES (?, ?, ?, ?, ?)").run('2026-12-13', null, 'seed item', '', '已完成')

function promptRecords() {
  try {
    return readFileSync(promptLog, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
  } catch {
    return []
  }
}

const ids = ['session-synth-a1', 'session-synth-a2']
let entryId

test.after(() => {
  db.close()
  rmSync(root, { recursive: true, force: true })
})

test('date options use latest of items/day summaries and inclusive default', () => {
  const options = listSummaryDates(db, ids)
  assert.equal(options.last_item_date, '2026-12-13')
  assert.equal(options.last_summary_date, null)
  assert.equal(options.last_record_date, '2026-12-13')
  assert.deepEqual(options.default_dates, ['2026-12-14', '2026-12-15'])
  assert.equal(options.dates.find((day) => day.date === '2026-12-14').message_count, 4)
  const cache = db.prepare('SELECT dates FROM session_date_cache WHERE session_id = ?').get('session-synth-a1')
  assert.equal(JSON.parse(cache.dates).version, 2)
})

test('summarize strips injected context, groups by workspace/day, writes audit and cache', async () => {
  const result = await summarizeSessions({ db, ids, dates: ['2026-12-14'], mode: 'incremental' })
  assert.equal(result.model_calls, 1)
  assert.equal(result.new_message_count, 4)
  assert.equal(result.entries.length, 1)
  const [entry] = result.entries
  entryId = entry.id
  assert.equal(entry.source_date, '2026-12-14')
  assert.equal(entry.display_date, '2026-12-14')
  assert.equal(entry.workspace, 'synth-a')
  assert.equal(entry.summary, 'SUMMARY 2026-12-14 / synth-a')
  assert.equal(entry.updated, true)
  assert.deepEqual(entry.source_session_ids.sort(), [...ids].sort())

  const prompts = promptRecords()
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].kind, 'day')
  assert.doesNotMatch(prompts[0].input, /INJECTED_SECRET/)
  assert.match(prompts[0].input, /真实需求 a1 12-14/)
  assert.match(prompts[0].input, /#### 工作区 synth-a/)

  const audits = readFileSync(auditLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  assert.ok(audits.some((row) => row.action === 'day_summary_generate'))

  const options = listSummaryDates(db, ids)
  assert.equal(options.last_summary_date, '2026-12-14')
  assert.equal(options.last_record_date, '2026-12-14')
  assert.deepEqual(options.default_dates, ['2026-12-14', '2026-12-15'])
})

test('editing draft display date is allowed and audited; source date stays', () => {
  const edited = updateDaySummary(db, entryId, { display_date: '2026-12-16', summary: '手工修改后的总结' })
  assert.equal(edited.source_date, '2026-12-14')
  assert.equal(edited.display_date, '2026-12-16')
  assert.equal(edited.summary, '手工修改后的总结')
  const audits = readFileSync(auditLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  assert.ok(audits.some((row) => row.action === 'day_summary_edit' && row.id === entryId && row.display_date.to === '2026-12-16'))
})

test('plan uses canonical saved summaries and cached dates plus edited display dates', async () => {
  const result = await planSessions({ db, ids, summary: 'IGNORED CLIENT SUMMARY' })
  assert.equal(result.operations.length, 3)
  assert.equal(result.operations[0].date_warning, undefined)
  assert.equal(result.operations[1].date_warning, undefined)
  assert.equal(result.operations[2].date_warning, true)
  assert.deepEqual(result.selected_sessions[0].display_dates, ['2026-12-16'])
  assert.deepEqual(result.selected_sessions[0].active_dates.map((day) => day.date), ['2026-12-14', '2026-12-15'])

  const planPrompt = promptRecords().find((record) => record.kind === 'plan')
  assert.ok(planPrompt)
  assert.match(planPrompt.input, /已编辑展示日期: 2026-12-16/)
  assert.match(planPrompt.input, /活跃日期: 2026-12-14（2 条）、2026-12-15（2 条）/)
  assert.match(planPrompt.input, /手工修改后的总结/)
  assert.doesNotMatch(planPrompt.input, /IGNORED CLIENT SUMMARY/)
  assert.doesNotMatch(planPrompt.input, /INJECTED_SECRET/)
})

test('summary job runs in background, tracks progress, and returns saved entries', async () => {
  const job = createSummaryJob(db, { ids, dates: ['2026-12-15'], mode: 'incremental' })
  assert.equal(job.status, 'queued')
  startSummaryJob(db, job.id)
  let current
  for (let index = 0; index < 100; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20))
    current = getSummaryJob(db, job.id)
    if (['done', 'error', 'cancelled'].includes(current.status)) break
  }
  assert.equal(current.status, 'done')
  assert.equal(current.progress_current, 1)
  assert.equal(current.progress_total, 1)
  assert.equal(current.result.entries.length, 2)
  const newDay = current.result.entries.find((entry) => entry.source_date === '2026-12-15')
  assert.ok(newDay)
  assert.equal(newDay.summary, 'SUMMARY 2026-12-15 / synth-a')
  assert.equal(newDay.display_date, '2026-12-15')
})

test('queued summary job can be cancelled before it starts', () => {
  const job = createSummaryJob(db, { ids, dates: ['2026-12-16'], mode: 'incremental' })
  const cancelled = cancelSummaryJob(db, job.id)
  assert.equal(cancelled.status, 'cancelled')
  startSummaryJob(db, job.id)
  assert.equal(getSummaryJob(db, job.id).status, 'cancelled')
  assert.equal(db.prepare("SELECT count(*) AS n FROM day_summaries WHERE source_date = '2026-12-16'").get().n, 0)
})

test('stale running jobs are marked interrupted on restart', () => {
  const job = createSummaryJob(db, { ids, dates: ['2026-12-16'], mode: 'incremental' })
  db.prepare("UPDATE summary_jobs SET status = 'running' WHERE id = ?").run(job.id)
  recoverSummaryJobs(db)
  const recovered = getSummaryJob(db, job.id)
  assert.equal(recovered.status, 'error')
  assert.match(recovered.error, /服务重启/)
})

test('multi-date summary splits chunks and runs them concurrently', async () => {
  const original = JSON.parse(readFileSync(configPath, 'utf8'))
  writeFileSync(configPath, JSON.stringify({ ...original, max_dates_per_call: 1, max_concurrent_calls: 2 }), 'utf8')
  try {
    const result = await summarizeSessions({ db, ids, dates: ['2026-12-14', '2026-12-15'], mode: 'full' })
    assert.equal(result.model_calls, 2)
    assert.equal(result.entries.length, 2)
    assert.deepEqual(result.entries.map((entry) => entry.source_date).sort(), ['2026-12-14', '2026-12-15'])
  } finally {
    writeFileSync(configPath, JSON.stringify(original), 'utf8')
  }
})
