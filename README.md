# WorkBench — 极简事项日历

> **v1.0.1** · **SQLite 是唯一事实源；前端是一份最小 Web 日历；`items` 一套模型；CLI 和 HTTP 共用同一个 store。**

本地单进程的个人工作记录工具：月/周日历管理事项，可从 DSH 会话生成每日总结，支持在多台机器之间合并或加载数据库。零 npm 依赖，只需要 Node 24+。

## 功能一览

| 模块 | 能做什么 |
|---|---|
| 日历 | 月/周视图，事项三种状态形状，关键字过滤，点击详情，右键添加/修改/删除 |
| 每日总结 | 日历上有总结的日期显示「总结」标签，点击查看/复制 |
| 会话总结 | 从 DSH 会话按日期/工作区生成总结；后台任务、进度、取消 |
| 总结转变更 | AI 根据总结生成新增/修改/删除提案，人工编辑勾选后应用 |
| 同步 DB | 从另一份 `.db` 或 JSON 快照合并；冲突可选保留本机或采用导入 |
| 加载 DB | 完全替换为所选 `.db`，自动备份 |
| 工具 | `doctor` / `backup` / `restore` / `sync:*` CLI |

## 工作区根目录

会话扫描只看**一个根目录**下的项目，不再写死。默认是 Workbench 同级的 `workspace/`：

```text
Documents/
├── WorkBench/          # 本仓库
└── workspace/          # 默认工作区根目录
    ├── project-a/
    └── project-b/
```

三种修改方式，优先级从高到低：

1. 环境变量 `WORKBENCH_PROJECT_ROOT=/path/to/your/projects`
2. `.env` 里的 `WORKBENCH_PROJECT_ROOT=./my-projects`（相对路径按 Workbench 目录解析）
3. 不设置 → 使用 `../workspace`

会话的 `project_id` 是工作区根目录下的**一级子目录名**；没有子目录时用根目录名作为工作区名。`npm run doctor` 会打印当前生效的根目录和可总结会话数。

## 记录范围

- 只记录**工作区根目录**下的项目工作。
- Workbench 自身不记录。

> 仓库可以放在任意位置；`WORKBENCH_PROJECT_ROOT` 的相对路径**按本仓库目录解析**，所以仓库移动后（例如放进某个子目录）记得同步调整该值。

## 启动

已安装 Node 24+ 后，在本目录执行：

```bash
cd WorkBench
npm start
```

打开 `http://127.0.0.1:8765`。停止按 `Ctrl+C`。

Windows 也可以双击 **`app/start.cmd`**（后台启动 + 打开浏览器；`stop.cmd` 停止；日志在 `app/logs/`）。macOS / Linux 直接 `npm start`。

> 公开仓库只包含代码/模板/文档；个人数据文件（DB、`.env`、`config/summary.json`、备份、截图）已被 `.gitignore` 排除，见下方“公开仓库与数据迁移”。

## 只带 DB 换机器继续用

不需要 DSH 也能继续使用已有数据：

1. 旧机器上停服务后执行 `npm run backup`，得到 `data/backups/workbench-*.db`；或直接复制 `data/workbench.db`（建议用备份工具，确保 WAL 已合并）。
2. 新机器 clone 仓库后执行：

```bash
cd WorkBench
cp .env.example .env                 # 可选：只有要用 API 总结时才需要 Key
npm run restore -- path/to/workbench-xxxx.db
npm run doctor
npm start
```

3. 打开页面即可看到原事项；有总结的日期在日历上显示「总结」标签，点击即可查看/复制，不依赖 DSH。

**没有 DSH 时：** 事项增删改、日历总结查看/复制正常；「从会话生成总结」会提示找不到 DSH 会话；不能生成新会话总结，也不能从总结生成变更（需要会话上下文）。config 未创建时会自动回退到 `config/summary.example.json`。

数据文件说明：

| 文件/目录 | 是否进 Git | 换机器怎么办 |
|---|---|---|
| `data/workbench.db` | 否 | `npm run backup` / `npm run restore` |
| `.env` | 否 | 复制并填 API Key |
| `config/summary.json` | 否 | 复制 `config/summary.example.json` 后按需修改 |
| `~/.dsh`、工作区根目录 | 否 | 只有需要“会话”功能时才需要同步 |
| `data/backups/`、`data/sync/`、`data/audit.log`、`mockups/` | 否 | 私有数据，不要提交 |

