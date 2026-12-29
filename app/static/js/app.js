import { api } from './api.js'
import { initSummaryUi } from './summary-ui.js'
import { initSyncUi } from './sync-ui.js'
import { initLoadDbUi } from './load-db-ui.js'

const content = document.getElementById('content')
  const title = document.getElementById('title')
  const count = document.getElementById('count')
  const keywordInput = document.getElementById('keyword')
  const clearButton = document.getElementById('clear')
  const modes = document.getElementById('modes')
  const detailOverlay = document.getElementById('detail-overlay')
  const dateMenu = document.getElementById('date-menu')
  const itemMenu = document.getElementById('item-menu')
  const formDialog = document.getElementById('form-dialog')
  const itemForm = document.getElementById('item-form')
  const formTitle = document.getElementById('form-title')
  const formStatus = document.getElementById('form-status')
  const formDate = document.getElementById('form-date')
  const formProject = document.getElementById('form-project')
  const formSummary = document.getElementById('form-summary')
  const formDetail = document.getElementById('form-detail')
  const formNote = document.getElementById('form-note')
  const formError = document.getElementById('form-error')
  const formSubmit = document.getElementById('form-submit')

  const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
  const pad = (n) => String(n).padStart(2, '0')
  const state = {
    mode: 'month',
    anchor: todayStr(),
    keyword: '',
    projects: {},
    items: [],
    editingId: null,
    menuDate: null,
    menuItemId: null,
    sessionsData: null,
    selectedSessionIds: new Set(),
    summaryData: null,
    summaryIds: [],
    daySummaryMarks: {},
    activeSummaryJob: null,
    planData: null,
  }

  function todayStr() {
    const d = new Date()
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  }
  function addDays(dateStr, days) {
    const d = new Date(`${dateStr}T00:00:00`)
    d.setDate(d.getDate() + days)
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  }
  function weekStartOf(dateStr) {
    const d = new Date(`${dateStr}T00:00:00`)
    const offset = (d.getDay() + 6) % 7
    d.setDate(d.getDate() - offset)
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  }
  function monthBounds(dateStr) {
    const [year, month] = dateStr.split('-').map(Number)
    const last = new Date(year, month, 0).getDate()
    return { year, month, from: `${year}-${pad(month)}-01`, to: `${year}-${pad(month)}-${pad(last)}`, last }
  }
  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  }
  function mark(text) {
    const safe = esc(text)
    const query = state.keyword.trim()
    if (!query) return safe
    const pattern = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return safe.replace(new RegExp(`(${pattern})`, 'ig'), '<mark>$1</mark>')
  }
  function projectMeta(id) {
    return state.projects[id] || { id, short_label: id || '—', color: '#64748b', soft: '#f1f5f9' }
  }
  function styleOf(id) {
    const p = projectMeta(id)
    return `--pc:${p.color};--pcs:${p.soft}`
  }
  const statusClass = (status) => status === '待办' ? 'todo' : status === '进行中' ? 'doing' : 'done'
  const statusBadge = (status) => `<span class="badge ${statusClass(status)}">${esc(status)}</span>`
  function itemTitle(item) { return item.summary }

  async function loadProjects() {
    if (Object.keys(state.projects).length) return
    const data = await api.listProjects()
    for (const project of data.projects) state.projects[project.id] = project
  }
  function fillProjectOptions(selected = '') {
    const options = ['<option value="">不指定</option>']
    for (const project of Object.values(state.projects)) {
      options.push(`<option value="${esc(project.id)}" ${project.id === selected ? 'selected' : ''}>${esc(project.short_label || project.id)}</option>`)
    }
    formProject.innerHTML = options.join('')
  }

  function visibleItems() {
    const query = state.keyword.trim().toLowerCase()
    return state.items.filter((item) => {
      if (!query) return true
      return [item.summary, item.detail, item.note, item.date, item.project_id]
        .filter(Boolean).join(' ').toLowerCase().includes(query)
    })
  }
  function itemHTML(item) {
    const cls = statusClass(item.status)
    const p = projectMeta(item.project_id)
    const lead = cls === 'todo' ? '<span class="box"></span>' : cls === 'doing' ? '<span class="dot"></span>' : '<span class="check">✓</span>'
    return `<div class="item ${cls}" data-item-id="${item.id}" style="${styleOf(item.project_id)}" title="${esc(item.summary)}">
      ${lead}<span class="tag"><span class="swatch" style="background:${p.color}"></span>${esc(p.short_label)}</span>
      <span class="title">${mark(item.summary)}</span>
    </div>`
  }
  function weekItemHTML(item) {
    const cls = statusClass(item.status)
    const p = projectMeta(item.project_id)
    const lead = cls === 'todo' ? '<span class="box"></span>' : cls === 'doing' ? '<span class="dot"></span>' : '<span class="check">✓</span>'
    return `<div class="week-item ${cls}" data-item-id="${item.id}" style="${styleOf(item.project_id)}" title="${esc(item.summary)}">
      <span class="tag"><span class="swatch" style="background:${p.color}"></span>${esc(p.short_label)}</span>
      <span class="title">${lead}${mark(item.summary)}</span>
      ${item.detail ? `<span class="sub" style="color:var(--faint);font-size:9.5px;display:block;margin-top:2px">${esc(item.detail.slice(0, 60))}${item.detail.length > 60 ? '…' : ''}</span>` : ''}
    </div>`
  }

  function itemsByDate() {
    const map = new Map()
    for (const item of visibleItems()) {
      if (!map.has(item.date)) map.set(item.date, [])
      map.get(item.date).push(item)
    }
    return map
  }

  function summaryMarkHTML(date) {
    const count = state.daySummaryMarks[date]
    if (!count) return ''
    return `<button type="button" class="summary-mark" data-summary-date="${date}" title="查看 ${date} 的每日总结">总结 ${count > 1 ? `· ${count}` : ''}</button>`
  }

  function monthHTML(byDate) {
    const bounds = monthBounds(state.anchor)
    const leading = (new Date(bounds.year, bounds.month - 1, 1).getDay() + 6) % 7
    const cells = []
    for (let i = 0; i < leading; i += 1) cells.push('<div class="cell blank"></div>')
    for (let day = 1; day <= bounds.last; day += 1) {
      const date = `${bounds.year}-${pad(bounds.month)}-${pad(day)}`
      const items = byDate.get(date) || []
      const shown = items.slice(0, 3)
      const more = items.length - shown.length
      const classes = ['cell']
      if (date === todayStr()) classes.push('today')
      cells.push(`<div class="${classes.join(' ')}" data-date="${date}">
        <div class="daynum"><span>${day}</span><span class="n">${items.length ? items.length + ' 项' : ''}</span></div>
        ${summaryMarkHTML(date)}
        ${shown.map(itemHTML).join('')}
        ${more > 0 ? `<div class="more">+${more}</div>` : ''}
      </div>`)
    }
    return `<div class="month-grid">${['一', '二', '三', '四', '五', '六', '日'].map((d) => `<div class="dow">${d}</div>`).join('')}${cells.join('')}</div>`
  }

  function weekHTML(byDate) {
    const start = weekStartOf(state.anchor)
    const dates = Array.from({ length: 7 }, (_, i) => addDays(start, i))
    const columns = dates.map((date) => {
      const items = byDate.get(date) || []
      return `<div class="week-col ${date === todayStr() ? 'today' : ''}" data-date="${date}">
        <div class="week-head"><b>${WEEKDAYS[new Date(`${date}T00:00:00`).getDay()]}</b><small>${date.slice(5)}</small></div>
        ${summaryMarkHTML(date)}
        ${items.length ? items.map(weekItemHTML).join('') : '<span class="week-empty">—</span>'}
      </div>`
    }).join('')
    return `<div class="week-scroll"><div class="week-grid">${columns}</div></div>`
  }

  function render() {
    const bounds = monthBounds(state.anchor)
    title.textContent = state.mode === 'month'
      ? `${bounds.year} 年 ${bounds.month} 月`
      : `${weekStartOf(state.anchor)} ~ ${addDays(weekStartOf(state.anchor), 6)}`
    const visible = visibleItems()
    count.textContent = state.keyword.trim() ? `匹配 ${visible.length} / ${state.items.length} 项` : `共 ${state.items.length} 项`
    if (visible.length === 0) {
      content.innerHTML = `<div class="empty-state">${state.items.length ? `没有匹配「<b>${esc(state.keyword.trim())}</b>」的事项。` : '这个时间段还没有事项。'}</div>`
      return
    }
    content.innerHTML = state.mode === 'month' ? monthHTML(itemsByDate()) : weekHTML(itemsByDate())
  }

  async function load() {
    content.innerHTML = '<div class="loading">加载中…</div>'
    try {
      await loadProjects()
      const range = state.mode === 'month' ? monthBounds(state.anchor) : { from: weekStartOf(state.anchor), to: addDays(weekStartOf(state.anchor), 6) }
      const [data, marks] = await Promise.all([api.listItems(range), api.daySummaryMarks()])
      state.items = data.items
      state.daySummaryMarks = marks.marks || {}
      render()
    } catch (error) {
      content.innerHTML = `<div class="empty-state">读取失败：${esc(error.message)}<br><br>检查服务是否在运行：<br><code>npm start</code>（在 02_Playground/00_workbench 目录）</div>`
    }
  }

  async function openDaySummary(date) {
    const dialog = document.getElementById('day-summary-dialog')
    const entriesNode = document.getElementById('day-summary-entries')
    document.getElementById('day-summary-title').textContent = `${date} 的每日总结`
    entriesNode.innerHTML = '<div class="loading">加载中…</div>'
    dialog.showModal()
    try {
      const data = await api.daySummaries({ from: date, to: date })
      const entries = data.entries || []
      state.daySummaryView = { date, entries }
      if (!entries.length) {
        entriesNode.innerHTML = '<div class="sessions-empty">这一天没有每日总结</div>'
        return
      }
      entriesNode.innerHTML = entries.map((entry) => `
        <section class="summary-day">
          <div class="summary-day-head"><b>${esc(entry.workspace)}</b><span>已保存</span></div>
          <div class="summary-day-body"><pre class="day-summary-text">${esc(entry.summary || '')}</pre></div>
        </section>
      `).join('')
    } catch (error) {
      entriesNode.innerHTML = `<div class="empty-state">读取失败：${esc(error.message)}</div>`
    }
  }

  function hideMenus() {
    dateMenu.classList.remove('open')
    itemMenu.classList.remove('open')
    document.querySelectorAll('.highlight').forEach((el) => el.classList.remove('highlight'))
  }
  function placeMenu(menu, x, y) {
    menu.classList.add('open')
    const width = menu.offsetWidth
    const height = menu.offsetHeight
    menu.style.left = `${Math.min(x, window.innerWidth - width - 12)}px`
    menu.style.top = `${Math.min(y, window.innerHeight - height - 12)}px`
  }
  function showDateMenu(x, y, date, cell) {
    hideMenus()
    state.menuDate = date
    document.getElementById('date-menu-head').textContent = `${date} · 添加`
    cell.classList.add('highlight')
    placeMenu(dateMenu, x, y)
  }
  function showItemMenu(x, y, item, node) {
    hideMenus()
    state.menuItemId = item.id
    document.getElementById('item-menu-head').textContent = `${item.date} · ${item.summary}`
    node.classList.add('highlight')
    placeMenu(itemMenu, x, y)
  }

  function openDetail(itemId) {
    const item = state.items.find((x) => x.id === itemId)
    if (!item) return
    document.getElementById('detail-date').textContent = `${item.date} · ${WEEKDAYS[new Date(`${item.date}T00:00:00`).getDay()]}`
    document.getElementById('detail-title').textContent = item.summary
    document.getElementById('detail-meta').innerHTML = `<span class="chip" style="${styleOf(item.project_id)}"><span class="swatch"></span>${esc(projectMeta(item.project_id).short_label)}</span>${statusBadge(item.status)}`
    document.getElementById('detail-detail').textContent = item.detail || '（暂无详情）'
    document.getElementById('detail-note').textContent = item.note || '（暂无备注）'
    document.getElementById('detail-foot-note').textContent = `状态字段：${item.status} · 前端按状态换形状`
    detailOverlay.classList.add('open')
  }
  function closeDetail() { detailOverlay.classList.remove('open') }
  document.getElementById('detail-close').onclick = closeDetail
  document.getElementById('detail-close-2').onclick = closeDetail
  detailOverlay.addEventListener('click', (event) => { if (event.target === detailOverlay) closeDetail() })

  function openForm(item = null, date = null) {
    hideMenus()
    itemForm.reset()
    formError.textContent = ''
    state.editingId = item ? item.id : null
    formTitle.textContent = item ? '修改事项' : '添加事项'
    formSubmit.textContent = item ? '保存' : '添加'
    fillProjectOptions(item ? item.project_id : '')
    formStatus.value = item ? item.status : '待办'
    formDate.value = item ? item.date : (date || todayStr())
    formSummary.value = item ? item.summary : ''
    formDetail.value = item ? (item.detail || '') : ''
    formNote.value = item ? (item.note || '') : ''
    formDialog.showModal()
    formSummary.focus()
  }

  async function submitForm(event) {
    event.preventDefault()
    const payload = {
      status: formStatus.value,
      date: formDate.value,
      project_id: formProject.value || null,
      summary: formSummary.value.trim(),
      detail: formDetail.value.trim(),
      note: formNote.value.trim(),
    }
    if (!payload.date || !payload.summary) {
      formError.textContent = '日期和简述不能为空'
      return
    }
    formSubmit.disabled = true
    formError.textContent = ''
    try {
      if (state.editingId) {
        await api.updateItem(state.editingId, payload)
      } else {
        await api.createItem(payload)
      }
      formDialog.close()
      state.anchor = payload.date
      state.keyword = ''
      keywordInput.value = ''
      clearButton.style.display = 'none'
      await load()
    } catch (error) {
      formError.textContent = error.message
    } finally {
      formSubmit.disabled = false
    }
  }

  async function deleteCurrentItem() {
    const item = state.items.find((x) => x.id === state.menuItemId)
    if (!item) return
    hideMenus()
    if (!window.confirm(`确定删除「${item.summary}」？`)) return
    try {
      await api.deleteItem(item.id)
      await load()
    } catch (error) {
      window.alert(error.message)
    }
  }

  document.getElementById('add-item').onclick = () => openForm(null, todayStr())
  document.getElementById('form-close').onclick = () => formDialog.close()
  document.getElementById('form-cancel').onclick = () => formDialog.close()
  itemForm.addEventListener('submit', submitForm)
  document.getElementById('date-menu-add').onclick = () => openForm(null, state.menuDate)
  document.getElementById('item-menu-edit').onclick = () => {
    const item = state.items.find((x) => x.id === state.menuItemId)
    if (item) openForm(item)
  }
  document.getElementById('item-menu-delete').onclick = deleteCurrentItem

  document.getElementById('prev').onclick = () => {
    if (state.mode === 'month') {
      const b = monthBounds(state.anchor)
      state.anchor = `${b.month === 1 ? b.year - 1 : b.year}-${pad(b.month === 1 ? 12 : b.month - 1)}-01`
    } else state.anchor = addDays(weekStartOf(state.anchor), -7)
    load()
  }
  document.getElementById('next').onclick = () => {
    if (state.mode === 'month') {
      const b = monthBounds(state.anchor)
      state.anchor = `${b.month === 12 ? b.year + 1 : b.year}-${pad(b.month === 12 ? 1 : b.month + 1)}-01`
    } else state.anchor = addDays(weekStartOf(state.anchor), 7)
    load()
  }
  document.getElementById('today').onclick = () => { state.anchor = todayStr(); load() }
  modes.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-mode]')
    if (!button || button.dataset.mode === state.mode) return
    state.mode = button.dataset.mode
    state.anchor = todayStr()
    modes.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.mode === state.mode))
    load()
  })
  keywordInput.addEventListener('input', () => {
    state.keyword = keywordInput.value
    clearButton.style.display = state.keyword.trim() ? 'block' : 'none'
    render()
  })
  clearButton.onclick = () => {
    keywordInput.value = ''
    state.keyword = ''
    clearButton.style.display = 'none'
    render()
    keywordInput.focus()
  }

  content.addEventListener('click', (event) => {
    if (event.target.closest('.ctx')) return
    const summaryMark = event.target.closest('[data-summary-date]')
    if (summaryMark) {
      event.stopPropagation()
      hideMenus()
      openDaySummary(summaryMark.dataset.summaryDate)
      return
    }
    const itemNode = event.target.closest('[data-item-id]')
    if (itemNode) {
      event.stopPropagation()
      openDetail(Number(itemNode.dataset.itemId))
      return
    }
    hideMenus()
  })
  content.addEventListener('contextmenu', (event) => {
    const itemNode = event.target.closest('[data-item-id]')
    if (itemNode) {
      event.preventDefault()
      event.stopPropagation()
      const item = state.items.find((x) => x.id === Number(itemNode.dataset.itemId))
      if (item) showItemMenu(event.clientX, event.clientY, item, itemNode)
      return
    }
    const cell = event.target.closest('[data-date]')
    if (cell) {
      event.preventDefault()
      event.stopPropagation()
      showDateMenu(event.clientX, event.clientY, cell.dataset.date, cell)
    }
  })
  document.addEventListener('click', (event) => {
    if (!dateMenu.contains(event.target) && !itemMenu.contains(event.target)) hideMenus()
  })
  document.addEventListener('scroll', hideMenus, true)
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { closeDetail(); hideMenus() }
  })
  formDialog.addEventListener('click', (event) => { if (event.target === formDialog) formDialog.close() })

  const daySummaryDialog = document.getElementById('day-summary-dialog')
  daySummaryDialog.addEventListener('click', (event) => { if (event.target === daySummaryDialog) daySummaryDialog.close() })
  document.getElementById('day-summary-close').onclick = () => daySummaryDialog.close()
  document.getElementById('day-summary-close-2').onclick = () => daySummaryDialog.close()
  document.getElementById('day-summary-copy').onclick = async () => {
    const view = state.daySummaryView
    if (!view?.entries?.length) return
    const text = view.entries.map((entry) => `### ${entry.workspace}\n\n${entry.summary || ''}`).join('\n\n')
    try {
      await navigator.clipboard.writeText(text)
      const button = document.getElementById('day-summary-copy')
      button.textContent = '已复制'
      setTimeout(() => { button.textContent = '复制' }, 1500)
    } catch {
      window.alert('复制失败，请手动选择文本')
    }
  }

  const initialParams = new URLSearchParams(location.search)
  if (initialParams.get('mode') === 'week') state.mode = 'week'
  if (initialParams.get('q')) {
    state.keyword = initialParams.get('q')
    keywordInput.value = state.keyword
    clearButton.style.display = 'block'
  }
  modes.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.mode === state.mode))
  initSummaryUi({ state, esc, todayStr, reload: load })
  initSyncUi({ esc, reload: load })
  initLoadDbUi()
  load()
