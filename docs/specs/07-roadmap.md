# 07 — RigChat 实施路线图

状态：Draft v0.1 · 最后更新：2026-12-18
原则：每个里程碑是一个可演示的垂直切片；估算按 1 名熟悉 Rust/React 的工程师全职计算。

## 0. 总览

| 里程碑 | 目标 | 估算 | 依赖 |
| --- | --- | --- | --- |
| M0 | 两个技术 spike（流式、sidecar） | 3–5 天 | — |
| M1 | 会话 MVP（流式 + 持久化） | 1 周 | M0a |
| M2 | 工具 + 审批 | 1–2 周 | M1 |
| M3 | 交互完善（分支、附件、设置） | 1–2 周 | M2 |
| M4 | Postgres sidecar（可选） | 1–2 周 | M0b, M3 |
| M5 | RAG 基础 | 1–2 周 | M1, M3 |
| M6 | Memory + Skills | 1–2 周 | M4/M5 |
| M7 | Codex 能力（diff/shell/git/durable） | 2–3 周 | M2, M3 |
| M8 | 质量与发布 | 1–2 周 | 全部 |

可并行：M4（sidecar）与 M5（RAG）由不同人并行；但 M5 先基于 SQLite。

---

## M0 — 技术 spike（3–5 天）

### M0a 流式竖切片

- Tauri 2 + Vite + React + TS 脚手架；workspace 基础 crate
- `start_run` command + `Channel<UiEvent>`；Gemini 流式；逐字渲染
- `cancel_run`；错误展示
- **验收**：输入问题 → 1s 内看到首字 → 点击停止 → partial 保留

### M0b sidecar 可行性

- 手工打包 PostgreSQL + pgvector（macOS），`initdb` + 本地 TCP + `CREATE EXTENSION`
- sqlx 连接、建 1536 维 HNSW 索引、插入/查询 1000 条
- 在 Tauri 打包产物中启动（resources 树）
- **验收**：全新目录启动成功；`lsof` 仅 loopback；退出后进程清理

**出口**：两个 spike 通过；若 M0b 失败，确认 SQLite-only 并关闭 M4。

---

## M1 — 会话 MVP（1 周）

范围：FR-101/102/103、FR-201/202/203/204/207、FR-501/502 的最小集。

- 数据层：sessions/messages/runs 迁移；Repository；写队列
- 会话侧栏：列表、新建、重命名、软删除
- 流式消息落库（streaming → complete/cancelled/error）
- 历史回放：加载可见链；重启恢复
- Markdown + 代码高亮 + 复制；token 用量显示
- Keychain 存 key；设置页输入/校验
- **验收**：AC-1、AC-2、AC-6；`cargo test` + `cargo clippy` 绿

**风险**：Tauri IPC 大事件频率 → 16ms 合并；SQLite 写入卡顿 → 单写 actor。

---

## M2 — 工具与审批（1–2 周）

范围：FR-301/302/303/304/306/307。

- 工具：`list_dir`、`read_file`、`grep`、`write_file`
- `ToolRuntime`：路径沙箱、大小限制、超时、取消
- `on_dispatch` 审批 hook + broker + 超时
- UI：工具卡片（参数/状态/结果）、审批弹窗、拒绝后模型继续
- 工具审计表与查询
- **验收**：AC-3、AC-4；越界/符号链接用例通过；拒绝路径不产生副作用

**风险**：审批与取消竞态 → 状态机单测；工具超时 → 子任务 abort。

---

## M3 — 交互完善（1–2 周）

范围：FR-104/105/106、FR-205/206、FR-403/504。

- 消息树：重新生成、编辑用户消息、分支切换 UI
- 附件：图片（多模态）与文本；上传落盘策略
- 会话搜索（FTS）、导出 Markdown/JSON
- 设置：模型选择（`list_models`）、温度、审批策略、数据目录
- 命令面板与快捷键（新会话、停止、搜索）
- **验收**：分支切换不丢历史；导出内容完整；模型下线时引导可用

---

## M4 — Postgres Sidecar（1–2 周，可选）

范围：`specs/06-storage-sidecar.md`。

- 资源打包、`initdb`、端口分配、健康检查、优雅退出
- Keychain 密码；`pg_hba` scram；单实例
- SQLx postgres 迁移；`pg_dump` 备份
- `PostgresKnowledgeRepo`（pgvector + tsvector + RRF）
- 迁移工具与回滚
- **验收**：AC-STOR-3 至 AC-STOR-7

