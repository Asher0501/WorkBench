import { api } from './api.js'

const sessionsDialog = document.getElementById('sessions-dialog')
const sessionsTitle = document.getElementById('sessions-title')
const sessionsBack = document.getElementById('sessions-back')
const sessionCheckButton = document.getElementById('summary-generate')
const sessionsSummary = document.getElementById('sessions-summary')
const sessionsList = document.getElementById('sessions-list')
const sessionsOnlyUpdated = document.getElementById('sessions-only-updated')
const sessionsOnlyUpdatedLabel = document.getElementById('sessions-only-updated-label')
const sessionsCount = document.getElementById('sessions-count')
const sessionsSelectAll = document.getElementById('sessions-select-all')
const sessionsSummarize = document.getElementById('sessions-summarize')
const datesDialog = document.getElementById('dates-dialog')
const datesTitle = document.getElementById('dates-title')
const datesSummary = document.getElementById('dates-summary')
const datesList = document.getElementById('dates-list')
const datesSelectAll = document.getElementById('dates-select-all')
const datesDefault = document.getElementById('dates-default')
const datesFull = document.getElementById('dates-full')
const datesCount = document.getElementById('dates-count')
const datesStart = document.getElementById('dates-start')

export function initSessionDatesFlow({ state, esc, showSummary }) {
  function formatSessionTime(iso) {
    if (!iso) return '—'
    const date = new Date(iso)
    if (Number.isNaN(date.valueOf())) return '—'
    return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  }

  function renderSessions() {
    const data = state.sessionsData
    if (!data) return
    const inSummaryStep = Array.isArray(state.summaryDates) && state.summaryDates.length > 0
    if (inSummaryStep) {
      const dates = [...state.summaryDates].sort()
      const dateLabel = dates.length <= 3 ? dates.join('、') : `${dates[0]} 等 ${dates.length} 天`
      const max = state.dateOptions?.max_sessions || 5
      sessionsSummary.innerHTML = `已选日期：<b>${esc(dateLabel)}</b> · 勾选要总结的会话（最多 ${max} 个）`
      sessionsOnlyUpdatedLabel.style.display = 'none'
      sessionsOnlyUpdated.checked = false
    } else {
      sessionsOnlyUpdatedLabel.style.display = ''
      sessionsSummary.innerHTML = `${data.previous_checked_at
        ? `上次检查：<b>${esc(formatSessionTime(data.previous_checked_at))}</b>`
        : '首次检查（全部视为新发现）'} · 共 <b>${data.total}</b> 个会话 · <b>${data.updated}</b> 个有更新`
    }
    const onlyUpdated = sessionsOnlyUpdated.checked
    const candidates = inSummaryStep ? (state.sessionCandidates || []) : data.sessions
    const rows = inSummaryStep ? candidates : (onlyUpdated ? candidates.filter((session) => session.has_update) : candidates)
    sessionsCount.textContent = `显示 ${rows.length} / ${inSummaryStep ? candidates.length : data.total} 个`
    if (!rows.length) {
      const emptyText = inSummaryStep ? '所选日期没有可总结的会话' : (onlyUpdated ? '没有更新的会话' : `工作区根目录下没有可显示的会话（${state.sessionsData?.project_root_label || ''}）`)
    sessionsList.innerHTML = `<div class="sessions-empty">${esc(emptyText)}</div>`
      return
    }
    sessionsList.innerHTML = rows.map((session) => {
      if (inSummaryStep) {
        const dateCount = (session.dates || []).length
        return `
          <div class="session-row">
            <label class="session-pick"><input class="session-pick-box" type="checkbox" value="${esc(session.id)}"></label>
            <div class="session-main">
              <div class="session-title">${esc(session.title || session.id)}</div>
              <div class="session-sub">${esc(session.workspace || '')}${session.project_id ? ` / ${esc(session.project_id)}` : ''} · 所选日期内 ${session.message_count} 条消息 · ${dateCount} 天</div>
            </div>
            <div class="session-side">
              <span class="session-badge ${session.new_messages > 0 ? 'updated' : ''}">${session.new_messages > 0 ? `新增 ${session.new_messages} 条` : '无新增'}</span>
              <div>${session.last_summarized_date ? `上次 ${esc(session.last_summarized_date)}` : '未总结'}</div>
            </div>
          </div>
        `
      }
      return `
        <div class="session-row">
          <label class="session-pick"><input class="session-pick-box" type="checkbox" value="${esc(session.id)}"></label>
          <div class="session-main">
            <div class="session-title">${esc(session.title || session.id)}</div>
            <div class="session-sub">${esc(session.workspace || '')}${session.project_id ? ` / ${esc(session.project_id)}` : ''} · ${session.turns || 0} turns · ${session.steps || 0} steps</div>
          </div>
          <div class="session-side">
            <span class="session-badge ${session.has_update ? 'updated' : ''}">${session.has_update ? '有更新' : '无更新'}</span>
            <div>${esc(formatSessionTime(session.updated_at))}</div>
          </div>
        </div>
      `
    }).join('')
    refreshSessionSelection()
  }

  function refreshSessionSelection() {
    const boxes = [...sessionsList.querySelectorAll('.session-pick-box')]
    boxes.forEach((box) => { box.checked = state.selectedSessionIds.has(box.value) })
    const visibleIds = boxes.map((box) => box.value)
    sessionsSelectAll.checked = visibleIds.length > 0 && visibleIds.every((id) => state.selectedSessionIds.has(id))
    const countSelected = state.selectedSessionIds.size
    sessionsSummarize.disabled = countSelected === 0
    if (Array.isArray(state.summaryDates) && state.summaryDates.length) {
      sessionsSummarize.textContent = countSelected
        ? `开始总结 (${countSelected} 会话 / ${state.summaryDates.length} 天)`
        : '开始总结'
    } else {
      sessionsSummarize.textContent = countSelected ? `总结选中 (${countSelected})` : '总结选中'
    }
  }

  function refreshDateSelection() {
    const boxes = [...datesList.querySelectorAll('.date-pick')]
    datesSelectAll.checked = boxes.length > 0 && boxes.every((box) => box.checked)
    const selected = boxes.filter((box) => box.checked)
    datesCount.textContent = `已选 ${selected.length} / ${boxes.length} 天`
    datesStart.disabled = selected.length === 0
    datesStart.textContent = selected.length ? `下一步 (${selected.length} 天)` : '下一步'
  }

  function renderDatesDialog(options, scopeIds, { scope = 'updated', selectedDates = null, mode = 'incremental' } = {}) {
    state.dateOptions = options
    state.dateScopeIds = scopeIds
    state.dateScope = scope
    datesTitle.textContent = '选择要总结的日期'
    datesFull.checked = mode === 'full'
    const last = options.last_record_date
    const defaultText = last
      ? `上次有记录：<b>${esc(last)}</b> · 默认勾选<b>该日及之后</b>（${options.default_dates?.length || 0} 天）`
      : `尚无记录 · 默认勾选全部 ${options.default_dates?.length || 0} 天`
    datesSummary.innerHTML = defaultText
    const dates = options.dates || []
    const preselected = selectedDates ? new Set(selectedDates) : null
    if (!dates.length) {
      datesList.innerHTML = '<div class="dates-empty">没有可总结的日期</div>'
    } else {
      datesList.innerHTML = dates.map((day) => {
        const checked = preselected ? preselected.has(day.date) : day.default_selected
        return `
        <label class="date-row date-row-pure">
          <input class="date-pick" type="checkbox" value="${esc(day.date)}" ${checked ? 'checked' : ''}>
          <span class="date-row-title">${esc(day.date)}</span>
        </label>
      `
      }).join('')
    }
    refreshDateSelection()
    if (!datesDialog.open) datesDialog.showModal()
  }

  function buildSessionCandidates(dates) {
    const selected = new Set(dates)
    const bySession = new Map()
    for (const day of state.dateOptions?.dates || []) {
      if (!selected.has(day.date)) continue
      for (const session of day.sessions || []) {
        if (!bySession.has(session.id)) {
          bySession.set(session.id, {
            id: session.id,
            title: session.title,
            workspace: session.workspace,
            project_id: session.project_id,
            last_summarized_date: session.last_summarized_date,
            message_count: 0,
            new_messages: 0,
            dates: [],
          })
        }
        const candidate = bySession.get(session.id)
        candidate.message_count += session.message_count
        candidate.new_messages += session.new_messages
        candidate.dates.push(day.date)
      }
    }
    return [...bySession.values()].map((session) => ({
      ...session,
      dates: [...new Set(session.dates)].sort(),
    })).sort((a, b) => (
      String(a.workspace || '').localeCompare(String(b.workspace || ''))
      || String(a.title || '').localeCompare(String(b.title || ''))
    ))
  }

  function goToSessionsStep() {
    const dates = [...datesList.querySelectorAll('.date-pick:checked')].map((box) => box.value).sort()
    if (!dates.length) return
    state.summaryDates = dates
    state.summaryMode = datesFull.checked ? 'full' : 'incremental'
    state.sessionCandidates = buildSessionCandidates(dates)
    if (!state.sessionCandidates.length) {
      window.alert('所选日期没有可总结的会话')
      return
    }
    state.selectedSessionIds.clear()
    if (state.sessionCandidates.length === 1) state.selectedSessionIds.add(state.sessionCandidates[0].id)
    sessionsSelectAll.checked = false
    sessionsTitle.textContent = '选择要总结的会话'
    sessionsBack.textContent = '改日期'
    sessionsBack.disabled = false
    renderSessions()
    sessionsDialog.showModal()
  }

  function backToDates() {
    sessionsDialog.close()
    state.summaryDates = null
    state.sessionCandidates = null
    if (state.dateOptions) {
      datesTitle.textContent = '选择要总结的日期'
      refreshDateSelection()
    }
  }

  function resetSessionFooter() {
    sessionsBack.textContent = '改日期'
    sessionsBack.disabled = false
    refreshSessionSelection()
  }

  async function waitForSummaryJob(jobId) {
    let failures = 0
    while (state.activeSummaryJob?.id === jobId) {
      await new Promise((resolve) => setTimeout(resolve, 700))
      if (state.activeSummaryJob?.id !== jobId) return
      let job
      try {
        const result = await api.getSummaryJob(jobId)
        job = result.job
        failures = 0
      } catch (error) {
        failures += 1
        if (failures >= 5) {
          state.activeSummaryJob = null
          resetSessionFooter()
          window.alert(`读取总结任务失败：${error.message}`)
          return
        }
        continue
      }
      if (!job) continue
      if (job.progress_total) sessionsSummarize.textContent = `总结中…（${job.progress_current}/${job.progress_total}）`
      if (job.status === 'done') {
        const ids = state.activeSummaryJob.ids
        state.activeSummaryJob = null
        sessionsDialog.close()
        if (datesDialog.open) datesDialog.close()
        resetSessionFooter()
        showSummary(job.result, ids)
        return
      }
      if (job.status === 'error') {
        state.activeSummaryJob = null
        resetSessionFooter()
        window.alert(job.error || '总结失败')
        return
      }
      if (job.status === 'cancelled') {
        state.activeSummaryJob = null
        sessionsDialog.close()
        resetSessionFooter()
        return
      }
    }
  }

  async function cancelActiveSummary() {
    const active = state.activeSummaryJob
    if (!active) return
    sessionsBack.disabled = true
    sessionsBack.textContent = '取消中…'
    sessionsSummarize.disabled = true
    try {
      await api.cancelSummaryJob(active.id)
    } catch (error) {
      sessionsBack.disabled = false
      sessionsBack.textContent = '取消总结'
      window.alert(error.message)
    }
  }

  async function startSummaryFromSessions() {
    if (state.activeSummaryJob) return
    const ids = [...state.selectedSessionIds]
    const dates = state.summaryDates || []
    if (!ids.length || !dates.length) return
    const mode = state.summaryMode || 'incremental'
    sessionsSummarize.disabled = true
    sessionsSummarize.textContent = '提交中…'
    try {
      const { job } = await api.startSummaryJob(ids, { dates, mode })
      state.activeSummaryJob = { id: job.id, ids: [...ids] }
      sessionsBack.disabled = false
      sessionsBack.textContent = '取消总结'
      sessionsSummarize.textContent = '总结中…'
      void waitForSummaryJob(job.id)
    } catch (error) {
      state.activeSummaryJob = null
      refreshSessionSelection()
      window.alert(error.message)
    }
  }

  async function checkSessions() {
    sessionCheckButton.disabled = true
    sessionCheckButton.textContent = '检查中…'
    try {
      const data = await api.checkSessions()
      state.sessionsData = data
      state.selectedSessionIds.clear()
      state.summaryDates = null
      state.summaryMode = 'incremental'
      state.sessionCandidates = null
      state.activeSummaryJob = null
      state.planData = null
      sessionsBack.textContent = '改日期'
      sessionsBack.disabled = false
      sessionsOnlyUpdated.checked = false
      sessionsSelectAll.checked = false
      const updated = data.sessions.filter((session) => session.has_update)
      const scopeSessions = updated.length ? updated : data.sessions
      const scope = updated.length ? 'updated' : 'all'
      if (!scopeSessions.length) {
        window.alert(`没有可总结的 DSH 会话（可能未安装 DSH、未配置 DSH_HOME，或工作区根目录不匹配）。\n当前工作区根目录：${state.sessionsData?.project_root || '（未设置）'}\n当前无法从会话生成新总结；日历上已有总结仍可查看。`)
        return
      }
      const ids = scopeSessions.map((session) => session.id)
      const options = await api.sessionDates(ids)
      renderDatesDialog(options, ids, { scope })
    } catch (error) {
      window.alert(error.message)
    } finally {
      sessionCheckButton.disabled = false
      sessionCheckButton.textContent = '从会话生成总结'
    }
  }

  sessionCheckButton.onclick = checkSessions
  document.getElementById('sessions-close').onclick = () => sessionsDialog.close()
  document.getElementById('sessions-close-2').onclick = () => sessionsDialog.close()
  sessionsOnlyUpdated.addEventListener('change', renderSessions)
  sessionsSelectAll.addEventListener('change', () => {
    const boxes = [...sessionsList.querySelectorAll('.session-pick-box')]
    const limit = state.dateOptions?.max_sessions || 5
    if (sessionsSelectAll.checked && boxes.length > limit) {
      sessionsSelectAll.checked = false
      window.alert(`一次最多选择 ${limit} 个会话，请手动勾选`)
      return
    }
    boxes.forEach((box) => {
      if (sessionsSelectAll.checked) state.selectedSessionIds.add(box.value)
      else state.selectedSessionIds.delete(box.value)
    })
    refreshSessionSelection()
  })
  sessionsList.addEventListener('change', (event) => {
    const box = event.target.closest('.session-pick-box')
    if (!box) return
    if (box.checked) {
      const limit = state.dateOptions?.max_sessions || 5
      if (state.selectedSessionIds.size >= limit) {
        box.checked = false
        window.alert(`一次最多选择 ${limit} 个会话`)
        return
      }
      state.selectedSessionIds.add(box.value)
    } else {
      state.selectedSessionIds.delete(box.value)
    }
    refreshSessionSelection()
  })
  sessionsSummarize.onclick = startSummaryFromSessions
  sessionsBack.onclick = () => {
    if (state.activeSummaryJob) cancelActiveSummary()
    else backToDates()
  }
  datesStart.onclick = goToSessionsStep
  document.getElementById('dates-close').onclick = () => datesDialog.close()
  document.getElementById('dates-cancel').onclick = () => datesDialog.close()
  datesSelectAll.addEventListener('change', () => {
    datesList.querySelectorAll('.date-pick').forEach((box) => { box.checked = datesSelectAll.checked })
    refreshDateSelection()
  })
  datesDefault.onclick = () => {
    const defaultDates = new Set(state.dateOptions?.default_dates || [])
    datesList.querySelectorAll('.date-pick').forEach((box) => { box.checked = defaultDates.has(box.value) })
    refreshDateSelection()
  }
  datesList.addEventListener('change', refreshDateSelection)
  datesDialog.addEventListener('click', (event) => {
    if (event.target === datesDialog) datesDialog.close()
  })
  datesDialog.addEventListener('close', () => {
    if (!sessionsDialog.open) {
      state.summaryDates = null
      state.sessionCandidates = null
    }
  })
  sessionsDialog.addEventListener('click', (event) => {
    if (event.target === sessionsDialog) sessionsDialog.close()
  })
  sessionsDialog.addEventListener('close', () => {
    if (state.activeSummaryJob) {
      const active = state.activeSummaryJob
      state.activeSummaryJob = null
      api.cancelSummaryJob(active.id).catch(() => {})
      resetSessionFooter()
    }
  })
}
