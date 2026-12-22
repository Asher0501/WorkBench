# Workbench HTTP API 契约

Base URL: `http://127.0.0.1:8765`

所有 `/api/*` 响应统一使用 envelope：

```json
{ "ok": true, "data": {} }
```

```json
{ "ok": false, "error": { "message": "..." } }
```

- 成功时 HTTP 2xx，失败时 4xx/5xx。
- `Content-Type: application/json`。
- 写接口要求请求头 `Content-Type: application/json`。
- 删除操作必须显式确认。

---

## Health

```http
GET /api/health
```

```json
{
  "ok": true,
  "data": { "time": "2026-12-11T09:00:00.000Z" }
}
```

## Projects

```http
GET /api/projects
```

```json
{
  "ok": true,
  "data": {
    "projects": [
      {
        "id": "project-a",
        "name": "项目 A（显示名，来自 projects.name）",
        "short_label": "project a",
        "color": "#2f6fed",
        "soft": "#e4edff"
      }
    ]
  }
}
```

## Items

### 列表

```http
GET /api/items?from=2026-12-01&to=2026-12-31&project=project-a&status=待办&q=对比
```

所有参数可选。

```json
{
  "ok": true,
  "data": {
    "items": [
      {
        "id": 1,
        "date": "2026-12-03",
        "project_id": "project-a",
        "summary": "WSL 从零全链路复核",
        "detail": "...",
        "note": "...",
        "status": "已完成",
        "created_at": "2026-12-10 14:42:15",
        "updated_at": "2026-12-10 14:42:15"
      }
    ]
  }
}
```

### 新增

```http
POST /api/items
Content-Type: application/json

{
  "date": "2026-12-13",
  "project_id": "project-a",
  "summary": "整理性能对比表",
  "detail": "手机 vs 桌面同口径",
  "note": "来源 session-...",
  "status": "待办"
}
```

`project_id`、`detail`、`note` 可为 `null`。成功返回 `201`。

```json
{ "ok": true, "data": { "item": {} } }
```

### 单条

```http
GET /api/items/1
```

### 修改

```http
PATCH /api/items/1
Content-Type: application/json

{ "status": "进行中", "note": "补充证据路径" }
```

`patch` 只接受：`date / project_id / summary / detail / note / status`。

### 删除

```http
DELETE /api/items/1?confirm=1
```

不带 `confirm=1` 返回 `400`。

```json
{ "ok": true, "data": { "deleted": {} } }
```

### 批量应用变更提案

```http
POST /api/items/apply-plan
Content-Type: application/json

{
  "operations": [
    { "op": "create", "item": { "date": "2026-12-13", "summary": "...", "status": "待办" } },
    { "op": "update", "id": 1, "patch": { "status": "已完成" } },
    { "op": "delete", "id": 2 }
  ],
  "confirm_deletes": true
}
```

- 一个事务内执行，失败整批回滚。
- 包含 `delete` 时必须 `confirm_deletes: true`。
- 成功后写审计日志。

```json
{ "ok": true, "data": { "count": 3, "results": [] } }
```

---

## Sessions

### 检查会话更新

```http
POST /api/sessions/check
Content-Type: application/json

{ "mark": false }
```

`mark` 默认 `true`，即更新“上次检查时间”。返回所配置工作区根目录（`WORKBENCH_PROJECT_ROOT`）下、未归档的会话。响应另含 `project_root` 与 `project_root_label`。

```json
{
  "ok": true,
  "data": {
    "checked_at": "...",
    "previous_checked_at": "...",
    "total": 9,
    "updated": 9,
    "sessions": [
      {
        "id": "session-...",
        "title": "CUDA与Vulkan工程复现",
        "workspace": "project-a",
        "project_id": "project-a",
        "updated_at": "...",
        "has_update": true
      }
    ]
  }
}
```

### 总结配置

```http
GET /api/sessions/summary-config
```

返回 provider、`day_prompt`、`plan_prompt`、`api_key_configured`、配置路径；不返回 Key。

### 读取已保存的每日总结文本（copy 用）

```http
GET /api/sessions/summary-text?ids=session-a,session-b
```

