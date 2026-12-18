# 01 — 总体架构

状态：Draft v0.1 · 最后更新：2026-12-18

## 1. 目的与范围

RigChat 是一个本地优先的 AI 工作台，形态接近 OpenCode / Codex 的桌面版：

- 流式对话、多会话、可恢复的历史
- Agent 工具调用（文件读写、检索）与人工审批
- 本地知识库（RAG）、skills 匹配、长期记忆
- 单用户、离线可用；Cloud 同步是后续阶段

本文定义系统边界、组件职责、关键流程与横切关注点。具体接口与数据结构见 `specs/`。

## 2. 目标与非目标

### 目标

| ID | 目标 | 度量 |
| --- | --- | --- |
| G-1 | 流式体验 | 首 token 到达 UI 的额外延迟 < 100ms（不含模型） |
| G-2 | 本地持久化 | 重启后会话、工具结果、引用完整恢复 |
| G-3 | 安全工具执行 | 写文件/执行命令必须经审批或会话级授权 |
| G-4 | 可替换存储 | 向量/会话存储通过 trait 隔离，SQLite ↔ Postgres 不改编排层 |
| G-5 | 可测试 | Agent 流程可用 cassette 回放，CI 无网络、无密钥 |
| G-6 | 可观测 | 每次 run 有状态、用量、耗时、工具调用记录 |

### 非目标（v1）

- 多用户、账号体系、Cloud 同步
- 浏览器端部署（架构预留，不实现）
- 移动端
- 多 agent swarm / 自动编排市场
- 插件市场与第三方工具分发

## 3. 系统上下文

```
┌────────────────────────────── Tauri 应用进程 ──────────────────────────────┐
│                                                                            │
│  React renderer (webview)                                                  │
│  ├─ 会话列表 / 消息流 / 工具卡片 / 审批弹窗 / 引用面板 / 设置               │
│  └─ 只发 IPC，不持有密钥、不访问文件系统、不直连数据库                       │
│        ▲  Channel<UiEvent>              │ invoke(command)                   │
│        │                                ▼                                  │
│  src-tauri（Rust）                                                          │
│  ├─ Commands：会话 CRUD、start_run、cancel_run、approve_tool、ingest…       │
│  ├─ RunManager：run 生命周期、审批 broker、事件序列号                        │
│  └─ Sidecar supervisor（M4）：Postgres 进程、端口、健康检查                 │
│        │                                                                   │
│  ┌─────┴──────────────┬───────────────────┬─────────────────────────────┐  │
│  ▼                    ▼                   ▼                             ▼  │
│ app-agent            app-core           app-store                     app-rag
│ (Rig 0.47)           (领域类型)         (SQLite/PG repository)        (ingest/search)
│  │                    │                   │                             │  │
│  └─────── Gemini API ─┘                   └──── SQLite(WAL) ────────────┘  │
│                                             或 Postgres sidecar (127.0.0.1) │
└────────────────────────────────────────────────────────────────────────────┘
```

## 4. 组件与职责

### 4.1 `ui/`（React + TypeScript）

- 渲染会话、消息块（text/reasoning/tool_call/tool_result/image/citation）
- 订阅 `Channel<UiEvent>`，按 `runId` 分发；不做业务状态推断
- 审批交互：approve once / approve for session / deny
- 设置：模型、温度、审批策略、知识库目录
- **MUST NOT**：持有 API key、直接访问 `fetch` Gemini、读写本地文件、连接数据库
- Markdown 渲染必须过滤原始 HTML；代码高亮、diff 组件本地打包

### 4.2 `src-tauri/`

- 暴露 tauri commands，做参数校验与错误映射
- `RunManager`：`HashMap<RunId, RunHandle>`；每个 run 一个 tokio task
- 审批 broker：工具调用挂起 → 通知 UI → 等待决策（oneshot）
- 会话级授权缓存（进程内，不落盘；重启失效）
- 事件序号：每个 run 单调递增 `seq`，UI 用于去重与断线补齐
- 单实例锁；启动时做数据库完整性与未完成 run 的对账
- Sidecar supervisor（M4）：见 `specs/06-storage-sidecar.md`