> **从 GitHub 克隆时**：仓库默认不包含 `.env`、`config/summary.json` 和 `data/*.db`。按上面「新机器初始化」复制 `.env.example`，并按需复制 `config/summary.example.json`；有现成 DB 时用「加载 DB」或 `npm run restore`。

## 同步 DB 与加载 DB

工具栏有两个入口：

| 按钮 | 行为 | 用途 |
|---|---|---|
| **同步 DB** | 合并；保留本机独有记录；冲突按策略处理 | 两台机器数据合并 |
| **加载 DB** | **完全替换**；本机数据/同步基线/历史变成所选 DB 的内容 | 直接用另一份 DB 作为当前库 |

两者都不区分机器角色，也不假设哪边敏感；来源文件只读，不会修改。

- **加载 DB** 只接受 SQLite `.db/.sqlite`，操作前自动备份为 `data/backups/pre-load-*.db`，加载后生成新的本机 `device_id`，页面自动刷新
- 加载会整体替换 DB 文件（包括同步基线/历史、session 缓存/checkpoint、job 表等）；未完成的 job 会在重启后标记为中断；需要更干净的加载可先用来源 DB 的备份
- 后续仍可从来源 DB「同步 DB」：首次同步因 uid 相同会对齐基线，不会重复插入
- **同步 DB** 接受 `.db` 或 JSON 快照，预检后合并，操作前备份为 `data/backups/pre-sync-*.db`
- 如果只是想把另一台机器的数据合过来，用「同步 DB」；如果想把当前库整个换成另一份 DB，才用「加载 DB」

### 同步 DB（合并）

任意一个 Workbench 数据库都可以：

- 直接选择另一份 `workbench.db` 作为来源
- 或选择本机导出的 JSON 快照
- 预检后合并到当前 DB；来源文件不会被修改

```bash
npm run sync:status
npm run sync:export -- path/to/snapshot.json     # 可选：导出 JSON 快照
npm run sync:import -- other.db --dry-run        # 预检 .db 或 .json
npm run sync:import -- other.db                  # 合并（默认冲突保留本机）
npm run sync:import -- other.db --prefer-incoming  # 冲突采用导入
```

前端：点「同步」→ 选择 `.db` 或 `.json` → 自动预检 → 选择冲突处理策略 →「执行合并」。服务运行时请用页面导入；CLI 检测到服务运行会拒绝。合并前自动备份到 `data/backups/pre-sync-*.db`。

### 冲突处理策略

| 策略 | 行为 |
|---|---|
| 保留本机（默认） | 两边都改/删同一记录时保留本机值；报告冲突；被唯一槽位挡住的导入记录不推进基线，移除本机阻塞后重新导入会重试 |
| 采用导入 | 冲突时使用导入值；本机被唯一槽位挡住的记录让位；项目被导入删除时清除本机事项的 `project_id` 引用；冲突仍会报告 |

不会因为“导入方没有”就删除本机独有记录；只有基线里曾经同步过、导入方明确删除的记录才会删除本机对应记录。

### 合并规则

| 情况 | 结果 |
|---|---|
| 导入方新增、本机没有 | 导入 |
| 本机未改、导入方修改 | 采用导入 |
| 本机已改、导入方未改 | 保留本机 |
| 两边改不同字段（事项/项目） | 自动合并字段 |
| 两边改同一字段 | 冲突；按策略处理 |
| 本机删除、导入方未改 | 保持删除，不复活 |
| 本机删除、导入方修改 | 冲突；按策略处理 |
| 本机修改、导入方删除 | 冲突；按策略处理 |
| 导入方删除、本机未改 | 删除本机的对应来源记录 |
| 每日总结日期槽位/唯一键冲突 | 冲突；按策略处理 |
| 导入方删除项目、本机仍有事项引用 | 冲突；保留本机策略保留项目；采用导入策略删除项目并清空引用 |

- `items` / `projects`：字段级三方合并
- `day_summaries`：整条记录合并，避免拼接出半段总结
- 删除判断依赖本机保存的“上次来源快照”基线，不使用本机时间戳
- 基线按来源 `device_id` 分开保存；同一份 DB 反复加载不会重复插入
- 首次加载时，如果本机已有手工复制的同名记录，因 uid 不同会被视作本机独有记录，可能产生重复；建议先确定一份基线再合并

### 同步范围

