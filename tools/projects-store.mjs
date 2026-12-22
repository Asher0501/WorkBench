const PROJECT_PALETTE = [
  { color: '#2f6fed', soft: '#e4edff' },
  { color: '#0f9d8a', soft: '#d9f4ef' },
  { color: '#7a5af8', soft: '#ece8ff' },
  { color: '#c77c0a', soft: '#fdf0d9' },
  { color: '#d6456b', soft: '#fde6ec' },
  { color: '#0e8fa8', soft: '#def4f8' },
  { color: '#6f8f2f', soft: '#eef4dc' },
]

const PROJECT_SHORT_LABELS = {
  '01_3d-bbs': '3D-BBS',
  '02_fastRua': 'Fast-RUA',
}

export function listProjects(db) {
  const rows = db.prepare('SELECT * FROM projects ORDER BY priority, id').all()
  return rows.map((project, index) => {
    const palette = PROJECT_PALETTE[index % PROJECT_PALETTE.length]
    return {
      ...project,
      short_label: PROJECT_SHORT_LABELS[project.id] || project.id,
      color: palette.color,
      soft: palette.soft,
    }
  })
}