**决策门**：若 M0b 失败或 v1 语料 < 5 万 chunk，推迟 M4，不阻塞发布。

---

## M5 — RAG 基础（1–2 周）

范围：`specs/05-knowledge-rag.md` §3–§5。

- 源管理、扫描、`.gitignore`、增量任务
- 分块、Gemini embedding、sqlite-vec 索引、FTS5
- 混合检索 + RRF + 去重 + token 预算
- `search_knowledge` 工具与固定上下文模式
- 引用 UI（点击定位、失效提示）
- 评估集与离线测试（录制 embedding）
- **验收**：AC-RAG-1/2/3/4；Recall@8 ≥ 0.8

---

## M6 — Memory + Skills（1–2 周）

范围：FR-406/407、`specs/05` §6–§7。

- Skills：目录、front-matter、匹配、注入、审计
- 摘要任务：触发、替换、预算
- 记忆抽取（结构化输出）+ 去重
- `recall_memory` 工具与 `/recall`
- 隐私开关
- **验收**：长会话摘要生效；跨会话召回可引用；关闭记忆后无写入

---

## M7 — Codex 能力（2–3 周）

范围：FR-601–605、`specs/04` §11。

- 文件树、预览、diff 视图
- 写前快照 + 回滚
- `run_shell`（白名单、审批、超时、进程组清理）
- Git status/diff；提交审批
- Durable run：`AgentRun` 持久化，跨重启恢复审批
- **验收**：真实任务（修一个 failing test）端到端；崩溃后审批可恢复

---

## M8 — 质量与发布（1–2 周）

- Cassette 回归集覆盖：流式、工具、审批、429、模型下线、取消
- Playwright：mock IPC 的关键路径；打包冒烟
- 日志与 telemetry（opt-in，见 `specs/08-telemetry.md`）；崩溃报告开关
- 签名、公证、自动更新；迁移/备份演练
- 性能：首 token、检索 p95、冷启动
- **验收**：另一台 Mac 安装签名包；自动更新；数据不丢

---

## 测试策略

| 层 | 工具 | 门禁 |
| --- | --- | --- |
| Rust 单元 | `cargo test` | PR 必过，覆盖率不低于 60%（核心 crate） |
| 集成 | 临时 SQLite / testcontainers | 每晚 |
| Agent 回放 | `rig-cassette` | PR 必过（无网络/无 key） |
| IPC 契约 | 序列化快照测试 | PR 必过 |
| UI | Vitest + Playwright（mock IPC） | 每晚 + 发布前 |
| 打包 | macOS runner 冒烟 | 发布前 |

## 风险与缓解

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| Gemini 模型下线 | 功能不可用 | 启动/失败时刷新模型列表；默认模型可配置 |
| Rig 升级破坏 | 编译/行为变化 | 锁定 minor；桥接层隔离；cassette 回归 |
| Tauri 公证/签名 | 无法分发 | M0 就验证签名链路，不拖到 M8 |
| SQLite 规模上限 | 检索变慢 | 50k chunk 阈值触发 M4；保留 LanceDB 备选 |
| 审批死锁/泄漏 | run 卡住 | 超时 + 取消 + 状态机测试 |
| 工具越权 | 安全问题 | 路径 canonicalize、白名单、审计；安全用例进 CI |

## 第一批 PR 拆分建议

1. `chore: workspace + tauri scaffold`
2. `feat(core): UiEvent + error codes`
3. `feat(ipc): start_run/cancel_run + channel bridge`
4. `feat(store): sqlite migrations + repositories`
5. `feat(agent): gemini streaming + persistence`
6. `feat(ui): chat view + streaming renderer`
7. `test: cassette fixture + IPC snapshots`
8. `feat(sidecar-spike): postgres resources + lifecycle (draft)`

## 起步清单（第一周）

- [ ] 确认 D-004（SQLite-first）与 Windows 范围
- [ ] 脚手架 + CI（fmt/clippy/test）
- [ ] `UiEvent` 与 IPC 契约
- [ ] Gemini 流式竖切片 + 取消
- [ ] SQLite 三表 + 重启恢复
- [ ] M0b sidecar 并行 spike
- [ ] 录制第一条 cassette