### 4.3 `app-core/`

- 领域类型：`Session`、`Message`、`Block`、`Run`、`ToolExecution`、`UiEvent`、错误码
- 配置结构（serde），不依赖 Tauri
- 纯函数：消息组装、token 估算、引用格式化、路径校验策略

### 4.4 `app-store/`

- Repository trait：
  - `SessionRepo`、`MessageRepo`、`RunRepo`、`ToolExecutionRepo`
  - `KnowledgeRepo`（documents/chunks/skills/memories）
- 实现：`SqliteStore`（v1）、`PostgresStore`（M4）
- 迁移：`sqlx::migrate!`；启动时自动执行；失败即拒绝启动并提示恢复
- SQLite 配置：WAL、`foreign_keys=ON`、`busy_timeout=5s`、`synchronous=NORMAL`
- 所有写入在单 writer 连接上串行；读取用独立连接池

### 4.5 `app-agent/`（Rig 集成）

- 构建 `Gemini` client 与 `Model<GenerateContent>`
- `AgentBuilder`：preamble 组装、工具注册、`default_max_turns`、temperature
- 流式桥：`agent.prompt(...).stream()` → `MultiTurnStreamItem` → `UiEvent`
- Hooks：
  - `on_dispatch` → 审批 / 审计（`DispatchAction::{Proceed, Patch, Deny}`）
  - `on_completion_call` → 请求补丁（模型路由、动态上下文）
  - `on_model_select` → 模型选择（后续）
- 工具实现：`#[rig_tool]`，但所有文件/进程操作走 `ToolRuntime` 以便沙箱与测试
- 取消：drop stream + 取消标志；工具执行需响应取消
- 不含 DB 逻辑；通过 trait 读取历史与写入结果

### 4.6 `app-rag/`

- 摄取：目录扫描、`.gitignore` 规则、hash 去重、增量更新
- 切分：文档段落/标题；代码按行（后续 tree-sitter）
- 嵌入：Gemini `gemini-embedding-001`，1536 维，批处理与限流
- 检索：向量 + FTS 混合，RRF 融合，引用生成
- Skills：front-matter 解析、描述嵌入、匹配与激活
- 记忆：摘要、事实条目、跨会话召回

### 4.7 `app-db/`（M4 起，可选）

- Postgres 二进制/扩展的资源管理；`initdb`、启动、停止、健康检查
- 端口探测、密码生成与 Keychain 存储
- 升级前备份、迁移编排

## 5. 关键流程

### 5.1 发送消息（流式）

```
UI ──start_run(sessionId, text)──▶ src-tauri
                                     │ 1. 校验；写入 user message；创建 run(status=running)
                                     │ 2. 读取历史 + 摘要 + 检索上下文
                                     │ 3. 构建 agent，spawn task
                                     ▼
                              app-agent: prompt().stream()
                                     │ 4. 每个 item 映射为 UiEvent{seq}
                                     └──── Channel<UiEvent> ──▶ UI 增量渲染
                                     │ 5. FinalResponse → 写 assistant message、usage、run=completed
                                     └──── run_finished ─────▶ UI 收尾、刷新会话列表
```

约束：

- 用户消息必须在调用模型前落库（崩溃也能看到问题）
- assistant 消息以 `status=streaming` 落库，结束时更新为 `complete`/`error`/`cancelled`
- 文本按 part 累积；最终消息内容来自 `PromptResponse.messages`（权威），流式文本只用于展示

### 5.2 工具审批

```
Rig turn → tool call → on_dispatch hook
                         │ 策略：只读自动 / 写入与执行需审批
                         ├─ 自动：Proceed
                         └─ 需审批：写 tool_execution(status=pending)
                                    emit approval_required
                                    等待 approve_tool/deny_tool（oneshot）
                                      ├─ approve → Proceed（可记会话级授权）
                                      └─ deny → Deny(ErrorReport{kind: Denied})
```

