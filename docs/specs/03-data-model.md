# 03 — 数据模型

状态：Draft v0.1 · 最后更新：2026-12-19
实现：**v1 使用 Postgres sidecar（D-015）**；§3 的 SQLite DDL 保留为历史与浏览器预览参考。
当前表：`sessions`、`messages`（见 `src-tauri/migrations/0001_sessions.sql`），按 `save_sessions` 整体写入。

## 1. 约定

- ID：UUIDv7 文本（SQLite `TEXT`，Postgres `uuid`）
- 时间：UTC epoch 毫秒（`INTEGER` / `BIGINT`）
- 结构化内容：SQLite `TEXT` 存 JSON（应用层 serde 校验）；Postgres 用 `jsonb`
- 软删除：`deleted_at` 非空即不可见；30 天后由维护任务物理清理
- 迁移：SQLx migrations 目录 `migrations/sqlite`、`migrations/postgres`，两套独立
- 所有外键开启 `ON DELETE CASCADE`（除审计表）

## 2. 会话树模型

消息是不可变的树节点，会话持有 `active_leaf_id`。可见对话 = 从 leaf 到 root 的路径。

```
user#1 ─ assistant#2 ─ user#3 ─ assistant#4(a)   ← active_leaf
                            └─ assistant#4(b)   ← 重新生成的变体
```

- 重新生成：在同一个 parent 下创建新的 assistant 节点，移动 leaf
- 编辑用户消息：创建新的 user 节点（同 parent），leaf 指向它
- 删除/切换分支：仅改 leaf，不删数据

SQLite 读取可见链：

```sql
WITH RECURSIVE chain(id, parent_id, depth) AS (
  SELECT id, parent_id, depth FROM messages WHERE id = ?1
  UNION ALL
  SELECT m.id, m.parent_id, m.depth
  FROM messages m JOIN chain c ON m.id = c.parent_id
)
SELECT m.* FROM messages m
JOIN chain c ON c.id = m.id
ORDER BY c.depth ASC;
```

## 3. SQLite DDL（v1）

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
PRAGMA synchronous = NORMAL;

-- ---------- 会话 ----------
CREATE TABLE sessions (
  id            TEXT PRIMARY KEY,
  title         TEXT NOT NULL DEFAULT 'New chat',
  model         TEXT NOT NULL,
  system_prompt TEXT,
  workspace     TEXT,
  active_leaf_id TEXT,
  settings_json TEXT NOT NULL DEFAULT '{}',
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  deleted_at    INTEGER
);
CREATE INDEX idx_sessions_updated ON sessions(updated_at DESC) WHERE deleted_at IS NULL;