| 表 | 同步 | 说明 |
|---|---|---|
| `items` | 是 | 事项 |
| `projects` | 是 | 项目定义（名称/状态/优先级） |
| `day_summaries` | 是 | 每日总结；按记录合并 |
| `session_check` / `session_date_cache` / `session_day_checkpoints` | 否 | 本机 DSH 运行态 |
| `summary_jobs` | 否 | 本机任务 |
| `schema_migrations` / `audit.log` / `.env` / config | 否 | 本机代码与密钥 |

### 数据和备份

- 来源 DB 需要带有 `uid` 和 `sync_meta.device_id`（新版 Workbench 打开过一次即可；旧库会先自动迁移）
- 直接选择正在写入的源 DB 时，建议先停源服务或使用 `npm run backup` 生成的快照；读取时会复制 DB/WAL/SHM 到临时目录，但跨进程同时写入仍可能拿到不一致状态
- 来源 DB 或 JSON 快照包含事项、项目、每日总结；不包含运行态、`.env`、密钥
- 本机 `sync_sources` 保存基线，`sync_imports` 保存导入历史，`sync_conflicts` 保存冲突值
- 同步包、基线、冲突记录、`pre-sync-*` 备份都可能包含敏感数据；`data/sync/` 已被 `.gitignore` 排除
- 产品不判断哪份数据敏感；导出、传输和保存请自行按数据敏感级别管理

## 事项模型

只保留一个 `items` 表：

| 字段 | 含义 |
|---|---|
| `id` | 主键 |
| `date` | 日期 `YYYY-MM-DD` |
| `project_id` | 项目，可为空 |
| `summary` | **简述** |
| `detail` | **详情** |
| `note` | **备注** |
| `status` | **待办 / 进行中 / 已完成** |
| `created_at / updated_at` | 时间戳 |

状态在后台只是普通字段；前端按状态换形状：

- **待办**：虚线胶囊 + 复选框
- **进行中**：实线卡片 + 项目色左条
- **已完成**：灰底扁平条 + 绿色对勾

## 前端

- 月 / 周两种视图
- 关键字过滤：输入后实时显示/隐藏事项
- **点击事项**：弹出三字段详情（简述 / 详情 / 备注）
- **右键日期格**：只显示「添加事项」
- **右键事项卡**：显示「修改 / 删除」
- **每日总结标记**：日历里有总结的日期显示「总结」小标签（多个工作区显示数量）；点击打开只读弹窗查看当天各工作区总结，可复制
- **从会话生成总结**：工具栏按钮，先选日期、再选会话，交给配置的总结引擎；每天按工作区合并总结；生成完打开结果弹窗，可编辑日期/内容/复制，并可「生成变更」
- **总结转变更**：在生成结果弹窗里点「生成变更」，AI 返回新增/修改/删除提案；字段可编辑，勾选后批量应用
- 添加/修改表单直接写 `items`；删除有确认

## CLI 命令

在 WorkBench 目录下执行（`items.mjs` 与 HTTP 共用同一套校验）：

```bash
# 新增
node tools/items.mjs add --date 2026-12-15 \
  --summary "补性能对比表" --detail "补齐手机 vs 桌面口径" --note "证据在 results/" --status 待办

# 查询（默认当前月，可指定范围 / 状态 / 关键字）
node tools/items.mjs list --from 2026-12-01 --to 2026-12-31
node tools/items.mjs list --status 待办 --q 对比

# 单条
node tools/items.mjs show --id 1

# 修改（只传要改的字段）
node tools/items.mjs update --id 1 --status 进行中 --detail "已补一半"

# 删除（必须 --confirm）
node tools/items.mjs delete --id 1 --confirm

# 环境 / 备份 / 恢复 / 同步
npm run doctor
npm run backup
npm run restore -- path/to/workbench-xxxx.db
npm run sync:status
```

## HTTP 接口

