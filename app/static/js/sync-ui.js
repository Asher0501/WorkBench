import { api } from './api.js'

const KIND_LABEL = { items: '事项', day_summaries: '每日总结', projects: '项目' }
const REASON_LABEL = {
  both_modified: '两边都改了',
  local_deleted_remote_changed: '本机已删除、导入记录已修改',
  local_modified_remote_deleted: '本机已修改、导入记录已删除',
  uid_collision: 'UID 冲突',
  unique_conflict: '日期槽位冲突',
  identity_conflict: '来源日期/工作区不一致',
  new_conflict: '同一 key 新建冲突',
  project_referenced: '导入删除了项目但本机仍被引用',
}
const FIELD_LABEL = {
  date: '日期',
  project_id: '项目',
  summary: '简述/总结',
  detail: '详情',
  note: '备注',
  status: '状态',
  display_date: '展示日期',
  source_date: '来源日期',
  workspace: '工作区',
  name: '名称',
  path: '路径',
  priority: '优先级',
}
const POLICY_LABEL = { local: '保留本机', incoming: '采用导入' }

function shortValue(value, limit = 280) {
  if (value === null || value === undefined) return '—'
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  const normalized = text.replace(/\s+/g, ' ').trim()
  return normalized.length > limit ? `${normalized.slice(0, limit)}…` : normalized
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary)
}

function fileLooksLikeDb(file, buffer) {
  if (/\.(db|sqlite|sqlite3)$/i.test(file.name)) return true
  const head = new TextDecoder().decode(new Uint8Array(buffer).subarray(0, 16))
  return head === 'SQLite format 3\u0000'
}

