import { api } from './api.js'

const planDialog = document.getElementById('plan-dialog')
const planMeta = document.getElementById('plan-meta')
const planBrief = document.getElementById('plan-brief')
const planList = document.getElementById('plan-list')
const planSelected = document.getElementById('plan-selected')
const planApplyButton = document.getElementById('plan-apply')
const summaryDialog = document.getElementById('summary-dialog')
const summaryPlanButton = document.getElementById('summary-plan')

const STATUSES = ['待办', '进行中', '已完成']
const PLAN_FIELD_LABELS = {
  date: '日期',
  project_id: '项目',
  summary: '简述',
  detail: '详情',
  note: '备注',
  status: '状态',
}

export function initPlanUi({ state, esc, todayStr, reload, prepareForPlan }) {
  function planProjectOptions(selected) {
    const options = ['<option value="">不指定</option>']
    let found = false
    for (const project of Object.values(state.projects)) {
      if (project.id === selected) found = true
      options.push(`<option value="${esc(project.id)}" ${project.id === selected ? 'selected' : ''}>${esc(project.short_label || project.id)}</option>`)
    }
    if (selected && !found) options.push(`<option value="${esc(selected)}" selected>${esc(selected)}</option>`)
    return options.join('')
  }

  function planFieldHTML(opIndex, key, value) {
    const label = PLAN_FIELD_LABELS[key] || key
    const raw = value ?? ''
    let control
    if (key === 'status') {
      control = `<select data-field="${esc(key)}">${STATUSES.map((status) => `<option value="${esc(status)}" ${status === raw ? 'selected' : ''}>${esc(status)}</option>`).join('')}</select>`
    } else if (key === 'project_id') {
      control = `<select data-field="${esc(key)}">${planProjectOptions(raw)}</select>`
    } else if (key === 'date') {
      control = `<input type="date" data-field="${esc(key)}" value="${esc(String(raw).slice(0, 10))}">`
    } else if (key === 'detail' || key === 'note') {
      control = `<textarea data-field="${esc(key)}">${esc(raw)}</textarea>`
    } else {
      control = `<input type="text" data-field="${esc(key)}" value="${esc(raw)}">`
    }
    const full = key === 'detail' || key === 'note' || key === 'summary'
    return `<div class="plan-field ${full ? 'full' : ''}"><label>${esc(label)}</label>${control}</div>`
  }

  function renderPlan() {
    const plan = state.planData
    if (!plan) return
    const engine = plan.provider === 'api' ? `api · ${plan.model}` : `cli · ${plan.command || 'claude.cmd'}`
    planMeta.textContent = `${engine} · ${plan.session_count} 个会话 · ${plan.operations.length} 条变更 · 未写入数据库`
    planBrief.textContent = plan.summary || 'AI 没有返回变更摘要'
    if (!plan.operations.length) {
      planList.innerHTML = '<div class="sessions-empty">AI 认为当前事项不需要变更</div>'
      refreshPlanSelection()
      return
    }
    const currentById = new Map((plan.current_items || []).map((item) => [item.id, item]))
    planList.innerHTML = plan.operations.map((operation, index) => {
      const target = operation.op === 'delete' || operation.op === 'update' ? currentById.get(operation.id) : null
      const title = operation.op === 'create'
        ? (operation.item?.summary || '（未命名新增事项）')
        : (target?.summary || `#${operation.id}`)
      const targetLabel = operation.op === 'create'
        ? `${operation.item?.date || '未定日期'} · ${operation.item?.project_id || '不指定项目'}`
        : `#${operation.id} · ${target?.date || ''}`
      const badge = operation.op === 'create' ? '＋ 新增' : operation.op === 'update' ? '↻ 修改' : '− 删除'
      let fields = ''
      if (operation.op === 'create') {
        const item = operation.item || {}
        fields = `<div class="plan-fields">
          ${planFieldHTML(index, 'date', item.date || todayStr())}
          ${planFieldHTML(index, 'project_id', item.project_id || '')}
          ${planFieldHTML(index, 'status', item.status || '待办')}
          ${planFieldHTML(index, 'summary', item.summary || '')}
          ${planFieldHTML(index, 'detail', item.detail || '')}
          ${planFieldHTML(index, 'note', item.note || '')}
        </div>${operation.date_warning ? '<div class="plan-warning amber">日期不在活跃日期或已编辑展示日期内，请核对</div>' : ''}`
      } else if (operation.op === 'update') {
        const patch = operation.patch || {}
        const keys = ['date', 'project_id', 'summary', 'detail', 'note', 'status'].filter((key) => patch[key] !== undefined)
        fields = `<div class="plan-current">当前：#${operation.id} · ${esc(target?.date || '')} · ${esc(target?.status || '')} · ${esc(target?.summary || '')}</div>
          <div class="plan-fields">${keys.map((key) => planFieldHTML(index, key, patch[key])).join('')}</div>`
      } else {
        fields = `<div class="plan-current">目标：#${operation.id} · ${esc(target?.date || '')} · ${esc(target?.status || '')} · ${esc(target?.summary || '')}</div>
          <div class="plan-warning">默认不勾选 · 应用时二次确认</div>`
      }
      return `<article class="plan-op ${operation.op === 'delete' ? 'off' : ''}" data-op-index="${index}">
        <div class="plan-op-head">
          <label class="plan-pick"><input class="plan-pick-box" type="checkbox" ${operation.op === 'delete' ? '' : 'checked'}></label>
          <div class="plan-op-main">
            <div class="plan-op-title-line">
              <span class="plan-badge ${operation.op}">${badge}</span>
              <span class="plan-op-title">${esc(title)}</span>
              <span class="plan-op-target">${esc(targetLabel)}</span>
            </div>
            <div class="plan-reason"><b>理由：</b>${esc(operation.reason || '未说明')}</div>
            ${fields}
          </div>
        </div>
      </article>`
    }).join('')
    refreshPlanSelection()
  }

  function refreshPlanSelection() {
    const ops = [...planList.querySelectorAll('.plan-op')]
    let selected = 0
    for (const op of ops) {
      const checked = op.querySelector('.plan-pick-box')?.checked
      if (checked) selected += 1
      op.classList.toggle('off', !checked)
    }
    planSelected.textContent = `已选 ${selected} / ${ops.length} 条`
    planApplyButton.disabled = selected === 0
    planApplyButton.textContent = selected ? `应用选中 (${selected})` : '应用选中'
  }

  function readPlanField(input) {
    const value = input.value.trim()
    if (input.dataset.field === 'project_id') return value || null
    return value
  }

  function collectPlanOperations() {
    const plan = state.planData
    if (!plan) throw new Error('还没有变更提案')
    const selected = [...planList.querySelectorAll('.plan-op')].filter((node) => node.querySelector('.plan-pick-box')?.checked)
    if (!selected.length) throw new Error('没有勾选任何变更')
    const operations = []
    for (const node of selected) {
      const index = Number(node.dataset.opIndex)
      const source = plan.operations[index]
      if (!source) throw new Error(`第 ${index + 1} 条变更不存在`)
      if (source.op === 'create') {
        const item = {}
        node.querySelectorAll('.plan-fields [data-field]').forEach((input) => {
          item[input.dataset.field] = readPlanField(input)
        })
        operations.push({ op: 'create', item, reason: source.reason || '', source_sessions: source.source_sessions || [] })
      } else if (source.op === 'update') {
        const patch = {}
        node.querySelectorAll('.plan-fields [data-field]').forEach((input) => {
          patch[input.dataset.field] = readPlanField(input)
        })
        if (!Object.keys(patch).length) throw new Error(`#${source.id} 没有可修改字段`)
        operations.push({ op: 'update', id: source.id, patch, reason: source.reason || '', source_sessions: source.source_sessions || [] })
      } else if (source.op === 'delete') {
        operations.push({ op: 'delete', id: source.id, reason: source.reason || '', source_sessions: source.source_sessions || [] })
      }
    }
    return operations
  }

  async function generatePlan() {
    if (!state.summaryIds?.length) {
      window.alert('需要会话上下文；请先用「从会话生成总结」生成总结')
      return
    }
    summaryPlanButton.disabled = true
    summaryPlanButton.textContent = '生成中…'
    try {
      if (prepareForPlan) await prepareForPlan()
      const data = await api.planSessions(state.summaryIds)
      state.planData = data
      renderPlan()
      planDialog.showModal()
    } catch (error) {
      window.alert(error.message)
    } finally {
      summaryPlanButton.disabled = !(state.summaryIds?.length && state.summaryEntries?.length)
      summaryPlanButton.textContent = '生成变更'
    }
  }

  async function applyPlan() {
    let operations
    try {
      operations = collectPlanOperations()
    } catch (error) {
      window.alert(error.message)
      return
    }
    const hasDelete = operations.some((operation) => operation.op === 'delete')
    if (hasDelete && !window.confirm(`这次包含 ${operations.filter((operation) => operation.op === 'delete').length} 条删除，确认执行整批变更？`)) return
    planApplyButton.disabled = true
    planApplyButton.textContent = '应用中…'
    try {
      const result = await api.applyPlan(operations, hasDelete)
      planDialog.close()
      summaryDialog.close()
      await reload()
      window.alert(`已应用 ${result.count} 条变更`)
    } catch (error) {
      window.alert(error.message)
      refreshPlanSelection()
    }
  }

  document.getElementById('plan-close').onclick = () => planDialog.close()
  document.getElementById('plan-cancel').onclick = () => planDialog.close()
  planList.addEventListener('change', (event) => {
    if (event.target.closest('.plan-pick-box')) refreshPlanSelection()
  })
  planApplyButton.onclick = applyPlan
  planDialog.addEventListener('click', (event) => {
    if (event.target === planDialog) planDialog.close()
  })

  return { generatePlan }
}
