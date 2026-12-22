const PROJECT_PALETTE = [
  { color: '#2f6fed', soft: '#e4edff' },
  { color: '#0f9d8a', soft: '#d9f4ef' },
  { color: '#7a5af8', soft: '#ece8ff' },
  { color: '#c77c0a', soft: '#fdf0d9' },
  { color: '#d6456b', soft: '#fde6ec' },
  { color: '#0e8fa8', soft: '#def4f8' },
  { color: '#6f8f2f', soft: '#eef4dc' },
]

/** 短标签默认取 id 去掉常见数字前缀；可在 config/summary.json 的 project_labels 覆盖。 */
function shortLabelOf(id, overrides) {
  if (overrides && overrides[id]) return String(overrides[id])
  return id.replace(/^\d+_/, '').replace(/[-_]+/g, ' ') || id
}

export function listProjects(db, { labels = null } = {}) {
  const overrides = labels && typeof labels === 'object' ? labels : null
  const rows = db.prepare('SELECT * FROM projects ORDER BY priority, id').all()
  return rows.map((project, index) => {
    const palette = PROJECT_PALETTE[index % PROJECT_PALETTE.length]
    return {
      ...project,
      short_label: shortLabelOf(project.id, overrides),
      color: palette.color,
      soft: palette.soft,
    }
  })
}