超时（默认 10 分钟）视为拒绝，但 run 不终止，模型会收到拒绝结果。

### 5.3 取消

- `cancel_run(runId)`：设置取消标志 → drop stream → 终止等待中的审批（视为拒绝并取消）
- 工具执行必须支持取消：shell 子进程 kill 进程组；文件操作检查标志
- run 状态置 `cancelled`，保留已产生的 partial 内容

### 5.4 启动与崩溃恢复

1. 获取单实例锁；打开数据库；执行迁移
2. 扫描 `runs.status IN (running, waiting_approval)` → 标记 `interrupted`
3. UI 提供"重试/丢弃"操作；v1 不自动续跑（durable run 见 M7）
4. 校验向量维度与 embedding 模型版本；不一致则禁用检索并提示重建索引

### 5.5 知识摄取

- 前台可触发；任务写入 `ingestion_jobs`，后台执行，进度事件推送
- 幂等：`content_hash` 不变则跳过；文件删除 → 软删除文档并清理向量
- 失败重试 3 次，指数退避；单文件失败不阻塞整批

## 6. 并发与状态模型

- 同一会话同一时间最多一个 active run；UI 层禁止并发发送
- 不同会话可并行 run（共享连接池与限流器）
- 事件通道：每个 run 独立 `Channel`；`seq` 从 1 单调递增
- DB 写入：所有写操作经 `store` actor（mpsc）串行化，避免 SQLite busy
- 限流：Gemini 请求层面做并发上限（默认 4）与 429 退避

## 7. 安全模型

| 资产 | 风险 | 控制 |
| --- | --- | --- |
| Gemini API key | 泄漏到 webview/日志 | 仅 Rust 读取；Keychain 存储；日志 redact |
| 工作区文件 | 越权读写 | canonicalize + workspace 前缀校验；拒绝符号链接逃逸；大小上限 |
| Shell | 任意命令执行 | 默认禁用；M7 开启需审批 + 命令白名单 + 超时 + 进程组 kill |
| 本地数据库 | 其他本机进程 | Postgres 仅 127.0.0.1 + scram；SQLite 文件 0600 |
| 渲染内容 | XSS | Markdown 禁 HTML；链接外开；CSP 限制 |

## 8. 失败模式

| 场景 | 行为 |
| --- | --- |
| Gemini 429/5xx | 指数退避重试，最多 2 次；UI 显示重试中；仍失败则 run failed |
| 达到 max turns | `PromptError::MaxTurns` → 保留历史，提示提高上限或简化任务 |
| 工具执行失败 | 失败结果回传模型；run 继续；UI 标红 |
| 未知工具调用 | 默认使 run 失败；提示模型能力/工具配置问题 |
| SQLite busy | 5s 超时后返回 `DB_BUSY`；写队列重试一次 |
| Sidecar 未就绪 | 禁用依赖功能并提示；不回退到另一个存储（避免分叉） |
| 崩溃 | 启动对账，标记 interrupted；不丢已提交消息 |

## 9. 可观测性与测试

- `tracing`：span 覆盖 run、turn、tool call；记录模型、token、延迟
- 本地日志滚动保留 7 天；默认不记录 prompt/内容（可开关）
- `rig-cassette`：录制真实流量，CI 回放；覆盖流式、工具、结构化输出
- 单元测试：路径校验、事件映射、分块、RRF、迁移
- 集成测试：临时 SQLite；M4 起 testcontainers Postgres
- UI：Playwright + mock IPC（见 `specs/07-roadmap.md`）

## 10. 假设与约束

- Rig 0.47.2 的 API 以当前锁定版本为准；`MultiTurnStreamItem` 等类型可能随升级变化，桥接层必须隔离
- Gemini 模型会下线（`gemini-2.5-flash` 已发生），模型清单必须运行时可查
- 首发 macOS；Windows 需要 sidecar 与路径策略的额外验证
- 单用户本地场景优先于多租户
