# 08 — Telemetry 与隐私

状态：Proposed v0.1 · 最后更新：2026-12-18
关联：D-012（telemetry 姿态）、D-013（v1 厂商选择）

## 1. 目标与边界

### 目标

- 发现崩溃、错误与性能回归（首 token、检索、启动）
- 了解粗粒度功能使用（不涉及内容）
- 支持用户导出本地诊断包，便于支持
- 企业/离线构建可完全关闭

### 非目标

- 不做用户行为画像、广告、A/B 实验平台
- 不采集 prompt、回复、文件内容、工具参数/结果
- 不做会话回放（session replay）
- 不把 telemetry 作为功能开关或计费依据

## 2. 威胁模型：客户端 key 是公开的

桌面应用分发后，二进制、配置、字符串都可被提取。因此：

- 任何嵌入客户端的 key 都按“公开”处理
- 只允许 **write-only ingestion key**（Sentry DSN、PostHog project key、Aptabase app key、write-only OTLP token）
- 禁止：能读数据、能改配置、能计费、能调用 LLM 的 key
- 被滥用的后果用 **限流 + 配额 + schema 校验 + 轮换** 控制，而不是靠“藏 key”

## 3. 部署形态

| 形态 | 客户端持有 | 优点 | 缺点 | 适用 |
| --- | --- | --- | --- | --- |
| A. 直连厂商 | write-only key | 零后端、接入快 | 可被刷量；换厂商需发版 | v1 崩溃 |
| B. 自有代理（推荐） | 代理 URL + 公开 app id | secret 留服务端；限流/校验/脱敏/关停；可多路转发 | 多一个服务与运维 | 产品分析、OTel、LLM 观测 |
| C. 后端发 token | 每用户 token | 可关联账号、撤销 | 需账号体系；仍可重放；复杂 | 企业版 |
| D. 自建 | 写接口 token | 数据完全自控 | 运维成本最高 | 合规/私有化 |

**决策**：v1 用 A（仅 Sentry）；需要产品分析或 OTLP 时升级到 B。任何时候都不使用 C/D 作为首发前提。

## 4. 架构

```
Rust（唯一出口）
├─ tracing-subscriber
│   ├─ fmt layer → 本地滚动日志（7 天，redacted）
│   ├─ sentry layer → 崩溃/错误（opt-in）
│   └─ otel layer  → OTLP（M5+，经代理，元数据）
├─ TelemetryGate：同意状态 + 采样 + 开关（运行时可关）
├─ EventQueue：有界内存队列，批量发送，失败丢弃（不落盘膨胀）
└─ report_frontend_error command ← React 错误边界
```

约束：

- 所有网络请求在 Rust 侧；前端不加载第三方 JS SDK
- 初始化在 Tauri `setup`，但 `TelemetryGate` 未同意时不创建 exporter
- `RIGCHAT_TELEMETRY=0`：编译/运行期硬关闭；CI 与测试默认关闭
- 发送失败不影响主流程；队列上限 256 事件，满则丢弃最旧

## 5. 采集内容

### 5.1 允许

| 事件 | 字段（示例） |
| --- | --- |
| `app_started` | appVersion, os, arch, locale, storageBackend, defaultModel |
| `run_completed` | durationMs, turns, toolCalls, inputTokens, outputTokens, model, outcome |
| `error` | code, component, stackHash, retryable, appVersion |
| `performance` | firstTokenMs, retrievalMs, dbOpenMs |
| `feature_used` | feature（枚举：rag_search/skill/branch/export）, count |
| `consent` | crashReports, usageAnalytics, consentVersion（仅本地） |

### 5.2 禁止

- prompt、回复、reasoning、工具参数/结果、文件路径/内容
- API key、Authorization、cookie、邮箱、用户名
- 原始 sessionId / installId 明文（见 §7）
- 完整错误消息（可能含用户输入）；只发错误码与 stack hash
- 设备指纹（MAC、序列号、广告 ID）

### 5.3 采样

| 类型 | 采样 |
| --- | --- |
| 崩溃/错误 | 100% |
| 性能事件 | 20% |
| OTel trace | 5–10%（可调） |
| 功能计数 | 100%（本地聚合后按分钟上报） |

## 6. 同意与用户控制

- 首次启动展示“隐私与诊断”，两个独立开关：
  - 崩溃报告（默认关）
  - 使用统计（默认关）
- 记录 `consentVersion`；政策更新需重新确认
- 设置页随时关闭；关闭后立即停止 exporter，队列清空
- 同意前发生的崩溃：只写本地日志；下次启动询问是否发送
- 提供：
  - 查看“将发送的内容”示例（脱敏后）
  - 安装 ID 与“删除我的数据”入口
  - 本地诊断包导出（默认 redacted，用户可预览）
- 企业/离线构建：`RIGCHAT_TELEMETRY=0` + 设置页隐藏

