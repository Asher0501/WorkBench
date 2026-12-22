import { api } from './api.js'

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary)
}

export function initLoadDbUi() {
  const openButton = document.getElementById('load-db-open')
  const dialog = document.getElementById('load-db-dialog')
  const fileInput = document.getElementById('load-db-file')
  const applyButton = document.getElementById('load-db-apply')
  const nameNode = document.getElementById('load-db-name')
  const errorNode = document.getElementById('load-db-error')
  let pending = null

  function reset() {
    pending = null
    fileInput.value = ''
    applyButton.disabled = true
    nameNode.textContent = ''
    errorNode.hidden = true
    errorNode.textContent = ''
  }

  function open() {
    reset()
    dialog.showModal()
  }

  async function handleFile() {
    const file = fileInput.files?.[0]
    pending = null
    applyButton.disabled = true
    errorNode.hidden = true
    if (!file) { nameNode.textContent = ''; return }
    nameNode.textContent = `已选择：${file.name}（${(file.size / 1024).toFixed(1)} KB）`
    try {
      const buffer = await file.arrayBuffer()
      const head = new TextDecoder().decode(new Uint8Array(buffer).subarray(0, 16))
      if (head !== 'SQLite format 3\u0000') throw new Error('不是有效的 SQLite 数据库文件')
      pending = { base64: arrayBufferToBase64(buffer), filename: file.name }
      applyButton.disabled = false
    } catch (error) {
      errorNode.textContent = error.message
      errorNode.hidden = false
      window.alert(error.message)
    }
  }

  async function apply() {
    if (!pending) return
    if (!window.confirm('加载 DB 会完全替换本机当前数据（事项、每日总结、项目、同步基线/历史）。\n操作前会自动备份当前 DB。\n确认继续？')) return
    applyButton.disabled = true
    errorNode.hidden = true
    try {
      const result = await api.loadDb(pending.base64, pending.filename)
      window.alert(`加载完成：事项 ${result.counts.items} / 每日总结 ${result.counts.day_summaries} / 项目 ${result.counts.projects}。\n原 DB 已备份到：${result.backup}\n页面将重新加载。`)
      window.location.reload()
    } catch (error) {
      errorNode.textContent = `加载失败：${error.message}`
      errorNode.hidden = false
      applyButton.disabled = false
      window.alert(error.message)
    }
  }

  openButton.onclick = open
  document.getElementById('load-db-close').onclick = () => dialog.close()
  document.getElementById('load-db-close-2').onclick = () => dialog.close()
  dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close() })
  fileInput.onchange = handleFile
  applyButton.onclick = apply
}
