# 05 — 知识库与 RAG 规格

状态：Draft v0.1 · 最后更新：2026-12-18
v1：SQLite + FTS5 + sqlite-vec（精确 KNN）。M4+：Postgres + pgvector（ANN）。

## 1. 范围

| 能力 | v1 | 说明 |
| --- | --- | --- |
| 文档知识库 | ✅ | 目录/文件导入、增量更新、引用 |
| Skills 匹配 | ✅（M6） | 描述嵌入 + 规则匹配，注入或作为工具 |
| 长期记忆 | ✅（M6） | 摘要、决策/事实条目、跨会话召回 |
| 原始历史 RAG | ❌ | 历史用最近窗口 + 摘要 + FTS，不做全量向量化 |
| 多模态检索 | ❌ | 图片仅作为附件，不建索引 |

## 2. 数据流

```
添加源 ──▶ 扫描（.gitignore）──▶ 分块 ──▶ 嵌入 ──▶ 写入 chunks + vec0 + FTS
                                                        │
用户提问 ──▶ 查询构造 ──▶ 向量 topK + FTS topK ──▶ RRF ──▶ 去重/截断 ──▶ 上下文或工具结果
                                                        │
                                                  引用（source/行号）
```

## 3. 摄取

### 3.1 源

- 目录（递归）或单文件；v1 支持 `.md/.mdx/.txt/.rs/.ts/.tsx/.js/.py/.toml/.yaml/.json`
- 忽略：`.git`、`node_modules`、`target`、`dist`、`.venv`、二进制、> 2MB 文件
- 遵守目标目录的 `.gitignore`（用 `ignore` crate）
- 每个源记录 `knowledge_sources(path, kind, tags, enabled)`

### 3.2 任务与幂等

- `start_ingestion` 创建 `ingestion_jobs`，后台任务执行
- 文件级幂等：`(source_path, content_hash)` 命中则跳过
- 更新：hash 变化 → 删旧 chunks（含向量）→ 重新分块嵌入
- 删除：源文件消失 → 文档软删除；异步清理 chunks/向量
- 失败：单文件重试 3 次；错误记录在 job；不阻塞其他文件
- 进度事件：`{ jobId, done, total, currentPath, phase: scan|chunk|embed|index }`

### 3.3 分块

| 类型 | 参数 |
| --- | --- |
| Markdown/文本 | 目标 800 字符，overlap 120；优先按标题/段落边界切 |
| 代码 | 按行窗口 80 行，overlap 10；尽量在空行/函数边界 |
| 最小块 | 40 字符，过短合并到相邻块 |

每个 chunk 保存：`document_id`、`ord`、`text`、`start_line`、`end_line`、`kind`（text/code/heading）。
后续（M6）代码可按 tree-sitter 符号切分，schema 不变。

### 3.4 嵌入

- 模型：`gemini-embedding-001`（Rig `gemini::EMBEDDING_001`）
- 维度：**1536**（MRL 截断）；创建 store 时固定
- 批量：每批 32 条，并发 2；429 指数退避
- 归一化：截断后按 Google 建议做 L2 归一化（cosine 距离）
- 记录 `embedding_model`、`embedding_dims` 到 `documents`；不一致则禁用检索并提示重建
- 空文本/纯符号块跳过

### 3.5 索引

- 业务表：`chunks`（见数据模型）
- 向量：`rig_sqlite::SqliteVectorStore<Chunk>` 管理 `chunks_embeddings` + `chunks_embedding_map`
- FTS：`chunks_fts` 外部内容表 + 触发器
- 过滤列：`kind`、`document_id`；不要放长文本

## 4. 检索

### 4.1 查询

- 原始问题直接嵌入；对话中可用最近 2 轮拼接（避免指代丢失）
- 可选查询改写（M6）：便宜模型生成 1–2 个检索变体，去重后并行
- 过滤：默认 `deleted_at IS NULL` + 当前源范围；支持 tags/kind

### 4.2 混合与融合

```
vectorHits = store.search(query, k=40, filter)
ftsHits    = fts(query, k=40)
merged     = RRF(vectorHits, ftsHits, k=60)
reranked   = 取前 24 → 去重（同文档相邻块合并）→ 截断到 token 预算
```

- RRF 公式：`score = Σ 1/(60 + rank_i)`
- 同文档相邻块合并为一个结果，行号取并集
- 默认返回 8 条（≤ 6k token）；不足阈值（cosine < 0.2 且 FTS 无命中）返回空

### 4.3 引用

```json
{
  "source": "docs/architecture.md",
  "title": "Architecture",
  "startLine": 42,
  "endLine": 71,
  "score": 0.83
}
```