| 方法 | 路径 | 作用 |
|---|---|---|
| `GET` | `/api/items?from=&to=` | 列表；可选 `status/project/q` |
| `GET` | `/api/items/:id` | 单条 |
| `POST` | `/api/items` | 新增 |
| `PATCH` | `/api/items/:id` | 修改 |
| `DELETE` | `/api/items/:id?confirm=1` | 删除；必须带 `confirm=1` |
| `GET` | `/api/projects` | 项目与配色 |
| `POST` | `/api/sessions/check` | 扫描工作区根目录下的 DSH 会话，返回是否有更新；默认更新“上次检查时间” |
| `GET` | `/api/sessions/summary-config` | 当前总结引擎配置（不返回密钥） |
| `GET` | `/api/sessions/summary-text?ids=a,b` | 读取已保存的每日总结并拼成 canonical 文本（复制用） |
| `GET` | `/api/sessions/dates?ids=a,b` | 列出所选会话的日期、消息数、已总结状态和默认增量勾选 |
| `POST` | `/api/sessions/summarize` | 同步总结（兼容接口）；body `{ "ids": [...], "dates": [...], "mode": "incremental" }` |
| `POST` | `/api/sessions/summarize-jobs` | 启动后台总结任务；返回 `job`（前端使用） |
| `GET` | `/api/sessions/summarize-jobs/:id` | 查询任务状态/进度/结果（`done` 时带完整结果） |
| `POST` | `/api/sessions/summarize-jobs/:id/cancel` | 取消 queued/running 任务 |
| `GET` | `/api/sync/status` | 本机数据量、来源、device、最近导入和冲突 |
| `GET` | `/api/sync/export` | 导出本机全量 JSON 快照 |
| `POST` | `/api/sync/import` | 合并导入：body 传 `bundle`（JSON 快照）或 `db_base64`（DB 文件），可选 `dry_run`、`conflict_policy` |
| `POST` | `/api/sync/load-db` | 完全替换当前 DB；body `{ "db_base64": "...", "filename": "other.db" }` |
| `GET` | `/api/day-summaries/marks` | 日历用：按展示日期返回总结数量，不含正文 |
| `GET` | `/api/day-summaries?from=&to=` | 读取已保存每日总结（可选日期范围；不依赖 DSH） |
| `PATCH` | `/api/day-summaries/:id` | 修改每日总结的展示日期/内容；只改展示日期，不改来源日期 |
| `POST` | `/api/sessions/plan` | 用已保存的每日总结生成 CRUD 变更提案；body `{ "ids": [...] }` |
| `POST` | `/api/items/apply-plan` | 应用勾选/编辑后的变更；body `{ "operations": [...], "confirm_deletes": false }` |
| `GET` | `/api/health` | 健康检查 |

新增/修改请求体：

```json
{
  "date": "2026-12-15",
  "project_id": "project-a",
  "summary": "补性能对比表",
  "detail": "补齐手机 vs 桌面口径",
  "note": "证据在 07_results",
  "status": "待办"
}
```

`PATCH` 只需传要改的字段。

### 检查会话 / 从会话生成

在工具栏点击 **「从会话生成总结」**，后端读取：

```text
~/.dsh/storages/workspace.json
~/.dsh/storages/session_projcache/sessions/session-*.json
~/.dsh/sessions/.../session.v4.jsonl.zstd（只取文件时间）
```

- 只列工作区根目录下的会话（默认 `../workspace`，可用 `WORKBENCH_PROJECT_ROOT` 覆盖）
- 隐藏归档会话
- 判断“有更新”：`updated_at > 上次检查时间`
- 第一次检查全部算新发现；之后只标上次检查后有变化的
- 只读 DSH 元数据（标题/时间/turns/steps），不解析对话正文，不修改 DSH 文件
- `POST /api/sessions/check` 可传 `{ "mark": false }` 只看不更新检查时间

### 按日期增量总结

流程：

```text
从会话生成总结 → 日期 → 会话 → 生成每日总结 → 结果弹窗（编辑/复制）→ 生成变更
```

1. **日期选择（第一步）**
   - 点「从会话生成总结」后**先显示日期列表**，不先要求选会话
   - 第一页只显示日期，不显示会话名/消息数；选完日期后再进入第二页选会话
   - 日期范围：有更新的会话；如果当前没有“有更新”的会话，则用全部会话
   - 默认勾选：先取**最后有记录日期**，默认勾选**该日期本身及之后**（包含最后一天）；没有任何记录时全部勾选
   - 「最后有记录日期」= 最新的每日总结来源日期 与 日历里最后一条事项日期，两者取较晚者；两个都没有时算无记录
   - 例如：最后记录日是 2026-12-14，默认勾选 12-14、12-15…；12-14 当天也会包含
   - 可选「全量重算所选日期」，忽略 checkpoint 重新总结
   - 第二页只列出所选日期里有消息的会话，一次最多 5 个

2. **每日总结粒度**
   - 一天下**每个工作区一条合并总结**（不是每个会话一条）
   - 例如 12-16 的 project-a 下多个会话合并成一条；project-b 单独一条