返回 `data.entries`、`data.days`、`data.summary`。`summary` 是后端按 `display_date + workspace` 拼接的 canonical 文本，前端复制按钮使用它，不再本地拼接。

### 日期列表（选择总结日期）

```http
GET /api/sessions/dates?ids=session-a,session-b
```

返回 `data`：

```json
{
  "last_record_date": "2026-12-14",
  "last_summary_date": null,
  "last_item_date": "2026-12-14",
  "max_sessions": 5,
  "sessions": [
    { "id": "session-...", "title": "示例会话", "workspace": "project-a", "last_summarized_date": "2026-12-01" }
  ],
  "last_summarized_dates": { "session-...": "2026-12-01" },
  "default_dates": ["2026-12-14", "2026-12-15", "2026-12-16"],
  "dates": [
    {
      "date": "2026-12-14",
      "sessions": [
        { "id": "session-...", "title": "示例会话", "workspace": "project-a", "message_count": 8, "new_messages": 0, "last_summarized_date": "2026-12-01" }
      ],
      "message_count": 8,
      "new_messages": 0,
      "summarized": false,
      "has_new_messages": false,
      "default_selected": true
    }
  ]
}
```

默认勾选规则：`last_record_date = max(最新每日总结来源日期, 日历最后一条事项日期)`；默认勾选该日期本身及之后的日期；两者都没有时全部勾选。`max_sessions` 是下一步允许选的会话上限（日期列表本身可以汇总全部会话）。

> 第一页只展示日期；`sessions` / `message_count` 等会话信息只在选完日期后的第二页展示。

### 按日期/工作区总结

```http
POST /api/sessions/summarize
Content-Type: application/json

{
  "ids": ["session-..."],
  "dates": ["2026-12-02", "2026-12-03"],
  "mode": "incremental"
}
```

- `mode`: `incremental`（默认）或 `full`
- 只有 `dates` 里的日期参与总结
- 每个 `(session, date)` 单独保存 `last_seq` checkpoint
- 每个 `(source_date, workspace)` 保存一条每日总结
- 无新增时 `no_changes: true`，不调用模型，仍返回已保存的每日总结
- `mode: "full"` 忽略这些日期已有 checkpoint，全量重算

返回 `data`：

```json
{
  "incremental": true,
  "mode": "incremental",
  "no_changes": false,
  "new_message_count": 2,
  "updated_days": 1,
  "model_calls": 1,
  "timing": { "total_ms": 1980, "prepare_ms": 420, "engine_ms": 1500, "save_ms": 60 },
  "summary": "## 2026-12-08\n\n### project-a\n...",
  "entries": [
    {
      "id": 12,
      "source_date": "2026-12-08",
      "display_date": "2026-12-08",
      "workspace": "project-a",
      "summary": "当日工作区总结",
      "delta_summary": "本次新增总结",
      "new_messages": 2,
      "updated": true,
      "source_session_ids": ["session-..."]
    }
  ],
  "days": [
    {
      "date": "2026-12-08",
      "updated": true,
      "new_messages": 2,
      "workspaces": ["同上 entries 结构"]
    }
  ]
}
```

- `entries` 是每日总结编辑器的数据源。
- `days` 按 `display_date` 分组。
- `summary` 是按日期/工作区拼接的文本，供复制和生成变更。
- 多个日期会按 `max_dates_per_call`（默认 3）分批调用模型；批次之间按 `max_concurrent_calls`（默认 2）并发。
- 同步接口同样受 `summary-lock` 保护；同一 `(session, date)` 并发请求返回 400。
- 没有 DSH / 项目目录时，`/api/sessions/*` 的会话扫描结果为空；`/api/day-summaries` 与 `/api/items` 仍可用。
- 后台任务失败时 `job.error` 返回原因；取消返回 `cancelled`；不会写入半截总结。
- `timing` 拆分总耗时：`prepare_ms`（读日志/拼 prompt/后处理）、`engine_ms`（模型调用）、`save_ms`（写库）；仅用于接口/调试，前端不展示。
- 首次总结只要求 `summary`；增量更新同时返回 `delta_summary` + `summary`。
- 如模型输出被截断（`finish_reason=length`），明确报错而不是返回半截 JSON。
- 生成成功后写审计 `day_summary_generate`（只记 session/日期/工作区，不记正文）。
- 同一 `(session, date)` 同时只允许一个总结请求；进程内锁冲突时返回 400，提示稍后重试。

