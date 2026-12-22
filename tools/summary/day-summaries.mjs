/**
 * 每日总结对外入口（保持旧的 import 路径稳定）：
 * - day-options.mjs  日期列表 / 默认基线 / 日期缓存关联
 * - day-generate.mjs 选日期后的 prompt、模型调用、checkpoint 与 day summary 写入
 * - day-store.mjs    day summary 读取、编辑、文本拼接、审计
 */
export { listSummaryDates } from './day-options.mjs'
export { summarizeSessionsByDate } from './day-generate.mjs'
export {
  updateDaySummary,
  readDaySummaryEntries,
  readAllDaySummaryEntries,
  readDaySummaryMarks,
  readDaySummaryRows,
  readEntriesForSessions,
  buildSummaryText,
  buildDaysPayload,
} from './day-store.mjs'