3. **编辑每日总结**
   - 每条可改：展示日期、总结内容
   - 保存即可持久化；改日期只改 `display_date`
   - 来源消息日期 `source_date` 和 checkpoint 不变
   - 目标日期已有同工作区总结时拒绝并提示冲突

4. **增量 checkpoint**
   - `session_day_checkpoints` 按 `(session, date)` 保存 `last_seq`
   - `day_summaries` 按 `(source_date, workspace)` 保存每日总结
   - 只读取该日期 `seq > last_seq` 的新消息
   - 新的输入 = 该日期/工作区上次总结 + 新消息
   - 没有新消息的日期不调用模型，保留原总结
   - 默认勾选包含最后记录日当天；若该日没有新消息，选中也不会触发模型

5. **生成变更**
   - 使用当前编辑后的每日总结，按日期分组交给 plan
   - 编辑了展示日期后，生成的事项日期也以编辑后的展示日期为准

示例：

```text
2026-12-16
  project-a        [展示日期可改] [总结内容可改] [保存]
  project-b        [展示日期可改] [总结内容可改] [保存]
2026-12-17
  ...
```

“生成变更”使用按日期分组的累计总结，AI 可据此生成对应日期的事项。

### 后台任务与并发

- 前端「开始总结」走后台 job：`POST /api/sessions/summarize-jobs`，定时轮询状态
- 按钮显示批处理进度（如 `总结中…（1/2）`）；运行中「改日期」变成「取消总结」
- 取消会 abort 正在进行的模型调用/CLI 子进程；已取消任务不写库
- 一个 job 内多个日期批次默认最多 2 路并发（`max_concurrent_calls`）
- 同一 `(session, date)` 同时只允许一个总结（进程内锁）
- 服务重启时未完成任务会被标记为 `error`（任务中断），不会假装还在运行
- `summary_jobs` 持久化状态、进度和结果；任务完成后前端读取 `result` 展示总结
- 旧的同步接口 `/api/sessions/summarize` 仍保留，供脚本/兼容调用

### 性能与耗时

- 日期列表按会话日志的 `mtime + size` 缓存到 `session_date_cache`，只解析日期/seq，不拼正文；日志没变时不会重复解压
- 首次构建 12 个会话的日期索引约 0.8s（冷缓存）；命中缓存约 7ms；只有日志变化的会话会重新解析
- `plan` 使用日期缓存 + 每日总结编辑后的展示日期，不再重新解析日志；改过展示日期后生成的 create 不会被误报日期警告
- 总结接口返回 `timing`：`prepare_ms`（读日志/拼 prompt）、`engine_ms`（模型调用）、`save_ms`（写库）、`total_ms`；仅用于接口/调试排查，不显示在前端
- 日期解析是 Workbench 本地 API；模型生成是 DeepSeek 等外部 API，两者耗时可按 `timing` 分开看

> 升级说明：旧表（`days/results/issues/evidence/todos/ledger_items/schedule/sessions/session_summaries/session_day_summaries`）已归档到 `data/backups/legacy-tables-*.json` 并从主库删除；迁移前另有完整 DB 快照。每日 checkpoint 现在存于 `session_day_checkpoints`。

### 数据迁移与备份

`tools/db.mjs` 使用 `schema_migrations` 逐条执行迁移：

1. `core-schema`：创建核心表（`items` / `day_summaries` / `session_date_cache` / `session_day_checkpoints`）
2. `copy-session-day-checkpoints`：旧 `session_day_summaries` → `session_day_checkpoints`
3. `archive-legacy-tables`：将旧表导出为 `data/backups/legacy-tables-<timestamp>.json`，再删除旧表
4. `summary-jobs`：创建 `summary_jobs` 表（后台总结任务）
5. `sync`：给 items/day_summaries 加 `uid` 并回填；创建 `sync_meta` / `sync_sources` / `sync_imports` / `sync_conflicts`

- 每次迁移在事务里执行；备份写入失败则回滚，不会删表
- 旧库迁移前额外用 `VACUUM INTO` 做了完整 DB 快照：`data/backups/workbench-pre-cleanup-*.db`
- `migrate_items.mjs` 是历史脚本；旧表归档后只会提示无需迁移

### 会话总结配置

编辑 [config/summary.example.json](config/summary.example.json)（复制为本地 `config/summary.json` 后修改；`config/summary.json` 不进 Git）：