export function initSyncUi({ esc, reload }) {
  const button = document.getElementById('sync-open')
  const dialog = document.getElementById('sync-dialog')
  const statusNode = document.getElementById('sync-status')
  const fileInput = document.getElementById('sync-file')
  const policySelect = document.getElementById('sync-policy')
  const preflightButton = document.getElementById('sync-preflight')
  const applyButton = document.getElementById('sync-apply')
  const reportNode = document.getElementById('sync-report')
  const conflictsNode = document.getElementById('sync-conflicts')
  const fileNameNode = document.getElementById('sync-file-name')
  const exportButton = document.getElementById('sync-export')
  const exportResult = document.getElementById('sync-export-result')

  let status = null
  let pending = null
  let preflight = null

  function currentPolicy() {
    return policySelect.value === 'incoming' ? 'incoming' : 'local'
  }

  function renderStatus() {
    if (!status) { statusNode.textContent = '读取同步状态失败'; return }
    const lastImport = status.last_import
      ? `<div>最近导入：${esc(status.last_import.imported_at || '')} · 来源 ${esc(status.last_import.source_device || '')} · 策略 ${POLICY_LABEL[status.last_import.stats?.conflict_policy] || '保留本机'} · 新增 ${status.last_import.stats?.added ?? 0} / 更新 ${status.last_import.stats?.updated ?? 0} / 删除 ${status.last_import.stats?.deleted ?? 0} / 冲突 ${status.last_import.conflicts_count ?? 0}</div>`
      : '<div>还没有导入记录。</div>'
    statusNode.innerHTML = `
      <div><strong>本机数据</strong>${status.device_id ? ` · device ${esc(status.device_id)}` : ''}</div>
      <div>事项 ${status.counts.items} · 每日总结 ${status.counts.day_summaries} · 项目 ${status.counts.projects}</div>
      ${lastImport}
      <div class="sync-hint">合并只改变本机 DB；不会修改来源文件。导出/导入都是普通文件操作，请自行保管敏感数据。</div>
    `
  }

  function renderReport(result) {
    if (!result) { reportNode.innerHTML = ''; return }
    const s = result.stats || {}
    const kindLine = ['items', 'day_summaries', 'projects'].map((kind) => {
      const item = s[kind] || {}
      return `${KIND_LABEL[kind]} +${item.added || 0} / ~${item.updated || 0} / -${item.deleted || 0}`
    }).join(' · ')
    const policy = result.conflict_policy || s.conflict_policy || currentPolicy()
    const mode = result.dry_run ? '预检结果（未写库）' : '合并完成'
    reportNode.innerHTML = `
      <div class="sync-report-title">${mode}</div>
      <div>新增 ${s.added || 0} · 更新 ${s.updated || 0} · 删除 ${s.deleted || 0} · 冲突 ${s.conflicts || 0} · 策略：${POLICY_LABEL[policy] || policy}</div>
      <div class="sync-hint">${kindLine}</div>
      ${result.backup ? `<div class="sync-hint">合并前备份：${esc(result.backup)}</div>` : ''}
    `
  }

  function conflictCard(conflict) {
    const kind = KIND_LABEL[conflict.kind] || conflict.kind
    const reason = REASON_LABEL[conflict.reason] || conflict.reason || ''
    const field = conflict.field ? ` · 字段：${FIELD_LABEL[conflict.field] || conflict.field}` : ''
    const resolution = POLICY_LABEL[conflict.resolution] || POLICY_LABEL.local
    const rows = []
    if (conflict.local !== null && conflict.local !== undefined) rows.push(`<div><span>本机</span><code>${esc(shortValue(conflict.local))}</code></div>`)
    if (conflict.incoming !== null && conflict.incoming !== undefined) rows.push(`<div><span>导入</span><code>${esc(shortValue(conflict.incoming))}</code></div>`)
    if (conflict.base !== null && conflict.base !== undefined) rows.push(`<div><span>上次同步</span><code>${esc(shortValue(conflict.base, 180))}</code></div>`)
    return `<div class="sync-conflict">
      <div class="sync-conflict-head">${esc(kind)} · ${esc(reason)}${esc(field)} · 处理：${esc(resolution)} <span class="sync-uid">${esc(conflict.uid || '')}</span></div>
      ${rows.join('') || '<div class="sync-hint">无值</div>'}
    </div>`
  }

  function renderConflicts(conflicts = [], policy = currentPolicy()) {
    if (!conflicts.length) {
      conflictsNode.innerHTML = '<div class="sync-empty">没有冲突。</div>'
      return
    }
    conflictsNode.innerHTML = `
      <div class="sync-conflicts-head">冲突 ${conflicts.length} 条 · 处理策略：${POLICY_LABEL[policy] || policy}</div>
      <div class="sync-hint">预检时可切换「冲突处理」重新查看结果；合并后冲突会写入本机历史。</div>
      ${conflicts.map(conflictCard).join('')}
    `
  }

  function payload(dryRun) {
    if (!pending) return null
    return {
      ...(pending.kind === 'db' ? { db_base64: pending.db_base64, filename: pending.filename } : { bundle: pending.bundle }),
      dry_run: dryRun,
      conflict_policy: currentPolicy(),
    }
  }

  async function runPreflight() {
    if (!pending) return
    preflightButton.disabled = true
    applyButton.disabled = true
    reportNode.innerHTML = '<div class="sync-hint">正在预检…</div>'
    conflictsNode.innerHTML = ''
    try {
      preflight = await api.syncImport(payload(true))
      renderReport(preflight)
      renderConflicts(preflight.conflicts || [], preflight.conflict_policy || currentPolicy())
      applyButton.disabled = false
    } catch (error) {
      preflight = null
      reportNode.innerHTML = `<div class="sync-error">预检失败：${esc(error.message)}</div>`
      window.alert(error.message)
    } finally {
      preflightButton.disabled = false
    }
  }

  async function handleFile() {
    const file = fileInput.files?.[0]
    if (!file) return
    pending = null
    preflight = null
    applyButton.disabled = true
    fileNameNode.textContent = `已选择：${file.name}`
    reportNode.innerHTML = ''
    conflictsNode.innerHTML = ''
    try {
      const buffer = await file.arrayBuffer()
      if (fileLooksLikeDb(file, buffer)) {
        pending = { kind: 'db', db_base64: arrayBufferToBase64(buffer), filename: file.name }
      } else {
        const text = new TextDecoder().decode(buffer).replace(/^\uFEFF/, '')
        pending = { kind: 'bundle', bundle: JSON.parse(text), filename: file.name }
      }
      await runPreflight()
    } catch (error) {
      pending = null
      reportNode.innerHTML = `<div class="sync-error">读取来源失败：${esc(error.message)}</div>`
      window.alert(`读取来源失败：${error.message}`)
    }
  }

  async function applyImport() {
    if (!pending) return
    const policy = currentPolicy()
    if (!window.confirm(`将来源数据合并到本机 DB。\n冲突处理：${POLICY_LABEL[policy]}。\n合并前会自动备份，确认继续？`)) return
    applyButton.disabled = true
    preflightButton.disabled = true
    try {
      const result = await api.syncImport(payload(false))
      renderReport(result)
      renderConflicts(result.conflicts || [], result.conflict_policy || policy)
      applyButton.disabled = true
      try {
        status = await api.syncStatus()
        renderStatus()
      } catch {}
      await reload()
      window.alert(`合并完成：新增 ${result.stats?.added || 0}，更新 ${result.stats?.updated || 0}，删除 ${result.stats?.deleted || 0}，冲突 ${result.stats?.conflicts || 0}`)
    } catch (error) {
      reportNode.innerHTML = `<div class="sync-error">合并失败：${esc(error.message)}</div>`
      window.alert(error.message)
      applyButton.disabled = false
    } finally {
      preflightButton.disabled = false
    }
  }

  async function exportBundle() {
    exportButton.disabled = true
    exportResult.textContent = '正在生成快照…'
    try {
      const result = await api.syncExport()
      const blob = new Blob([JSON.stringify(result.bundle, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = result.filename || 'workbench-snapshot.json'
      document.body.appendChild(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 2000)
      exportResult.textContent = `已导出 ${result.filename}（事项 ${result.bundle.records.items.length} / 每日总结 ${result.bundle.records.day_summaries.length} / 项目 ${result.bundle.records.projects.length}）。`
    } catch (error) {
      exportResult.textContent = `导出失败：${error.message}`
      window.alert(error.message)
    } finally {
      exportButton.disabled = false
    }
  }

  async function openDialog() {
    pending = null
    preflight = null
    fileInput.value = ''
    fileNameNode.textContent = ''
    reportNode.innerHTML = ''
    conflictsNode.innerHTML = ''
    preflightButton.disabled = true
    applyButton.disabled = true
    exportResult.textContent = ''
    dialog.showModal()
    try {
      status = await api.syncStatus()
      renderStatus()
      if (status.last_conflicts?.length) renderConflicts(status.last_conflicts, status.last_import?.stats?.conflict_policy || 'local')
    } catch (error) {
      statusNode.textContent = `读取同步状态失败：${error.message}`
    }
  }

  button.onclick = openDialog
  document.getElementById('sync-close').onclick = () => dialog.close()
  document.getElementById('sync-close-2').onclick = () => dialog.close()
  dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close() })
  document.getElementById('sync-export').onclick = exportBundle
  fileInput.onchange = handleFile
  preflightButton.onclick = runPreflight
  applyButton.onclick = applyImport
  policySelect.onchange = () => {
    if (pending) runPreflight()
  }
}
