# 02 — 架构决策记录（ADR）

状态：Draft v0.1 · 最后更新：2026-12-18

格式：每条决策记录 Context / Decision / Consequences / Alternatives。
标 **Proposed** 的条目尚未获得最终确认，但已按该方案编写规格。

---

## D-001 桌面壳：Tauri 2

**Context**：需要本地文件/进程访问、小体积、可签名分发的桌面应用；前端团队希望用 React + TS。

**Decision**：Tauri 2，Rust 后端承载全部敏感能力；不使用 Electron，也不起本地 HTTP server。

**Consequences**

- 打包体积小、内存占用低；Rust 与 agent 运行时同进程
- 需要处理 Tauri 2 的权限/能力配置、签名与公证
- Sidecar 与资源打包比 Electron 略繁琐（Postgres 见 D-005）

**Alternatives**：Electron（生态成熟但体积大、Node 后端与 Rust agent 割裂）；纯 Web（无法满足本地文件/密钥要求）。

---

## D-002 Agent 运行时：Rig 0.47

**Context**：需要在 Rust 内实现流式 agent loop、工具调用、hooks、结构化输出、会话记忆。

**Decision**：使用 Rig `0.47.2`，只取 `rig` facade（`reqwest`、`rustls`、`agent`、`derive`、后续 `sqlite`/`memory`）。

**Consequences**

- 省掉自研 loop、工具调度、provider 适配
- 锁定版本；升级需要回归（cassette + 集成测试）
- 0.47 与旧教程 API 差异大，团队需按当前文档/源码开发

**Alternatives**：自研 loop（可控但重复造轮子）；其他框架（生态/类型安全不如 Rig）。

---

## D-003 IPC：Tauri commands + Channel

**Context**：需要按 run 隔离的流式事件、可取消、无需网络端口。

**Decision**：

- 请求/响应：`#[tauri::command]`
- 流式：`tauri::ipc::Channel<UiEvent>`，每个 run 一个
- 取消：独立 command，作用于 `RunManager`

**Consequences**

- 无本地 HTTP/WebSocket；减少攻击面与端口冲突
- Cloud 版需要另写 HTTP/SSE adapter，但可复用 `RunService` trait
- Webview 无法直接调用模型，符合安全模型

**Alternatives**：本地 HTTP + SSE（便于 Cloud 复用，但增加端口、鉴权、防火墙问题）；全局 `emit`（无法按 run 隔离、易丢事件）。

---

## D-004 持久化基线：SQLite-first，Postgres 可选（Superseded by D-015）

**Context**：Postgres sidecar 是最高实现风险；桌面单用户的数据规模通常 < 5 万 chunk。

**Decision**：

- v1 使用 SQLite（WAL）+ FTS5 + `sqlite-vec`（经 `rig-sqlite`）
- 通过 `SessionRepo` / `KnowledgeRepo` / `VectorStoreIndex` trait 隔离
- Postgres sidecar 作为 M4 可选里程碑，触发条件见 `specs/06-storage-sidecar.md`
- 不同时双写；迁移用导出/导入，不做双存储

**Consequences**

- 打包零额外依赖、跨平台一致、启动快
- sqlite-vec 为精确 KNN（无 ANN），规模上限约 5–10 万 chunk
- Postgres 能力延后，但接口与 schema 已预留

**Alternatives**：PG-first（实现风险前置）；双存储（一致性复杂，不建议 v1）。

**待确认**：若坚持 PG-first，仅 `app-store`/`app-db` 与迁移计划变化，IPC/agent 规格不变。

---

## D-005 Postgres 连接：本地 TCP，而非 Unix socket（Accepted）

**Context**：Unix socket 有 `sun_path` 长度限制（macOS ~104 字节），Windows 不支持；用户已选择本地端口。

**Decision**：

- `listen_addresses='127.0.0.1'`，启动时探测空闲端口
- `scram-sha-256`，随机密码存 Keychain（开发环境可用 0600 文件）
- 仅 loopback；不监听 `0.0.0.0`
- 端口与 pid 写入应用运行目录，用于健康检查与清理

**Consequences**

- 跨平台一致，打包/调试简单
- 本机进程理论上可尝试连接，依赖强密码与 loopback 边界
- 端口冲突需要重试策略

**Alternatives**：Unix socket（更严格但平台受限）；嵌入式进程内数据库（非 Postgres）。

---

## D-006 v1 向量检索：sqlite-vec 精确 KNN + FTS5

**Context**：桌面语料规模有限；需要零运维、可打包。

**Decision**：

- 1536 维（Gemini MRL），cosine
- `SqliteVectorStore` + `sqlite-vec`；k ≤ 4096（Rig 封装限制）
- 混合检索：FTS5 + 向量，RRF 融合；不做 ANN
- 索引/模型版本入库，换模型必须重建

