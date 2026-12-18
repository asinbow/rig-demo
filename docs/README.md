# RigChat — 设计文档与规格

RigChat 是一个本地优先的 AI 工作台：Tauri 2 桌面壳 + React 前端 + Rust Agent 运行时（Rig 0.47）+ Gemini。
本目录是实现前的设计与规格基线，后续代码以此为准。

## 文档索引

| 文档 | 内容 | 状态 |
| --- | --- | --- |
| [design/01-architecture.md](design/01-architecture.md) | 总体架构、组件职责、关键流程、并发与安全模型 | Draft v0.1 |
| [design/02-decisions.md](design/02-decisions.md) | 架构决策记录（ADR）与备选方案 | Draft v0.1 |
| [specs/01-product.md](specs/01-product.md) | 产品范围、用户故事、功能需求与验收标准 | Draft v0.1 |
| [specs/02-ipc-protocol.md](specs/02-ipc-protocol.md) | Tauri command / Channel 事件协议 | Draft v0.1 |
| [specs/03-data-model.md](specs/03-data-model.md) | SQLite DDL、FTS、向量表，Postgres 目标 schema | Draft v0.1 |
| [specs/04-agent-runtime.md](specs/04-agent-runtime.md) | Rig 集成、流式映射、工具、审批、取消、错误处理 | Draft v0.1 |
| [specs/05-knowledge-rag.md](specs/05-knowledge-rag.md) | 知识库、skills、长期记忆、检索与评估 | Draft v0.1 |
| [specs/06-storage-sidecar.md](specs/06-storage-sidecar.md) | SQLite 运维、Postgres sidecar、迁移与回滚 | Draft v0.1 |
| [specs/07-roadmap.md](specs/07-roadmap.md) | M0–M8 里程碑、验收口径与测试策略 | Draft v0.1 |
| [specs/08-telemetry.md](specs/08-telemetry.md) | Telemetry、隐私、客户端 key 与滥用防护 | Proposed v0.1 |

## 约定

- 需求编号：`FR-xxx`（功能）、`NFR-xxx`（非功能）、`AC-xxx`（验收）。
- 决策编号：`D-xxx`，记录在 `design/02-decisions.md`；文档正文引用编号。
- 规范用语：MUST / SHOULD / MAY 按 RFC 2119 理解。
- 所有时间存入数据库为 UTC epoch 毫秒（`INTEGER`），展示层本地化。
- 所有 ID 使用 UUIDv7（`uuid` crate，时间有序）。
- Rust 侧为唯一可信边界：密钥、文件、进程、数据库都只在 Rust 侧访问。

## 需要确认的开放问题

以下不阻塞文档落地，但在进入对应里程碑前必须定稿（详见 ADR）：

1. **D-004（Proposed）** v1 用 SQLite-first，Postgres sidecar 作为 M4 可选里程碑。若坚持一开始就上 Postgres，改动集中在 `app-store`/`app-db`，不影响 IPC 与 agent 规格。
2. **Windows 是否在首发范围**：影响 sidecar 打包与路径策略；当前文档按 macOS 首发、Linux 次之编写。
3. **v1 工具集边界**：是否包含 `write_file` 与 `run_shell`。当前规格包含 `write_file`，`run_shell` 标记为 M7。
4. **Telemetry 方案**：D-013 提议 v1 只接 Sentry（崩溃/错误）+ 本地 tracing；产品分析与 OTLP 延后到自有代理。若希望一开始就上 OTel，需要先搭代理。

## 实现状态

| 里程碑 | 状态 | 说明 |
| --- | --- | --- |
| M0（Tauri + 流式） | 完成 | `src-tauri` + `ui`；`stream_chat`/`cancel_chat`，浏览器 mock |
| M0b（Postgres spike） | 未开始 | 见 `specs/06` |
| M1（聊天 MVP） | 部分 | 聊天页、Markdown、localStorage 历史；SQLite 与设置页待做 |

## 基线版本

- Rig `0.47.2`（锁定 minor，升级走独立 PR + cassette 回归）
- Tauri `2.x`、React + TypeScript、Vite
- Gemini：默认 `gemini-3.5-flash-lite`，可配置；模型清单以运行时 `list_models` 为准
- SQLite（WAL）；向量 `sqlite-vec`（v1）→ Postgres + pgvector（M4，可选）
- 命名：产品 `RigChat`；Rust crate `rigchat`；bundle id `com.asinbow.rigchat`；仓库/目录沿用 `rig-demo`（见 D-011）
