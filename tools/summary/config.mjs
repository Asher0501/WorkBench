import { existsSync, readFileSync } from 'node:fs'
import { WORKBENCH_ROOT } from '../db.mjs'
import { envFilePath, loadEnv } from '../env.mjs'
import { summaryConfigPath, summaryExamplePath } from '../paths.mjs'

export const CONFIG_PATH = summaryConfigPath()

function activeConfigPath() {
  if (existsSync(CONFIG_PATH)) return CONFIG_PATH
  const example = summaryExamplePath()
  if (existsSync(example)) return example
  return CONFIG_PATH
}

export function loadConfig() {
  const configPath = activeConfigPath()
  let config
  try {
    config = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''))
  } catch (error) {
    throw new Error(`读取总结配置失败: ${configPath} (${error.message})`)
  }
  const provider = config.provider || 'none'
  if (!['cli', 'api', 'none'].includes(provider)) {
    throw new Error(`provider 必须是 cli / api / none: ${provider}`)
  }
  return {
    provider,
    system: String(config.system || '你是工作记录助手，只基于提供的会话内容总结。'),
    context: String(config.context || ''),
    planPrompt: String(config.plan_prompt || ''),
    dayPrompt: String(config.day_prompt || '请按本地日期分组总结每天的工作。每个日期单独输出；只总结本次新增内容，不要重复上次当日总结；同时把增量合并成当日累计总结。'),
    maxSessions: Number(config.max_sessions) || 5,
    maxCharsPerDay: Number(config.max_chars_per_day) || 4000,
    maxTotalChars: Number(config.max_total_chars) || 80000,
    maxDatesPerCall: Number(config.max_dates_per_call) || 3,
    maxConcurrentCalls: Number(config.max_concurrent_calls) || 2,
    maxTokens: Number(config.api?.max_tokens) || 8192,
    jsonMode: config.api?.json_mode !== false,
    projectLabels: config.project_labels && typeof config.project_labels === 'object' ? config.project_labels : {},
    cli: config.cli || {},
    api: config.api || {},
  }
}

export function summaryConfigInfo() {
  const config = loadConfig()
  loadEnv()
  return {
    provider: config.provider,
    system: config.system,
    context: config.context,
    plan_prompt: config.planPrompt,
    day_prompt: config.dayPrompt,
    max_sessions: config.maxSessions,
    max_chars_per_day: config.maxCharsPerDay,
    max_total_chars: config.maxTotalChars,
    max_dates_per_call: config.maxDatesPerCall,
    max_concurrent_calls: config.maxConcurrentCalls,
    max_tokens: config.maxTokens,
    json_mode: config.jsonMode,
    project_labels: config.projectLabels,
    api_key_env: config.api.api_key_env || 'DEEPSEEK_API_KEY',
    api_key_configured: Boolean(process.env[config.api.api_key_env || 'DEEPSEEK_API_KEY']),
    env_path: envFilePath(),
    config_path: activeConfigPath(),
  }
}
