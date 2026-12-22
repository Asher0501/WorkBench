import { api } from './api.js'

const summaryDialog = document.getElementById('summary-dialog')
const summaryMeta = document.getElementById('summary-meta')
const summaryDates = document.getElementById('summary-dates')
const summaryDays = document.getElementById('summary-days')
const summaryText = document.getElementById('summary-text')
const summaryPlanButton = document.getElementById('summary-plan')
const summaryCopyButton = document.getElementById('summary-copy')

export function initSummaryEditor({ state, esc }) {
  function renderSummaryEntries(entries, status = {}) {
    state.summaryEntries = entries
    if (!entries.length) {
      summaryDays.innerHTML = '<div class="sessions-empty">还没有每日总结</div>'
      summaryDates.innerHTML = ''
      summaryDates.style.display = 'none'
      return
    }
    const byDate = new Map()
    for (const entry of entries) {
      if (!byDate.has(entry.display_date)) byDate.set(entry.display_date, [])
      byDate.get(entry.display_date).push(entry)
    }
    summaryDays.innerHTML = [...byDate.keys()].sort().map((date) => {
      const dayEntries = byDate.get(date).sort((a, b) => a.workspace.localeCompare(b.workspace))
      const updated = dayEntries.some((entry) => entry.updated)
      return `<section class="summary-day">
        <div class="summary-day-head">
          <b>${esc(date)}</b>
          <span class="${updated ? 'updated' : ''}">${updated ? '本次有更新' : '已保存'}</span>
        </div>
        <div class="summary-day-body">
          ${dayEntries.map((entry) => `
            <div class="summary-entry" data-entry-id="${entry.id}">
              <div class="summary-entry-head">
                <span class="workspace-pill">${esc(entry.workspace)}</span>
                <label class="entry-date-label">展示日期 <input type="date" class="entry-date" value="${esc(entry.display_date)}"></label>
                ${entry.source_date !== entry.display_date ? `<span class="source-hint">来源 ${esc(entry.source_date)}</span>` : ''}
              </div>
              <textarea class="entry-summary" spellcheck="false">${esc(entry.summary || '')}</textarea>
              <div class="entry-foot">
                <span class="entry-badges">${entry.updated ? `本次 +${entry.new_messages || 0} 条` : '已保存'}${entry.source_date !== entry.display_date ? ` · 来源 ${esc(entry.source_date)}` : ''}</span>
                <span class="entry-status">${status[entry.id] || ''}</span>
                <button class="btn entry-save" type="button">保存</button>
              </div>
            </div>
          `).join('')}
        </div>
      </section>`
    }).join('')
    summaryDates.innerHTML = [...byDate.keys()].sort().map((date) => {
      const dayEntries = byDate.get(date)
      const updated = dayEntries.some((entry) => entry.updated)
      return `<span class="summary-date-chip"><b>${esc(date)}</b> ${updated ? '本次有更新' : '已保存'}</span>`
    }).join('')
    summaryDates.style.display = 'flex'
  }

  function entriesFromDom() {
    return [...summaryDays.querySelectorAll('.summary-entry')].map((node) => {
      const id = Number(node.dataset.entryId)
      const base = (state.summaryEntries || []).find((entry) => entry.id === id) || { id }
      return {
        ...base,
        display_date: node.querySelector('.entry-date')?.value || base.display_date,
        summary: node.querySelector('.entry-summary')?.value || '',
      }
    })
  }

  async function saveDirtyEntries() {
    const domEntries = entriesFromDom()
    const next = []
    for (const entry of domEntries) {
      const base = (state.summaryEntries || []).find((item) => item.id === entry.id)
      if (base && base.display_date === entry.display_date && base.summary === entry.summary) {
        next.push(base)
        continue
      }
      const result = await api.updateDaySummary(entry.id, {
        display_date: entry.display_date,
        summary: entry.summary,
      })
      next.push({ ...base, ...result.entry })
    }
    state.summaryEntries = next
    return next
  }

  function showSummary(data, ids) {
    const engine = data.provider === 'api' ? `api · ${data.model || '未调用'}` : `cli · ${data.command || 'claude.cmd'}`
    const newCount = data.new_message_count || 0
    const entries = Array.isArray(data.entries) ? data.entries : []
    const updatedDays = data.updated_days || 0
    const calls = data.model_calls || 0
    const mode = data.no_changes
      ? `没有新增内容${entries.length ? ` · 已有 ${entries.length} 条每日总结` : ''}`
      : `按日期总结 · 新增 ${newCount} 条 · 更新 ${updatedDays} 天${calls ? ` · 调用 ${calls} 次` : ''}`
    summaryMeta.textContent = `${engine} · ${mode}`
    state.summaryData = { ...data, entries, summary: data.summary || '' }
    state.summaryIds = ids
    state.summaryEntries = entries
    state.planData = null
    summaryText.textContent = data.summary || (data.no_changes ? '上次总结之后没有新增消息。' : '')
    summaryText.style.display = entries.length ? 'none' : 'block'
    renderSummaryEntries(entries)
    summaryPlanButton.title = ''
    summaryPlanButton.disabled = !entries.length
    if (!summaryDialog.open) summaryDialog.showModal()
  }

  summaryDays.addEventListener('click', async (event) => {
    const button = event.target.closest('.entry-save')
    if (!button) return
    const node = button.closest('.summary-entry')
    const entryId = Number(node.dataset.entryId)
    const displayDate = node.querySelector('.entry-date').value
    const summary = node.querySelector('.entry-summary').value
    button.disabled = true
    const domEntries = entriesFromDom()
    try {
      const result = await api.updateDaySummary(entryId, { display_date: displayDate, summary })
      const index = domEntries.findIndex((entry) => entry.id === entryId)
      domEntries[index] = { ...domEntries[index], ...result.entry }
      state.summaryEntries = domEntries
      renderSummaryEntries(domEntries, { [entryId]: '已保存' })
    } catch (error) {
      window.alert(error.message)
      button.disabled = false
    }
  })

  summaryCopyButton.onclick = async () => {
    try {
      const entries = state.summaryEntries || []
      let text = summaryText.textContent
      if (entries.length) {
        await saveDirtyEntries()
        renderSummaryEntries(state.summaryEntries)
        const preview = await api.summaryText(state.summaryIds)
        text = preview.summary || ''
        if (state.summaryData) state.summaryData.summary = text
        summaryText.textContent = text
      }
      await navigator.clipboard.writeText(text)
      summaryCopyButton.textContent = '已复制'
      setTimeout(() => { summaryCopyButton.textContent = '复制总结' }, 1500)
    } catch {
      window.alert('复制失败，请手动选择文本')
    }
  }

  document.getElementById('summary-close').onclick = () => summaryDialog.close()
  document.getElementById('summary-close-2').onclick = () => summaryDialog.close()
  summaryDialog.addEventListener('click', (event) => {
    if (event.target === summaryDialog) summaryDialog.close()
  })

  return { showSummary, saveDirtyEntries, renderSummaryEntries }
}