## 7. 标识与脱敏

- `installId`：本地随机 UUIDv4，首次启动生成；不含硬件信息；用户可重置
- 服务端只存 `hash(installId + salt)` 用于去重；日志不落明文
- sessionId 一律哈希后上报，或只发聚合计数
- 脱敏规则（Rust 侧统一实现，`before_send` 与本地日志共用）：
  - `AIza[0-9A-Za-z_-]{35}`、`sk-...`、`Bearer ...`、JWT
  - 用户主目录 → `~`；绝对路径仅保留扩展名
  - 邮箱、URL query 中的 token
- 单元测试覆盖每条规则；样例包含 Gemini key 形态

## 8. LLM / Agent 观测

- Rig 的 GenAI span 默认 `record_telemetry_content=false`
- 只上报：模型名、provider、耗时、token 计数、turn 数、工具名、错误码、是否使用检索/skills
- 工具参数与结果、检索片段、引用文本一律不出现
- 如需内容级观测（Langfuse 等）：
  - 必须单独同意（默认关）
  - 经自有代理转发，厂商 secret 留在服务端
  - 代理侧再做一次脱敏与保留期控制

## 9. 事件格式

```json
{
  "schema": 1,
  "event": "run_completed",
  "installId": "3f0c…",          
  "appVersion": "0.1.0",
  "os": "macos",
  "arch": "aarch64",
  "ts": 1766000000000,
  "props": {
    "durationMs": 4210,
    "turns": 2,
    "toolCalls": 1,
    "inputTokens": 1203,
    "outputTokens": 456,
    "model": "gemini-3.5-flash-lite",
    "outcome": "ok"
  }
}
```

- `schema` 只增不改；代理拒绝未知版本
- 单事件 ≤ 8KB；批量 ≤ 64KB
- 时间戳客户端生成，服务端另记接收时间

## 10. 密钥与滥用防护

### 10.1 直连厂商（v1）

- Sentry：项目 DSN 通过构建期 `SENTRY_DSN` 注入；未设置则禁用
- 项目开启：rate limit、spike protection、inbound filter（丢弃含 `AIza`/`sk-` 的事件）
- 轮换预案：发现刷量 → 新建 project key → 发版；旧 key 保留 2 个版本
- 不在公开仓库硬编码 DSN；开源构建默认无 DSN

### 10.2 自有代理（M5+）

```
POST https://telemetry.rigchat.app/v1/events
Headers: X-RigChat-App: <public app id>, X-RigChat-Install: <hash>
```

代理职责：

1. 限流：按 install hash + IP（如 60 事件/分钟、10k/天）
2. schema 校验与版本拒绝
3. 体积限制与字段白名单（丢弃未知字段）
4. PII 二次脱敏与采样
5. 多路转发（Sentry / PostHog / OTLP）
6. 全局 kill switch（返回 204 或 410，客户端停止发送）

实现建议：Cloudflare Worker + KV/Durable Object（限流）；或 Fly.io + axum + Redis。无状态优先，不存原始事件超过 30 天。

## 11. 实施顺序

| 步骤 | 内容 | 产出 |
| --- | --- | --- |
| T1 | 本地 `tracing` + 脱敏 + 诊断包导出 | 可支持排查，无网络 |
| T2 | 同意 UI + 设置 + `TelemetryGate` | 开关可控，测试可断言 |
| T3 | Sentry Rust 集成（panic/error + 前端错误转发） | v1 崩溃可见 |
| T4 | 性能事件（首 token、检索、启动） | 回归可发现 |
| T5 | 自有代理 + OTLP 元数据 | 产品/性能分析 |
| T6 | kill switch、删除请求、企业构建 | 合规收尾 |

## 12. 验收

- AC-TEL-1：首次启动未同意时，抓包无 telemetry 请求；本地日志有记录
- AC-TEL-2：关闭开关后，运行 10 个 run 无外发请求
- AC-TEL-3：注入假 Gemini key 到错误消息，上报内容不含 key（单测 + 集成）
- AC-TEL-4：CI 在 `RIGCHAT_TELEMETRY=0` 下全部通过，无网络调用
- AC-TEL-5：Sentry 项目触发速率限制时，应用功能不受影响
- AC-TEL-6：代理 kill switch 生效后，客户端 60s 内停止重试（指数退避 + 上限）
- AC-TEL-7：导出诊断包前可预览，默认不含内容与路径

## 13. 待定

- Sentry 之外是否接 PostHog/Aptabase（建议 M5 后按需求）
- 代理托管位置（Cloudflare vs Fly.io）与保留期（建议 30 天）
- 是否提供“发送内容级 LLM 观测”的显式选项（建议企业版再考虑）
- 原生崩溃（segfault）是否引入 Crashpad/minidump（Rust SDK 默认只覆盖 panic/错误）