```json
{
  "provider": "api",
  "system": "你是工作记录助手，只基于提供的会话内容总结。",
  "context": "这些会话来自配置的工作区根目录，用于工作记录与周复盘。",
  "plan_prompt": "把总结转成 CRUD JSON 提案；create 日期必须来自会话活跃日期或已编辑的展示日期。",
  "day_prompt": "按本地日期分组；每个日期单独输出，只总结新增并合并当日累计总结。",
  "max_chars_per_day": 4000,
  "max_sessions": 5,
  "max_total_chars": 80000,
  "max_dates_per_call": 3,
  "max_concurrent_calls": 2,
  "cli": { "args": ["-p"], "timeout_ms": 180000 },
  "api": {
    "base_url": "https://api.deepseek.com",
    "model": "deepseek-chat",
    "api_key_env": "DEEPSEEK_API_KEY",
    "timeout_ms": 180000,
    "max_tokens": 8192,
    "json_mode": true
  }
}
```

- `provider`: `cli`（本机 Claude CLI）、`api`（OpenAI 兼容接口，如 DeepSeek）、`none`（禁用）
- `cli.command` 不填时按平台用 `claude.cmd`（Windows）或 `claude`（macOS/Linux）；可显式覆盖
- `context` / `system` / `day_prompt` / `plan_prompt`：自定义上下文和总结/提案要求，会随选中的会话一起发送
- `project_labels`：项目短标签覆盖表，例如 `{ "my-project": "MyProj" }`；不配置时短标签取项目 id 去掉数字前缀
- 发送前会移除 DSH 注入的 `<system-reminder>` 块，避免把工作区指令当成用户内容
- API Key **不写进配置文件**，从 `api_key_env` 指定的环境变量读取
- 推荐把 [.env.example](.env.example) 复制为 `.env`，写入：
  ```text
  DEEPSEEK_API_KEY=sk-...
  ```
  `.env` 只在本地读取；改完保存后直接重试，不用重启 Workbench
- 路径类变量也可以写进 `.env`：`DSH_HOME`、`WORKBENCH_PROJECT_ROOT`、`WORKBENCH_DB`、`WORKBENCH_SUMMARY_CONFIG`、`WORKBENCH_PORT`（相对路径按 WorkBench 目录解析）；shell 里显式设置的变量优先
- 没有本地 `config/summary.json` 时，会自动回退到 `config/summary.example.json`
- 也可以设置系统环境变量 `DEEPSEEK_API_KEY` 后重启服务
- 「从会话生成总结」→ 选日期 → 选会话 →「开始总结」；开始前会把选中日期/会话的截取内容发给总结引擎
- 一次最多 5 个会话、总原文最多 80k 字符
- 日期按 `max_dates_per_call`（默认 3）分批调用模型，避免单次输出过长导致 JSON 被截断
- DeepSeek API 默认启用 `json_mode`（JSON Output）和 `max_tokens: 8192`；其他 OpenAI 兼容接口如不支持 JSON mode，可设 `"json_mode": false`
- `plan_prompt` 控制「生成变更」的 JSON 提案指令；返回的操作在应用前可手工修改

### 总结转 CRUD

文字总结弹窗里点「生成变更」：

1. 后端把总结 + 当前 items 快照 + 会话活跃日期交给模型，要求返回 JSON：
   - `create`：新增 item，日期优先取对应会话的活跃日期或已编辑的展示日期
   - `update`：按 id 修改字段
   - `delete`：按 id 删除
2. 前端展示提案，日期和字段可直接编辑
3. 删除默认不勾选，应用时二次确认
4. 只把勾选的操作提交到 `POST /api/items/apply-plan`
5. `applyItemPlan` 在一个事务里执行，失败整批回滚，并写审计日志

AI 不会直接写数据库；所有变更必须经过预览和勾选确认。

## 代码结构