- 注入上下文时使用编号标签：`[1] docs/...:42-71`
- 要求模型在回答中使用 `[n]`；后处理校验引用编号存在
- UI 点击引用打开文件并高亮行；文件已删除则显示“源已变更”

## 5. 注入模式

| 模式 | 实现 | 适用 |
| --- | --- | --- |
| 固定上下文 | `AgentBuilder::dynamic_context(6, index)` | 小型、稳定的项目文档 |
| 按需检索 | 注册 `search_knowledge` 工具 | 大语料、按问题检索（默认） |
| 混合 | 固定 2 条 + 工具 | 常用规范 + 大知识库 |

约束：

- 固定上下文每次请求都消耗 token，默认关闭
- 工具返回内容也计入上下文；超过预算时截断并保留引用头
- 检索为空时明确告知模型“未找到”，不要编造引用

## 6. Skills

### 6.1 格式

```markdown
---
name: rust-error-handling
description: 处理 Rust 错误、thiserror/anyhow 选型与错误链设计
when_to_use: 用户询问错误类型设计、? 传播、错误上下文时
tags: [rust, error]
---

（正文：指令、示例、检查清单）
```

- 存放：工作区 `.rigchat/skills/*.md` 或全局 `~/Library/Application Support/.../skills/`
- 解析 front-matter（`serde_yaml`），校验必填 `name/description`
- 正文上限 20k 字符；超长截断并告警

### 6.2 匹配

1. 规则优先：`/skill name`、标签显式引用
2. 语义：嵌入 `name + description + when_to_use`，与用户输入相似度 top 3
3. 阈值：cosine ≥ 0.35；最多 2 个，正文总预算 ≤ 6k token
4. 冲突：同名取工作区优先；禁用列表生效

### 6.3 注入与可执行

- 说明型：正文注入 preamble 第 3 节
- 工具型（M6+）：注册为 `DynamicTool`，或经 `retrieved_tools(n, index, toolset)` 按需提供
- 审计：记录本次 run 使用了哪些 skill

## 7. 长期记忆

### 7.1 摘要

- 触发：会话 token 估算 > 预算的 60%，或每 10 轮
- 输入：被挤出窗口的消息（保留最近 6 条原文）
- 输出：≤ 800 token 的摘要，写入 `memories(kind='summary')`，替换旧摘要
- 摘要保留：决策、约束、未完成事项；丢弃寒暄

### 7.2 记忆条目

从每轮对话抽取（结构化输出）：

```json
{ "items": [
  { "kind": "decision", "text": "v1 用 SQLite，Postgres 作为 M4 可选" },
  { "kind": "preference", "text": "用户偏好中文回答、简洁风格" }
]}
```

- 去重：文本相似度 > 0.9 合并，更新时间戳
- 来源：`source_message_id`
- 隐私：可在设置中关闭；关闭后不抽取、不检索

### 7.3 跨会话召回

- 工具 `recall_memory(query)`：memories 向量检索 top 5 + 会话摘要 FTS
- 仅在用户提到“上次/之前/我们决定过”或显式 `/recall` 时启用（避免每轮注入）
- 返回带会话标题与时间的引用

## 8. 评估

| 指标 | 目标（v1） |
| --- | --- |
| Recall@8（50 条黄金问题） | ≥ 0.8 |
| 引用准确率（引用确实支持答案） | ≥ 0.9 |
| 无答案时拒答率 | ≥ 0.8（不编造） |
| 检索 p95 延迟（5 万 chunk） | < 150ms |

评估集：`tests/fixtures/rag/golden.jsonl`，CI 用固定语料 + 录制 embedding（避免调用 API）。

## 9. 规模与迁移触发

满足任一条件评估迁移 Postgres：

- chunk 数 > 50,000
- 检索 p95 > 150ms 且优化无效
- 需要多用户/Cloud 同步
- 需要 SQL 级混合检索与更强过滤

迁移步骤见 `specs/06-storage-sidecar.md` §4。迁移后检索逻辑不变，仅替换 `KnowledgeRepo` 实现。

## 10. 失败处理

| 场景 | 行为 |
| --- | --- |
| 嵌入 429 | 退避重试；job 暂停并显示 |
| 维度不一致 | 禁用检索，提示“重建索引” |
| 源文件被删除 | 软删除文档；引用显示失效 |
| 索引损坏 | 提供“重建知识库”操作 |
| 磁盘不足 | 预检；失败时保留已完成部分 |

## 11. 验收

- AC-RAG-1：导入 100 个 Markdown，进度可见；重复导入不重复计费
- AC-RAG-2：问一个只在某文件出现的事实，返回引用且可定位
- AC-RAG-3：删除源文件后，同一问题不再返回已删除内容
- AC-RAG-4：无答案问题返回“未找到”，不编造
- AC-RAG-5：关闭记忆后，重启不产生新的记忆条目