### 读取全部每日总结（DB-only）

```http
GET /api/day-summaries?from=2026-12-01&to=2026-12-31
```

返回 `{ entries, days, summary }`，直接从 `day_summaries` 读取，**不扫描 DSH、不依赖会话配置**。`from`/`to` 可选，按 `display_date` 过滤。前端日历点击「总结」标签时用单日范围读取当天内容。

```http
GET /api/day-summaries/marks
```

返回 `{ marks: { "2026-12-21": 2, "2026-12-22": 1 } }`，按展示日期统计总结数量，不含正文；日历加载时用于显示「总结」标签。

### 编辑每日总结

```http
PATCH /api/day-summaries/12
Content-Type: application/json
{
  "display_date": "2026-12-09",
  "summary": "手工修改后的当日总结"
}
```

- 只能改 `display_date` 和 `summary`
- `source_date` 和 checkpoint 不变
- 目标日期已有同工作区总结时返回 `409`
- 成功返回 `{ "entry": { ... } }`；写审计 `day_summary_edit`
- 生成新总结时也会检查展示日期冲突（同 `display_date + workspace` 唯一）

### 后台总结任务

前端使用后台任务接口；同步 `/api/sessions/summarize` 仍保留兼容。

```http
POST /api/sessions/summarize-jobs
{
  "ids": ["session-..."],
  "dates": ["2026-12-14"],
  "mode": "incremental"
}
```

返回 `202`：

```json
{
  "job": {
    "id": "uuid",
    "status": "queued",
    "progress_current": 0,
    "progress_total": 0,
    "dates": ["2026-12-14"],
    "error": null
  }
}
```

状态：`queued → running → done | error | cancelled`。

```http
GET /api/sessions/summarize-jobs/:id
```

- `running` 时带 `progress_current/progress_total`（按日期批次计数）
- `done` 时 `result` 是完整 summary 响应（同 `/api/sessions/summarize`）
- 服务重启会把未完成任务标为 `error`（服务重启，任务中断）

```http
POST /api/sessions/summarize-jobs/:id/cancel
```

- `queued` 直接取消；`running` 会 abort 模型调用/CLI 子进程
- 已取消任务不写 day summary；取消后状态为 `cancelled`

### 生成变更提案

```http
POST /api/sessions/plan
Content-Type: application/json

{
  "ids": ["session-..."]
}
```

返回 `data.operations`（create/update/delete）、`current_items`、`date_context`。
提案**不会自动写库**，需要前端编辑/勾选后调用 `apply-plan`。

- 总结文本由后端从已保存的 `day_summaries` 生成；`summary` 字段仅作为没有 day summary 时的旧接口兼容 fallback
- 日期判断不再重新解析日志：允许日期 = 日期缓存里的活跃日期 ∪ 已编辑每日总结的 `display_date`
- `selected_sessions[].active_dates` 为 `[{ "date": "2026-12-14", "count": 2 }]`；另返回 `display_dates`
- 只有 create 的日期不在上述集合时，才会带 `date_warning: true`

### 同步 / 加载 DB

通用接口，不区分机器角色。当前 DB 可以导出快照、直接加载另一份 Workbench DB 合并，也可以完全替换当前 DB。

| 操作 | 接口 | 行为 |
|---|---|---|
| 同步 DB（合并） | `POST /api/sync/import` | 三方合并，本机独有保留，冲突按策略处理，自动备份 `pre-sync-*` |
| 加载 DB（替换） | `POST /api/sync/load-db` | 完全采用上传 DB；生成新 device_id；自动备份 `pre-load-*`；重开连接 |

```http
GET /api/sync/status
```

返回：`device_id`、`format`、`schema_version`、`counts`、`sources`、`last_import`、`last_conflicts`。

```http
GET /api/sync/export
```

返回 `{ bundle, filename }`；`bundle` 是完整快照（`format`, `schema_version`, `bundle_id`, `source_device`, `records`, `checksum`）。

