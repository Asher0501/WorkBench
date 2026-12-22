export function parseJsonObject(text, label) {
  const cleaned = String(text || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim()
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error(`${label}：AI 没有返回 JSON`)
  try {
    return JSON.parse(cleaned.slice(start, end + 1))
  } catch (error) {
    throw new Error(`${label}：AI 返回的 JSON 无法解析 (${error.message})`)
  }
}
