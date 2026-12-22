import { existsSync, readFileSync } from 'node:fs'

/** 解析 KEY=VALUE 的 .env；不展开变量，不执行命令。 */
export function parseEnvFile(path) {
  const result = {}
  if (!existsSync(path)) return result
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return result
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const index = trimmed.indexOf('=')
    if (index <= 0) continue
    const key = trimmed.slice(0, index).trim()
    let value = trimmed.slice(index + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    if (key) result[key] = value
  }
  return result
}

/** 只补充尚未设置的变量，不覆盖 shell 里显式传入的值。 */
export function loadEnvFile(path) {
  if (!existsSync(path)) return false
  for (const [key, value] of Object.entries(parseEnvFile(path))) {
    if (process.env[key] === undefined || process.env[key] === '') process.env[key] = value
  }
  return true
}
