const API_BASE = globalThis.__WORKBENCH_API_BASE__ || ''
const JSON_HEADERS = { 'Content-Type': 'application/json' }

async function request(path, options = {}) {
  const response = await fetch(`${API_BASE}${path}`, options)
  let payload = {}
  try { payload = await response.json() } catch {}
  if (!response.ok) {
    const error = payload.error
    const message = typeof error === 'string' ? error : error?.message
    throw new Error(message || `HTTP ${response.status}`)
  }
  return payload.data ?? payload
}

function jsonRequest(path, method, payload) {
  return request(path, { method, headers: JSON_HEADERS, body: JSON.stringify(payload) })
}

export const api = {
  health: () => request('/api/health'),
  listProjects: () => request('/api/projects'),

  listItems(range = {}) {
    const params = new URLSearchParams()
    if (range.from) params.set('from', range.from)
    if (range.to) params.set('to', range.to)
    if (range.project) params.set('project', range.project)
    if (range.status) params.set('status', range.status)
    if (range.q) params.set('q', range.q)
    const query = params.toString()
    return request(`/api/items${query ? `?${query}` : ''}`)
  },
  getItem: (id) => request(`/api/items/${id}`),
  createItem: (input) => jsonRequest('/api/items', 'POST', input),
  updateItem: (id, patch) => jsonRequest(`/api/items/${id}`, 'PATCH', patch),
  deleteItem: (id) => request(`/api/items/${id}?confirm=1`, { method: 'DELETE' }),
  applyPlan: (operations, confirmDeletes = false) => jsonRequest('/api/items/apply-plan', 'POST', {
    operations,
    confirm_deletes: confirmDeletes,
  }),

  checkSessions: () => request('/api/sessions/check', { method: 'POST' }),
  sessionDates: (ids) => request(`/api/sessions/dates?ids=${encodeURIComponent(ids.join(','))}`),
  daySummaries: ({ from, to } = {}) => {
    const params = new URLSearchParams()
    if (from) params.set('from', from)
    if (to) params.set('to', to)
    const query = params.toString()
    return request(`/api/day-summaries${query ? `?${query}` : ''}`)
  },
  daySummaryMarks: () => request('/api/day-summaries/marks'),
  syncStatus: () => request('/api/sync/status'),
  syncExport: () => request('/api/sync/export'),
  syncImport: (payload) => jsonRequest('/api/sync/import', 'POST', payload),
  loadDb: (dbBase64, filename) => jsonRequest('/api/sync/load-db', 'POST', { db_base64: dbBase64, filename }),
  summaryText: (ids) => request(`/api/sessions/summary-text?ids=${encodeURIComponent(ids.join(','))}`),
  summarizeSessions: (ids, { dates, full = false, mode } = {}) => jsonRequest('/api/sessions/summarize', 'POST', {
    ids,
    dates,
    full,
    mode,
  }),
  startSummaryJob: (ids, { dates, mode } = {}) => jsonRequest('/api/sessions/summarize-jobs', 'POST', { ids, dates, mode }),
  getSummaryJob: (id) => request(`/api/sessions/summarize-jobs/${encodeURIComponent(id)}`),
  cancelSummaryJob: (id) => request(`/api/sessions/summarize-jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  planSessions: (ids) => jsonRequest('/api/sessions/plan', 'POST', { ids }),
  summaryConfig: () => request('/api/sessions/summary-config'),
  updateDaySummary: (id, patch) => jsonRequest(`/api/day-summaries/${id}`, 'PATCH', patch),
}