-- ---------- 消息（树） ----------
CREATE TABLE messages (
  id         TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  parent_id  TEXT REFERENCES messages(id) ON DELETE CASCADE,
  depth      INTEGER NOT NULL,
  role       TEXT NOT NULL CHECK (role IN ('user','assistant','system')),
  blocks     TEXT NOT NULL DEFAULT '[]',   -- Block[] JSON
  status     TEXT NOT NULL DEFAULT 'complete'
             CHECK (status IN ('streaming','complete','cancelled','error')),
  run_id     TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_messages_session ON messages(session_id, depth);
CREATE INDEX idx_messages_parent  ON messages(parent_id);
-- 同一会话可以有多个 root（从首条消息分支），可见链由 sessions.active_leaf_id 决定

-- ---------- 运行记录 ----------
CREATE TABLE runs (
  id                  TEXT PRIMARY KEY,
  session_id          TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  prompt_message_id   TEXT REFERENCES messages(id) ON DELETE SET NULL,
  assistant_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
  status              TEXT NOT NULL
                      CHECK (status IN ('queued','running','pending_approval',
                                        'completed','failed','cancelled','interrupted')),
  model               TEXT NOT NULL,
  usage_json          TEXT,
  error_json          TEXT,
  started_at          INTEGER NOT NULL,
  finished_at         INTEGER,
  updated_at          INTEGER NOT NULL
);
CREATE INDEX idx_runs_session ON runs(session_id, started_at DESC);
CREATE INDEX idx_runs_active  ON runs(status) WHERE status IN ('running','pending_approval');

-- ---------- 工具执行（审计） ----------
CREATE TABLE tool_executions (
  id             TEXT PRIMARY KEY,
  run_id         TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  call_id        TEXT NOT NULL,
  name           TEXT NOT NULL,
  args_json      TEXT NOT NULL,
  result_json    TEXT,
  error          TEXT,
  status         TEXT NOT NULL
                 CHECK (status IN ('pending_approval','approved','denied',
                                   'running','ok','error','cancelled')),
  approval       TEXT,                -- once | session | policy | timeout
  approved_at    INTEGER,
  started_at     INTEGER,
  finished_at    INTEGER,
  duration_ms    INTEGER,
  UNIQUE(run_id, call_id)
);
CREATE INDEX idx_tool_run ON tool_executions(run_id);

-- ---------- 知识库 ----------
CREATE TABLE documents (
  id              TEXT PRIMARY KEY,
  kind            TEXT NOT NULL,          -- file | note | web | skill
  source_path     TEXT,
  source_hash     TEXT NOT NULL,          -- 内容哈希，用于幂等
  title           TEXT NOT NULL,
  metadata_json   TEXT NOT NULL DEFAULT '{}',
  content         TEXT,
  embedding_model TEXT,
  embedding_dims  INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  deleted_at      INTEGER
);
CREATE UNIQUE INDEX idx_documents_source_hash ON documents(source_path, source_hash)
  WHERE source_path IS NOT NULL;
CREATE INDEX idx_documents_kind ON documents(kind) WHERE deleted_at IS NULL;

-- chunks 表由 app-store 迁移创建，列必须与 SqliteVectorStoreTable 一致；
-- Rig 额外创建 chunks_embeddings(vec0) 与 chunks_embedding_map。
CREATE TABLE chunks (
  id          TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  ord         INTEGER NOT NULL,
  text        TEXT NOT NULL,
  start_line  INTEGER,
  end_line    INTEGER,
  kind        TEXT NOT NULL DEFAULT 'text',   -- 可过滤列
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_chunks_document ON chunks(document_id, ord);

CREATE TABLE skills (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL,
  when_to_use TEXT,
  body        TEXT NOT NULL,
  path        TEXT,
  tags_json   TEXT NOT NULL DEFAULT '[]',
  enabled     INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE memories (
  id                TEXT PRIMARY KEY,
  session_id        TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  kind              TEXT NOT NULL,            -- decision | fact | preference | summary
  text              TEXT NOT NULL,
  source_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
  created_at        INTEGER NOT NULL,
  last_used_at      INTEGER,
  deleted_at        INTEGER
);
CREATE INDEX idx_memories_kind ON memories(kind) WHERE deleted_at IS NULL;

CREATE TABLE knowledge_sources (
  id         TEXT PRIMARY KEY,
  path       TEXT NOT NULL UNIQUE,
  kind       TEXT NOT NULL CHECK (kind IN ('dir','file')),
  tags_json  TEXT NOT NULL DEFAULT '[]',
  enabled    INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE ingestion_jobs (
  id          TEXT PRIMARY KEY,
  source_id   TEXT REFERENCES knowledge_sources(id) ON DELETE CASCADE,
  status      TEXT NOT NULL CHECK (status IN ('queued','running','completed','failed','cancelled')),
  total_files INTEGER NOT NULL DEFAULT 0,
  done_files  INTEGER NOT NULL DEFAULT 0,
  error       TEXT,
  started_at  INTEGER,
  finished_at INTEGER
);

-- ---------- 设置 ----------
CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
```

### 3.1 FTS5

chunks（外部内容表）：

```sql
CREATE VIRTUAL TABLE chunks_fts USING fts5(
  text,
  content = 'chunks',
  content_rowid = 'rowid',
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TRIGGER chunks_ai AFTER INSERT ON chunks BEGIN
  INSERT INTO chunks_fts(rowid, text) VALUES (new.rowid, new.text);
END;
CREATE TRIGGER chunks_ad AFTER DELETE ON chunks BEGIN
  INSERT INTO chunks_fts(chunks_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
END;
CREATE TRIGGER chunks_au AFTER UPDATE ON chunks BEGIN
  INSERT INTO chunks_fts(chunks_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
  INSERT INTO chunks_fts(rowid, text) VALUES (new.rowid, new.text);
END;
```

消息搜索独立维护（应用写入时同事务更新）：

```sql
CREATE VIRTUAL TABLE messages_fts USING fts5(
  message_id UNINDEXED, text, tokenize = 'unicode61 remove_diacritics 2'
);
```

> 中文分词：`unicode61` 对中文按字符切分，召回可用但排序一般；M5 评估 `simple` 分词或应用层 bigram。

### 3.2 向量表（由 `rig-sqlite` 管理）

`SqliteVectorStore<Chunk>` 首次 `index()` 时创建：

- `chunks_embeddings`：`vec0(embedding float[1536] distance_metric=cosine, kind text, document_id text, ...)`
- `chunks_embedding_map(document_rowid INTEGER PRIMARY KEY)`：业务行 → vec rowid 映射

约束：

- 维度必须与 `Settings.embedding.dims` 一致；变更需重建
- 过滤支持 `=` / `!=` / `>` / `>=` / `<` / `<=`；字符串仅短文本适合做 metadata
- 每个 chunk 的 `kind`、`document_id` 声明为可过滤列；不要超过 16 个 metadata 列

## 4. Postgres schema（M4）

与 SQLite 同构，类型映射：

| SQLite | Postgres |
| --- | --- |
| `TEXT` id | `uuid` |
| `INTEGER` 时间 | `bigint`（ms，保持跨库一致） |
| `TEXT` JSON | `jsonb` |
| `INTEGER` bool | `boolean` |

RAG 专用：

```sql
CREATE EXTENSION IF NOT EXISTS vector;

ALTER TABLE chunks ADD COLUMN tsv tsvector
  GENERATED ALWAYS AS (to_tsvector('simple', text)) STORED;
CREATE INDEX idx_chunks_fts ON chunks USING gin(tsv);
CREATE INDEX idx_chunks_vec ON chunks USING hnsw (embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);
```

- 维度 1536：`vector(1536)`；若保留 3072 维，用 `halfvec(3072)`（HNSW 上限 4000）
- 混合检索在 SQL 内用 RRF（见 `specs/05-knowledge-rag.md`）
- 多租户（Cloud）按 `workspace_id` 分区或独立 schema

## 5. 迁移、备份与恢复

- 启动时执行迁移；失败则拒绝启动，展示备份路径
- 迁移前自动备份：SQLite 用 `VACUUM INTO`，Postgres 用 `pg_dump`
- 备份保留最近 5 份；升级失败可从设置页恢复
- 版本表由 SQLx 管理（`_sqlx_migrations`），不要手工修改

## 6. 数据生命周期

| 数据 | 保留 | 清理方式 |
| --- | --- | --- |
| 会话/消息 | 直到用户删除 | 软删除 30 天后物理删除 |
| 运行/工具审计 | 180 天 | 定时任务；可配置 |
| 知识文档/chunk | 随源删除 | 软删除后异步清理向量 |
| 日志 | 7 天 | 滚动 |
| 备份 | 5 份 | 超出删除最旧 |

## 7. 一致性规则

- 用户消息 + run 记录必须在调用模型前同事务提交
- assistant 消息先以 `streaming` 插入，结束时同事务更新消息、run、usage
- 工具执行记录与消息 blocks 的对应关系以 `call_id` 为准；两者冲突时以 `tool_executions` 为审计权威
- 删除文档时：先标记 `deleted_at`，再异步删 `chunks` 与向量（失败可重试）