```text
WorkBench/
├── app/
│   ├── serve.mjs              # 组装：HTTP server + 路由 + 静态资源
│   ├── http/
│   │   ├── json.mjs           # JSON 响应 / 请求体 / Content-Type
│   │   ├── static.mjs         # 静态文件、MIME、路径校验
│   │   └── errors.mjs
│   ├── routes/
│   │   ├── meta.mjs           # /api/health, /api/projects
│   │   ├── items.mjs          # items CRUD + apply-plan
│   │   ├── sessions.mjs       # 日期列表 / 会话检查 / summary-text / 总结 / 变更提案
│   │   └── day-summaries.mjs  # 每日总结编辑 + DB-only 历史列表
│   ├── static/
│   │   ├── index.html         # 只放结构和弹窗
│   │   ├── css/app.css
│   │   ├── js/
│   │   │   ├── api.js         # 前端唯一 API client
│   │   │   ├── app.js         # 日历 / 表单 / 菜单
│   │   │   ├── summary-ui.js  # 初始化 + 模块装配
│   │   │   ├── summary-sessions.js  # 日期 / 会话选择流程
│   │   │   ├── summary-editor.js    # 每日总结编辑 / 复制
│   │   │   ├── summary-plan.js      # 变更提案 / 应用
│   │   │   ├── sync-ui.js           # 同步 DB（合并 / 冲突策略）
│   │   │   └── load-db-ui.js        # 加载 DB（完全替换）
│   ├── start.cmd / start.ps1
│   ├── stop.cmd / stop.ps1
│   └── logs/
├── tools/
│   ├── db.mjs                 # SQLite 连接 + 核心 schema + migrations（会先加载 .env）
│   ├── paths.mjs              # 路径/目录解析（相对 WorkBench）
│   ├── dotenv.mjs             # .env 解析
│   ├── env.mjs                # API Key 热读取
│   ├── doctor.mjs             # 本机环境检查（Node/DB/配置/DSH）
│   ├── backup.mjs             # WAL 安全导出 DB（VACUUM INTO）
│   ├── restore.mjs            # 停服务后恢复 DB
│   ├── sync-status.mjs        # 同步状态
│   ├── sync-export.mjs        # 导出 JSON 快照
│   ├── sync-import.mjs        # 从 .db 或 .json 预检/合并
│   ├── items-store.mjs        # 唯一校验 + CRUD（CLI/HTTP 共用）
│   ├── items.mjs              # 命令行 CRUD
│   ├── projects-store.mjs     # 项目查询 + 项目色/短标签
│   ├── dsh-store.mjs          # DSH 会话目录/日志唯一适配器
│   ├── sessions-store.mjs     # 会话元数据扫描 + 更新判断
│   ├── session-summarizer.mjs # 对外入口（按日期总结 / plan）
│   ├── summary/
│   │   ├── config.mjs         # summary.json 配置（本地缺失时回退 example）
│   │   ├── transcripts.mjs    # 消息清洗/日期/按日分桶
│   │   ├── date-index.mjs     # 日期索引 + mtime/size 缓存
│   │   ├── scope.mjs          # 日期/会话校验
│   │   ├── day-store.mjs      # day_summaries 读写/编辑/文本拼接/审计
│   │   ├── day-options.mjs    # 日期列表 / 默认基线
│   │   ├── day-generate.mjs   # prompt / 分块 / 模型 / checkpoint 写入
│   │   ├── day-summaries.mjs  # 对外 facade
│   │   ├── jobs.mjs           # 后台总结 job / 进度 / 取消 / 重启恢复
│   │   ├── summary-lock.mjs   # 进程内并发锁
│   │   ├── providers.mjs      # CLI / API provider
│   │   └── json.mjs           # 模型 JSON 解析
│   ├── sync/
│   │   ├── bundle.mjs         # 快照格式 / 归一化 / checksum
│   │   ├── store.mjs          # 导出、直接读 DB、三方合并、冲突策略/基线
│   │   └── load.mjs           # 加载 DB：校验/迁移/备份/整体替换
│   ├── migrate_items.mjs      # 历史旧表迁移（旧表已归档后仅提示）
│   └── init_db.mjs
├── tests/
│   ├── items-store.test.mjs
│   ├── transcripts.test.mjs
│   ├── day-summaries.test.mjs
│   ├── summary-flow.test.mjs  # synthetic DSH + fake engine 集成
│   ├── summary-lock.test.mjs
│   ├── sync.test.mjs          # 双库三方合并、直接加载 DB、冲突策略/重试
│   ├── load-db.test.mjs       # 加载 DB：整体替换、备份、device_id、校验失败保护
│   ├── migration.test.mjs     # 旧库迁移 / 归档演练
│   └── http.test.mjs
├── docs/
│   └── api.md                # HTTP API 契约（envelope / 接口 / 错误码）
├── data/                     # 本地数据，*.db / backups / audit 已被 .gitignore 排除
│   ├── workbench.db
│   ├── backups/              # 旧表 JSON 归档、迁移前 DB 快照、手动备份
│   └── audit.log
├── config/
│   ├── summary.example.json  # 公开模板（无个人路径/命令）
│   └── summary.json          # 本地配置（.gitignore 排除）
├── .github/workflows/test.yml # CI：Ubuntu + Windows，Node 24
├── .gitignore
├── LICENSE
├── .env / .env.example
├── package.json
└── README.md
```

