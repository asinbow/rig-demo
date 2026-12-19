# 06 — 存储与 Postgres Sidecar

状态：Draft v0.1 · 最后更新：2026-12-19
实现：**v1 已使用 Postgres sidecar（D-015，取代 D-004）**
> 注：§1 的 SQLite 方案仅保留为历史/浏览器预览参考；桌面端当前读写 Postgres。
> 已实现：自动 `initdb`、本地 TCP + scram、随机端口、启动迁移、旧 localStorage 导入。
> 待实现：Postgres 二进制/扩展打包、pgvector、单实例保护、备份 UI。

## 1. v1：SQLite

### 1.1 路径与文件

| 项 | 路径 |
| --- | --- |
| 数据库 | `<appDataDir>/rigchat.db`（macOS: `~/Library/Application Support/com.asinbow.rigchat/`） |
| WAL | 同目录 `-wal` / `-shm` |
| 备份 | `<appDataDir>/backups/rigchat-<epoch>.db` |
| 日志 | `<appLogDir>/rigchat.log` |

权限：目录 0700，数据库 0600；不使用 `~/Documents` 等用户可见目录。

### 1.2 连接与并发

- `sqlx::SqlitePool`，写连接 1 个（actor 串行），读连接最多 4 个
- 每个连接 `PRAGMA foreign_keys=ON; busy_timeout=5000; journal_mode=WAL; synchronous=NORMAL`
- 写事务短小；禁止在事务内 await 网络（embedding/模型）
- 大批量摄取分批提交（每 50 文件或 2s）

### 1.3 完整性与备份

- 启动：`PRAGMA quick_check`；失败进入恢复模式（不自动删库）
- 迁移前：`VACUUM INTO '<backups>/pre-migrate-<version>.db'`
- 每日：同样方式备份一次；保留 5 份，超出删除最旧
- 恢复：设置页选择备份 → 关闭连接 → 替换文件 → 重启（保留现库为 `.corrupt`）

### 1.4 单实例

- 使用 Tauri single-instance 插件；第二次启动聚焦已有窗口
- 进程内另加 `flock` 锁文件，防止开发模式多实例写同一库

## 2. Postgres Sidecar（M4，可选）

### 2.1 触发条件

满足任一条件才实施/迁移：

- chunk 数 > 50,000 或检索 p95 > 150ms
- 需要 Cloud 多用户/同步
- 需要 SQL 级混合检索、复杂过滤或更强并发
- 产品需要将数据库暴露给外部工具（BI、导出）

### 2.2 拓扑

```
app 进程
 ├─ sqlx PgPool ── 127.0.0.1:<random> ── postgres 进程（sidecar）
 │                                          ├─ data dir: <appDataDir>/pgdata
 │                                          └─ logs:     <appLogDir>/postgres.log
 └─ supervisor：initdb / start / health / stop / backup
```

不使用 Unix socket（D-005）；不使用 Tauri `externalBin` 承载整棵 PostgreSQL 目录。

### 2.3 打包

- 固定 PostgreSQL 大版本（例如 18）与匹配的 pgvector（1.0+），在 CI 构建机编译
- 资源树：
  ```
  resources/pg/
    bin/    postgres, initdb, pg_ctl, pg_dump, pg_restore, psql
    lib/    *.dylib / *.so（含 vector）
    share/  postgresql.conf.sample, extension/vector*.sql, vector.control
  ```
- macOS：所有 Mach-O（含 dylib）必须签名；随 app 一起公证
- 数据目录位于 `Application Support`（路径含空格）：所有 PostgreSQL 命令使用 `std::process::Command` 的 argv 传递，禁止拼 shell 字符串
- 校验：启动前核对 `pg_ctl --version` 与 `SELECT extversion`
- 不在运行时下载（离线可用）；构建期从固定 URL 获取并校验 SHA256

### 2.4 生命周期

状态机：`stopped → initializing → starting → ready → stopping → stopped | failed`

| 阶段 | 行为 |
| --- | --- |
| initializing | 首次：`initdb -U rigchat --auth-host=scram-sha-256 --pwfile`（密码来自 Keychain 随机生成）；写基础 `postgresql.conf` |
| starting | 选择端口 → 启动 → 等待 `SELECT 1`（最多 30s） |
| ready | 执行迁移；启动健康检查（每 30s） |
| stopping | `pg_ctl stop -m fast -w -t 15`；超时 SIGQUIT，再超时 SIGKILL |
| failed | 记录日志尾部；UI 显示“数据库启动失败”，提供重试/打开日志 |

配置基线：

```
listen_addresses = '127.0.0.1'
port = <allocated>
unix_socket_directories = ''
shared_buffers = 128MB
max_connections = 20
log_min_messages = warning
```

端口分配：从 49152–65535 随机起点顺序探测（bind 后释放）；启动失败且日志含“address already in use”则换端口重试，最多 20 次。
运行时状态写 `<appDataDir>/run/pg.json`（pid、port、startedAt），仅用于健康检查与清理，不存密码。

### 2.5 认证与安全