**Consequences**

- 检索延迟随 chunk 数线性增长；> 5 万 chunk 需评估迁移
- 过滤用 metadata/partition 列（sqlite-vec 限制：≤16 metadata、≤4 partition key）
- 打包无 C 依赖问题（sqlite-vec C 源码编入二进制）

**Alternatives**：LanceDB（Rust、ANN、嵌入式，可作为 M5 备选）；pgvector（M4）。

---

## D-007 历史与 RAG 的分工

**Context**：把全部历史 embed 后检索噪声大、成本高。

**Decision**：

- 工作上下文 = 最近 N 条 + 滚动摘要（`rig-memory` 或自研）
- 长期记忆 = 决策/事实/偏好条目，嵌入后语义召回
- 原始会话 = FTS 精确检索 + 摘要嵌入，不作为每轮默认上下文
- RAG 主要用于文档、skills、跨会话召回

**Consequences**

- token 成本可控；检索精度更高
- 需要摘要任务与记忆抽取任务（可用便宜模型）

**Alternatives**：全量历史向量化（不推荐）；纯窗口截断（会丢关键决策）。

---

## D-008 UI 事件协议：自定义 `UiEvent`

**Context**：Rig 的 `MultiTurnStreamItem` 已 serde camelCase，但属于框架内部类型。

**Decision**：定义 `UiEvent`（tag=`type`，camelCase），桥接层做映射；不把 Rig 类型直接暴露给前端。

**Consequences**

- Rig 升级不影响前端协议
- 映射层需测试覆盖所有事件
- 可裁剪 UI 不需要的细节（如 provider item）

**Alternatives**：直接转发 Rig 枚举（快，但耦合强）。

---

## D-009 工具审批：Hook + 进程内挂起（v1）

**Context**：需要在模型调用工具前询问用户。

**Decision**：

- `on_dispatch` hook 返回 `DispatchAction`
- 需审批时写 `tool_executions(status=pending)`，emit 事件，await oneshot
- 会话内"始终允许"只存内存，重启失效
- 后续（M7）迁移到可序列化 `AgentRun`，支持跨进程恢复

**Consequences**

- 实现简单、低延迟
- 应用崩溃会丢失 pending 审批（run 标记 interrupted）
- 工具执行与审批在同一进程内，需防止死锁（超时/取消路径）

**Alternatives**：一开始就做 durable run（复杂，但可跨重启恢复）。

---

## D-010 密钥与配置

**Context**：Gemini key 不能进入 webview。

**Decision**：

- 生产：macOS Keychain（`keyring` crate）；开发：`.env`/环境变量
- 配置（模型、温度、审批策略）存 SQLite `settings`
- 日志与错误信息统一 redact（复用 `rig::redact` 或自研正则）

**Consequences**

- 用户换机需重新输入 key；可提供导入/导出（加密）
- CI 使用环境变量 + cassette，不接触真实 key

**Alternatives**：把 key 存配置文件（简单但风险高）。

---

## D-011 产品命名：RigChat（Accepted）

**Context**：需要统一产品名、crate 名、bundle id 与目录/仓库名，避免文档与代码里出现 `rig-demo`、`Rig Chat` 混用。

**Decision**：

- 产品名：`RigChat`
- Rust crate / 二进制：`rigchat`（Cargo 包名只允许小写）
- bundle id：`com.asinbow.rigchat`
- 仓库与本地目录继续沿用 `rig-demo`，不因改名中断现有链接与提交历史

**Consequences**

- 代码、文档、日志、用户可见文案统一使用 `RigChat`
- 目录/仓库名与产品名不一致，需在 README 首段说明
- 后续若建立独立仓库，可迁移为 `rigchat`，bundle id 不变

**Alternatives**：重命名目录与 GitHub 仓库（链接失效、需改所有文档引用）；保留 `rig-demo`（与产品定位不符）。

---

## D-012 Telemetry 姿态：opt-in、无内容、客户端 key 只用于写入（Accepted）

**Context**：应用会分发给其他用户，二进制中的 key 可被提取；同时需要崩溃与性能可观测性。

**Decision**：

- 默认关闭，首次启动分别征求“崩溃报告”和“使用统计”同意
- 不采集 prompt、回复、文件内容、工具参数/结果，不做 session replay
- 客户端只允许使用 write-only 的 ingest key（Sentry DSN、PostHog project key 等）
- 任何能读数据/改配置/计费/调用 LLM 的 key 不得进入客户端；需要时经自有代理
- `RIGCHAT_TELEMETRY=0` 可完全关闭；CI 默认关闭