```http
POST /api/sync/import
{ "bundle": { ... }, "dry_run": true, "conflict_policy": "local" }
```

或直接加载 DB 文件（前端上传；base64）：

```http
POST /api/sync/import
{ "db_base64": "U1FMaXRl...", "filename": "other.db", "dry_run": true, "conflict_policy": "local" }
```

- `conflict_policy`: `local`（默认，冲突保留本机）或 `incoming`（冲突采用导入）
- `dry_run`：在事务内试算后回滚，不写数据/基线/历史/冲突表
- 来源 DB 需含 `uid` 和 `sync_meta.device_id`；旧库用新版打开一次即可
- 来源文件不会被修改；直接加载 DB 时会复制 DB/WAL/SHM 到临时目录读取
- `bundle` 的 `schema_version` 不能高于本机；checksum 校验失败会拒绝
- 不能导入本机自己 device 的快照/DB

返回：

```json
{
  "ok": true,
  "dry_run": true,
  "conflict_policy": "local",
  "source_device": "device-...",
  "bundle_id": "...",
  "backup": null,
  "stats": {
    "items": { "added": 1, "updated": 0, "deleted": 0, "unchanged": 0, "conflicts": 0 },
    "day_summaries": { "added": 0, "updated": 0, "deleted": 0, "unchanged": 0, "conflicts": 1 },
    "projects": { "added": 0, "updated": 0, "deleted": 0, "unchanged": 0, "conflicts": 0 },
    "added": 1, "updated": 0, "deleted": 0, "unchanged": 0, "conflicts": 1,
    "conflict_policy": "local"
  },
  "conflicts": [
    {
      "kind": "day_summaries",
      "uid": "src-day",
      "field": "display_date",
      "reason": "unique_conflict",
      "resolution": "local",
      "base": null,
      "local": { "...": "本机占用记录" },
      "incoming": { "...": "导入记录" }
    }
  ],
  "base_updated": false
}
```

- 同步内容：`items`、`projects`、`day_summaries`；不同步运行态/任务/迁移/审计/密钥
- `items` / `projects` 字段级三方合并；`day_summaries` 整条记录合并
- 默认策略 `local`：冲突保留本机，`local`/`incoming`/`base` 为三方值；被唯一槽位/UID/项目引用挡住的导入记录不推进对应基线，移除本机阻塞后可重新导入重试
- 策略 `incoming`：冲突采用导入；被撞槽的本机独有每日总结让位；被删除的项目清空本机 `project_id` 引用；冲突仍写入报告
- 本机独有记录不会因为导入方没有而被删除；只有基线中存在、导入方明确删除的记录才会删除本机对应记录
- 基线按来源 `device_id` 分别保存；同一快照重复导入是幂等的
- 正式合并在事务中执行；写前备份到 `data/backups/pre-sync-*.db`；写审计 `sync_import`

### 加载 DB（完全替换）

```http
POST /api/sync/load-db
{ "db_base64": "U1FMaXRl...", "filename": "other.db" }
```

- 仅接受 SQLite 数据库文件；会先校验 `quick_check`、必要表、迁移到当前 schema
- 当前 DB 先 `VACUUM INTO` 备份到 `data/backups/pre-load-*.db`
- 关闭当前连接 → 用上传 DB 整体替换当前 DB 文件 → 重开连接；未完成 job 标记中断
- 新 DB 生成新的本机 `device_id`；保留该 DB 自带的内容/基线/历史
- 返回 `{ loaded: true, counts, device_id, backup }`
- 失败时不会写入半截数据；替换阶段失败会尝试用 `pre-load-*` 恢复

---

## 错误码

| HTTP | 场景 |
|---|---|
| 400 | 参数/日期/状态/删除确认/模型输出格式错误 |
| 404 | 事项或接口不存在 |
| 405 | 方法不允许 |
| 409 | 移动每日总结的展示日期时，目标日期已有同工作区总结 |
| 413 | 请求体过大 |
| 415 | 写请求 Content-Type 不是 JSON |
| 500 | 未预期错误 |
| 502/其他 | 上游模型 API 错误（由 provider 抛出） |
