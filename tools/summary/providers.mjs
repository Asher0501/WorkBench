import { spawn } from 'node:child_process'
import { WORKBENCH_ROOT } from '../db.mjs'
import { envFilePath, loadEnv } from '../env.mjs'

export function callCli(config, prompt, { signal } = {}) {
  const cli = config.cli || {}
  const command = String(cli.command || (process.platform === 'win32' ? 'claude.cmd' : 'claude'))
  const args = Array.isArray(cli.args) ? cli.args.map(String) : ['-p']
  const timeoutMs = Number(cli.timeout_ms) || 180000
  const useShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(command)

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('总结已取消'))
      return
    }
    const child = spawn(command, args, {
      cwd: WORKBENCH_ROOT,
      windowsHide: true,
      shell: useShell,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      fn(value)
    }
    const onAbort = () => {
      child.kill()
      finish(reject, new Error('总结已取消'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => {
      child.kill()
      finish(reject, new Error(`CLI 总结超时（${timeoutMs}ms）`))
    }, timeoutMs)
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8') })
    child.on('error', (error) => finish(reject, new Error(`CLI 启动失败: ${error.message}`)))
    child.on('close', (code) => {
      if (code !== 0) {
        finish(reject, new Error(`CLI 退出码 ${code}: ${(stderr || stdout).slice(-800)}`))
        return
      }
      const summary = stdout.trim()
      if (!summary) {
        finish(reject, new Error(`CLI 没有输出: ${stderr.slice(-500)}`))
        return
      }
      finish(resolve, summary)
    })
    child.stdin.end(prompt)
  })
}

export async function callApi(config, prompt, { signal } = {}) {
  loadEnv()
  const api = config.api || {}
  const baseUrl = String(api.base_url || 'https://api.deepseek.com').replace(/\/+$/, '')
  const model = String(api.model || 'deepseek-chat')
  const keyEnv = String(api.api_key_env || 'DEEPSEEK_API_KEY')
  const key = process.env[keyEnv]
  if (!key) throw new Error(`未设置 API Key：请在 ${envFilePath()} 写入 ${keyEnv}=sk-...，保存后重试（无需重启）`)
  const timeoutMs = Number(api.timeout_ms) || 180000
  const maxTokens = Number(api.max_tokens) || 8192
  const jsonMode = api.json_mode !== false
  const payload = {
    model,
    temperature: 0.2,
    max_tokens: maxTokens,
    messages: [
      { role: 'system', content: config.system },
      { role: 'user', content: prompt },
    ],
  }
  if (jsonMode) payload.response_format = { type: 'json_object' }
  if (signal?.aborted) throw new Error('总结已取消')
  const requestSignal = signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), signal]) : AbortSignal.timeout(timeoutMs)

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify(payload),
    signal: requestSignal,
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`API ${response.status}: ${text.slice(0, 800)}`)
  let data
  try { data = JSON.parse(text) } catch { throw new Error(`API 响应不是 JSON: ${text.slice(0, 400)}`) }
  const choice = data.choices?.[0]
  const content = choice?.message?.content
  if (choice?.finish_reason === 'length') {
    throw new Error(`AI 输出被截断（finish_reason=length，max_tokens=${maxTokens}），请减少日期/会话或调大 max_tokens`)
  }
  if (typeof content !== 'string' || !content.trim()) throw new Error('API 没有返回总结内容')
  return { summary: content.trim(), model, finishReason: choice?.finish_reason || null }
}