**Consequences**

- v1 可直连 Sentry，无需后端
- 直连 key 可能被刷量：依赖厂商限流、spike protection、轮换
- 产品分析/OTel 需要一个轻量代理（M5+）
- 用户信任成本降低，但需要维护隐私文案与删除流程

**Alternatives**：默认开启（合规与信任风险）；全量采集内容（隐私风险）；完全不做 telemetry（失去可观测性）。

---

## D-013 v1 Telemetry 实现：Sentry + 本地 tracing（Proposed）

**Context**：需要在有限工期内获得可行动的崩溃与错误信息，同时避免过早引入代理与多厂商。

**Decision**：

- Rust 侧 `tracing` + `tracing-subscriber` 本地滚动日志（7 天，redacted）
- Sentry Rust SDK（`sentry` + `sentry-tracing`）接收 opt-in 的 panic/错误；前端错误经 command 转发
- DSN 通过构建期 `SENTRY_DSN` 注入；未设置则禁用；开源构建不含 DSN
- 暂不接 PostHog/OTLP/LLM 观测；M5 后经自有代理补充
- 原生崩溃（segfault）暂不引入 Crashpad；先覆盖 panic 与 JS/Rust 错误

**Consequences**

- 接入成本低，CI 可完全关闭
- 看不到原生崩溃与端到端 trace；后续需补
- 换厂商时只改 `telemetry` 模块，不影响业务

**Alternatives**：直接上 OTel + 自建后端（重）；PostHog + Sentry 同时接（v1 复杂）；只写本地日志（无法远程发现崩溃）。

---

## D-014 输入框 Markdown：Atomic Editor（CodeMirror 6）inline preview（Accepted）

**Context**：Write / Preview 两个 tab 的来回切换打断输入；需要一个“边写边渲染”的输入框，同时保留原始 Markdown 作为可复制、可发送的数据。

**Decision**：

- 使用 `@atomic-editor/editor`（CodeMirror 6，Obsidian 式 live preview）
- 原始 Markdown 是唯一数据源，装饰只影响显示；光标所在行显示原始语法
- 关闭编辑器自带的括号/强调符自动配对（聊天输入里会留下多余 `****`）
- 保留 Enter 发送、Shift+Enter 换行、IME 组合输入

**Consequences**

- 输入体验接近 Obsidian，没有预览切换
- 依赖仍为 0.6.x（pre-1.0），升级需回归输入、粘贴、IME、取消
- bundle 增加约 590 KB（gzip 约 200 KB）；后续可按路由懒加载
- 若库不可维护，Composer 是唯一集成点；可换 Milkdown/MDXEditor，或直接用其导出的 `inlinePreview` 低层扩展

**Alternatives**：Milkdown（更成熟但更重、WYSIWYG 语义）；TipTap + `@tiptap/markdown`（需要自建 Markdown round-trip）；MDXEditor（文档编辑器，过重）；textarea + 实时预览面板（不是 in-place）。

---

## D-015 v1 持久化改为 Postgres sidecar（Accepted，取代 D-004）

**Context**：用户明确要求聊天记录存 Postgres，并开始集成 sidecar；SQLite-first 的 D-004 不再适用。

**Decision**：

- v1 使用随应用启动的 PostgreSQL sidecar（开发用 Homebrew/`RIGCHAT_PG_BIN`，打包再内置资源）
- 仅监听 `127.0.0.1` + 随机端口；scram-sha-256；密码文件 0600
- 数据目录 `~/Library/Application Support/com.asinbow.rigchat/pgdata`
- 启动时自动 `initdb`、启动、建库、跑 `sqlx` migrations；退出/下次启动时清理
- 会话/消息表按 `specs/03-data-model.md` 的 Postgres 目标 schema 落地
- 一次性导入旧 localStorage 历史；之后 Postgres 为唯一来源
- pgvector 暂不启用，RAG 阶段再加扩展与迁移

**Consequences**

- 开发/分发需要 PostgreSQL 二进制；打包体积与签名工作后移
- 应用启动多出 ~1s（首次 initdb 更久）
- 需要单实例保护：第二个实例不得停掉第一个实例的数据库（当前未做，风险已知）
- 浏览器预览仍用 localStorage，和桌面数据不互通

**Alternatives**：D-004 SQLite-first（被取代）；远程 Postgres（离线不可用）；嵌入式 DuckDB（非目标）。

---

## 待记录的决策（M1 前）

- 摘要/记忆抽取用哪个模型（默认 flash-lite vs 更强模型）
- 消息编辑/分支的存储粒度（整条替换 vs 版本链）
- 默认 max_turns 与超时值
- 是否内置 `run_shell` 到 v1（当前：M7）