### 分层边界

- 浏览器只通过 HTTP 访问后端，不直接接触 SQLite / DSH。
- 前端所有 `fetch` 集中在 `static/js/api.js`，页面逻辑不再散落 API 路径。
- 所有 `/api/*` 使用统一 envelope：成功 `{ ok: true, data }`，失败 `{ ok: false, error: { message } }`；契约见 [docs/api.md](docs/api.md)。
- HTTP 层只做解析/校验/响应；业务逻辑在 `tools/*-store.mjs` 和 `tools/summary/`。
- CLI 和 HTTP 继续共用 `items-store.mjs`。
- `session-summarizer.mjs` 现在是薄入口，provider、transcript、config 已拆开。
- 仍是单进程、同源部署：这是本地单用户工具的有意选择，不引入 CORS/额外服务。

### 测试

```bash
cd WorkBench
npm test
```

或用 `node --test`（自动发现 `tests/*.test.mjs`）；仍然零依赖。

HTTP 测试会起一个临时端口的服务 + 临时 DB，不会碰真实 `data/workbench.db`。

## 旧数据

旧表已由 schema migration 归档到 `data/backups/legacy-tables-*.json` 并从主库删除；完整迁移前快照在 `data/backups/workbench-pre-cleanup-*.db`。

- 事项以 `items` 为唯一事实源
- 旧数据需要查阅时直接读 JSON 归档或 DB 快照
- `migrate_items.mjs` 仅作历史脚本；旧表归档后运行只会提示无需迁移；重新迁移也不再需要执行

## 公开仓库与数据迁移

这个仓库按**公开**方式组织：代码、模板、文档、测试进 Git；真实工作数据不进 Git。

**不进 Git（已由 `.gitignore` 排除）：**

- `.env`（API Key）
- `config/summary.json`（本机上下文/模型配置）
- `data/workbench.db`、`-wal`、`-shm`、`data/audit.log`
- `data/backups/`（含旧表归档、完整快照、pre-sync 备份）
- `data/sync/`（同步包、基线、冲突记录）
- `mockups/`（截图含真实会话标题）
- `app/logs/`、`node_modules/`

**新机器初始化：**

```bash
cd WorkBench
cp .env.example .env                         # 只有用 API/CLI 总结时需要 Key
cp config/summary.example.json config/summary.json   # 可选；不复制会自动用 example
npm run doctor
npm start
```

**迁移已有数据（不需要 DSH）：**

```bash
# 旧机器（建议停服务）
npm run backup                               # 或 npm run backup -- <目标.db>
# 把生成的 db 文件带到新机器；放在仓库外也可以
# 新机器
npm run restore -- <备份文件.db>
npm run doctor
npm start
```

- `backup` 使用 `VACUUM INTO`，会合并 WAL，文件可单独拷贝
- `restore` 会先检查服务是否在运行；运行中会拒绝恢复；并在替换前把当前 DB 另存
- 只复制 `workbench.db` 也可以，但应先停服务并确认不依赖 `-wal`；推荐用 backup/restore
- 没有 DSH 时：事项与日历总结标记正常；「从会话生成总结」与生成变更不可用
- 如果以后在新机器也接入 DSH：同步/安装 `~/.dsh` 与工作区根目录，必要时在 `.env` 设置 `DSH_HOME`、`WORKBENCH_PROJECT_ROOT`；`npm run doctor` 会检查会话数量与工作区根目录

## 安全边界

- 前端只绑定 `127.0.0.1`，没有登录；不要暴露公网。
- 公开仓库不包含 `.env`、DB、备份、截图；上传前先运行 `git status` 确认这些路径被忽略。
- `DELETE` 必须显式 `confirm=1` / `--confirm`。
- `items` 的 CLI 和 HTTP 共用 `items-store.mjs`，不会出现两套逻辑。
- 所有增删改写 `data/audit.log`（含 daily summary 生成/编辑，只记 id/日期/工作区，不记正文）；旧数据迁移前有 DB 快照。
- 备份回滚：`npm run restore -- <备份.db>`（需停服务）；或手动停服务 → 覆盖 `data/workbench.db` → 删除旧 `-wal` / `-shm` → 重启。

## 依赖

- Node.js 24（使用内置 `node:sqlite`）
- 零 npm 依赖、无 CDN