- 随机 32 字符密码，存 macOS Keychain；连接串只在内存拼接，禁止落日志
- `pg_hba.conf`：`host all all 127.0.0.1/32 scram-sha-256`
- 数据目录 0700；仅当前用户可读
- 不开启 `trust`；不监听 `0.0.0.0`
- 备份文件 0600

### 2.6 崩溃与残留

- 启动时若 `pg.json` 存在且 pid 存活：
  - 校验该 pid 的命令行包含我们的 `pgdata` 路径；是则尝试 `pg_ctl status`，必要时 stop
  - 不是则仅清理状态文件，绝不 kill 任意进程
- 非正常退出后 Postgres 会自动 crash recovery；健康检查通过前不开放功能
- 连续崩溃 3 次进入 `failed`，提示用户导出数据并重建

### 2.7 迁移与升级

- 迁移前：`pg_dump -Fc` 到 `backups/pg-<appVersion>-<ts>.dump`
- SQLx migrations：`migrations/postgres`，启动时执行；失败停止启动
- PostgreSQL 大版本升级：
  1. `pg_dump` 逻辑备份
  2. 新数据目录 `initdb`
  3. 启动新版本并 `pg_restore`
  4. 校验行数与关键查询后切换；旧目录保留 7 天
- 应用降级：检测 `schema_version` 高于当前支持，拒绝启动（避免损坏）

## 3. 存储抽象

```rust
#[async_trait]
pub trait SessionRepo { /* ... */ }
#[async_trait]
pub trait KnowledgeRepo {
    async fn upsert_document(&self, doc: &Document) -> Result<()>;
    async fn replace_chunks(&self, doc_id: Uuid, chunks: &[Chunk], embeddings: &[Vec<f32>]) -> Result<()>;
    async fn vector_search(&self, q: &[f32], filter: &Filter, k: usize) -> Result<Vec<Hit>>;
    async fn fts_search(&self, q: &str, filter: &Filter, k: usize) -> Result<Vec<Hit>>;
    async fn delete_document(&self, doc_id: Uuid) -> Result<()>;
}
```

- v1 实现 `SqliteKnowledgeRepo`（内部用 `rig_sqlite::SqliteVectorStore` + FTS5）
- M4 实现 `PostgresKnowledgeRepo`（pgvector + tsvector）
- 上层（摄取、检索融合、引用）不感知后端

## 4. SQLite → Postgres 迁移

一次性、单用户、停机迁移：

1. 设置 `storage.maintenance = true`，拒绝新 run
2. 等待活跃 run 完成/取消（≤ 30s）
3. 备份 SQLite（`VACUUM INTO`）
4. 导出：按表读取，批写入 PG（保留 UUID/时间戳）
5. 校验：每表行数、最近 100 条消息内容哈希、chunk 数量、向量抽样距离
6. 切换 `settings.storage.backend = postgres`，重启
7. 保留 SQLite 备份 7 天；回滚 = 切回 backend + 恢复文件

不做双写。若迁移失败，保持 backend=sqlite，不删除源数据。

## 5. 运行手册（Runbook）

| 症状 | 处理 |
| --- | --- |
| `DB_BUSY` 持续 | 检查是否多实例；查看写队列长度；重启应用 |
| SQLite `quick_check` 失败 | 进入恢复模式；从最近备份恢复；保留坏库 |
| PG 端口冲突 | 自动换端口；连续失败检查 `lsof -iTCP:49152-65535` |
| PG 启动超时 | 查看 `postgres.log`；检查数据目录权限/磁盘 |
| 磁盘不足 | 预检阈值 500MB；提示清理备份/知识库 |
| Key 丢失 | 重新输入；数据库不可解密（SQLCipher 不在 v1 范围） |
| 迁移失败 | 自动回滚 backend；展示日志与备份路径 |

## 6. 验收

- AC-STOR-1：SQLite 模式下，杀进程/断电模拟后重启，`quick_check` 通过，最近消息完整
- AC-STOR-2：迁移前自动生成备份；备份可恢复
- AC-STOR-3（M4）：全新机器首次启动自动 `initdb`、建库、迁移、进入 ready；全程无手工步骤
- AC-STOR-4（M4）：两个实例竞争端口时，第二个实例聚焦已有窗口而非启动新库
- AC-STOR-5（M4）：PG 崩溃后自动重启并完成恢复；连续 3 次失败进入 failed 并提示
- AC-STOR-6（M4）：`lsof -iTCP` 仅显示 127.0.0.1 监听；无 Unix socket
- AC-STOR-7：SQLite → PG 迁移后，会话/消息/检索结果与迁移前一致（抽样校验）

## 7. 估算

| 项 | 体积 |
| --- | --- |
| PostgreSQL 资源树（单平台） | ~80–120 MB |
| pgvector 扩展 | < 1 MB |
| 10 万 chunk（1536 维 float32） | ~600 MB（向量）+ 文本 |
| 5 万 chunk | ~300 MB（向量） |

安装包因此明显增大（M4 可选，故不影响 v1）。
