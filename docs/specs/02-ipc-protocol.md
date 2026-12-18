# 02 — IPC 与事件协议

状态：Draft v0.1 · 最后更新：2026-12-18
适用：Tauri 2（commands + `tauri::ipc::Channel`）

## 1. 原则

- 前端只通过 command 发起动作，通过 `Channel<UiEvent>` 接收某个 run 的流式事件
- 所有消息使用 camelCase；时间戳为 UTC epoch ms（`number`）
- 每个 run 的事件带单调递增 `seq`，从 1 开始；前端按 `(runId, seq)` 去重
- 事件只描述“发生了什么”，不要求前端推断业务状态；最终状态以 `run_finished` / `run_failed` 为准
- 协议版本：`protocolVersion = 1`；破坏性变更需升版本并在设置中显示不兼容提示

## 2. Commands

### 2.1 会话与消息

| Command | 入参 | 出参 | 说明 |
| --- | --- | --- | --- |
| `list_sessions` | `{ query?: string, cursor?: string, limit?: number }` | `{ sessions: SessionSummary[], nextCursor?: string }` | 按 updatedAt 倒序；query 走 FTS |
| `create_session` | `{ title?: string, model?: string, workspace?: string }` | `Session` | 默认模型取设置 |
| `get_session` | `{ sessionId: string, leafId?: string }` | `{ session: Session, messages: Message[] }` | 返回从 root 到 leaf 的可见链 |
| `rename_session` | `{ sessionId, title }` | `void` | |
| `delete_session` | `{ sessionId }` | `void` | 软删除 |
| `set_session_model` | `{ sessionId, model }` | `void` | |
| `export_session` | `{ sessionId, format: "markdown" \| "json" }` | `{ path: string }` | 保存到用户选择路径 |

### 2.2 运行

| Command | 入参 | 出参 | 说明 |
| --- | --- | --- | --- |
| `start_run` | `{ sessionId, text, attachments?: AttachmentRef[], onEvent: Channel<UiEvent> }` | `{ runId, userMessageId }` | 立即返回；事件走 Channel |
| `cancel_run` | `{ runId }` | `void` | 幂等 |
| `approve_tool` | `{ runId, callId, decision: "once" \| "session" }` | `void` | 仅 pending 状态有效 |
| `deny_tool` | `{ runId, callId, reason?: string }` | `void` | 模型收到拒绝 |
| `regenerate` | `{ sessionId, messageId, onEvent: Channel<UiEvent> }` | `{ runId }` | 从指定 assistant 消息的父节点重新生成 |
| `edit_user_message` | `{ sessionId, messageId, text }` | `{ messageId }` | 创建新变体并把 leaf 指向它 |

### 2.3 设置与模型

| Command | 入参 | 出参 |
| --- | --- | --- |
| `get_settings` | `{}` | `Settings` |
| `set_settings` | `{ patch: Partial<Settings> }` | `Settings` |
| `set_api_key` | `{ key: string }` | `void`（写入 Keychain；不返回明文） |
| `has_api_key` | `{}` | `{ present: boolean }` |
| `list_models` | `{}` | `{ models: ModelInfo[], fetchedAt }` |

### 2.4 知识库与摄取

| Command | 入参 | 出参 |
| --- | --- | --- |
| `add_knowledge_source` | `{ path, kind: "dir" \| "file", tags?: string[] }` | `{ sourceId }` |
| `remove_knowledge_source` | `{ sourceId }` | `void` |
| `list_knowledge_sources` | `{}` | `KnowledgeSource[]` |
| `start_ingestion` | `{ sourceIds?: string[], onEvent: Channel<IngestionEvent> }` | `{ jobId }` |
| `cancel_ingestion` | `{ jobId }` | `void` |
| `search_knowledge` | `{ query, k?: number, filter?: KnowledgeFilter }` | `{ hits: KnowledgeHit[] }` |

## 3. 类型

```ts
type UUID = string;
type EpochMs = number;

interface Session {
  id: UUID;
  title: string;
  model: string;
  systemPrompt?: string;
  workspace?: string;
  activeLeafId?: UUID;
  createdAt: EpochMs;
  updatedAt: EpochMs;
}

interface SessionSummary {
  id: UUID;
  title: string;
  model: string;
  updatedAt: EpochMs;
  messageCount: number;
  lastSnippet?: string;
}

type Role = "user" | "assistant" | "system";

type Block =
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "toolCall"; callId: string; name: string; args: unknown }
  | { type: "toolResult"; callId: string; name: string; ok: boolean;
      output: string; error?: string }
  | { type: "image"; mime: string; dataBase64?: string; path?: string }
  | { type: "citation"; source: string; title?: string; startLine?: number;
      endLine?: number };

interface Message {
  id: UUID;
  sessionId: UUID;
  parentId?: UUID;
  depth: number;
  role: Role;
  blocks: Block[];
  status: "streaming" | "complete" | "cancelled" | "error";
  runId?: UUID;
  createdAt: EpochMs;
  updatedAt: EpochMs;
}

interface ToolCallView {
  callId: string;
  name: string;
  args: unknown;
  state: "pendingApproval" | "running" | "ok" | "error" | "denied";
  startedAt?: EpochMs;
  finishedAt?: EpochMs;
  resultPreview?: string;
}
```

## 4. `UiEvent`

Tag 字段为 `type`，camelCase。所有事件都含 `runId` 与 `seq`。

```ts
type UiEvent =
  | { type: "runStarted"; runId: UUID; seq: number; messageId: UUID; // assistant message
      model: string; startedAt: EpochMs }
  | { type: "partStarted"; runId: UUID; seq: number; part: number;
      kind: "text" | "reasoning" | "toolCall" }
  | { type: "textDelta"; runId: UUID; seq: number; part: number; text: string }
  | { type: "reasoningDelta"; runId: UUID; seq: number; part: number; text: string }
  | { type: "toolArgsDelta"; runId: UUID; seq: number; part: number; json: string }
  | { type: "toolCall"; runId: UUID; seq: number; call: ToolCallView }
  | { type: "toolApprovalRequired"; runId: UUID; seq: number;
      call: ToolCallView; reason: string; expiresAt: EpochMs }
  | { type: "toolStarted"; runId: UUID; seq: number; callId: string; name: string }
  | { type: "toolOutput"; runId: UUID; seq: number; callId: string;
      index: number; count: number; text: string }
  | { type: "toolResult"; runId: UUID; seq: number; callId: string; name: string;
      ok: boolean; output: string; error?: string; durationMs: number }
  | { type: "usage"; runId: UUID; seq: number;
      inputTokens?: number; outputTokens?: number; totalTokens?: number;
      reasoningTokens?: number }
  | { type: "runRetrying"; runId: UUID; seq: number;
      attempt: number; maxAttempts: number; reason: string }
  | { type: "titleSuggested"; runId: UUID; seq: number; title: string }
  | { type: "runFinished"; runId: UUID; seq: number; messageId: UUID;
      output: string; usage: Usage; completionCalls: number; finishedAt: EpochMs }
  | { type: "runFailed"; runId: UUID; seq: number; code: ErrorCode;
      message: string; retryable: boolean; partialOutput?: string }
  | { type: "runCancelled"; runId: UUID; seq: number; partialOutput?: string };
```

### 4.1 与 Rig `MultiTurnStreamItem` 的映射

映射在 `app-agent::stream_bridge` 中实现，作为唯一依赖 Rig 流类型的地方。

| Rig 事件 | UiEvent | 备注 |
| --- | --- | --- |
| `StreamAssistantItem(Item::Event(Start{part, kind}))` | `partStarted` | 可选，UI 用于占位 |
| `StreamAssistantItem(Item::Event(Text{part, text}))` | `textDelta` | 直接渲染 |
| `StreamAssistantItem(Item::Event(Reasoning{part, text}))` | `reasoningDelta` | 折叠面板展示 |
| `StreamAssistantItem(Item::Event(Arguments{part, json}))` | `toolArgsDelta` | 可选，参数预览 |
| `StreamAssistantItem(Item::Event(End{..ToolCall}))` / `ToolCall` | `toolCall` | 建卡片 |
| 审批 hook 触发 | `toolApprovalRequired` | 由 `RunManager` 发出，非 Rig 流事件 |
| `ToolExecutionStarted` | `toolStarted` | |
| `ToolResultItem` | `toolOutput` | 流式输出（如长文件） |
| `ToolResult` | `toolResult` | 权威结果 |
| `CompletionCall` | `usage` | 每次模型调用后 |
| `FinalResponse(_)` | `runFinished` | 同时落库 |
| 流错误（`Err(PromptError)`） | `runFailed` / `runCancelled` | 取消与失败区分 |

> 实现时以锁定版本 `rig 0.47.2` 的枚举为准；新增/改名的事件在桥接层忽略或映射为日志，不直接透传。

## 5. 审批协议

1. 后端检测到需审批的工具调用：
   - 写 `tool_executions.status = pending_approval`
   - emit `toolApprovalRequired`，`call.state = pendingApproval`
   - 启动超时计时器（默认 600s）
2. 前端调用 `approve_tool` / `deny_tool`：
   - 幂等：重复调用返回 `ALREADY_RESOLVED`
   - `decision=session` 记录到进程内授权表，键为 `(toolName, normalizedArgsPrefix)`
3. 结果：
   - approve：状态 `running`，继续执行
   - deny：状态 `denied`，`DispatchAction::Deny`
   - 超时/取消：等同 deny，但 `reason=timeout|cancelled`

## 6. 取消语义

- `cancel_run` 立即返回；后端设置取消标志并中断等待中的审批
- 已产生的文本与工具结果保留，assistant 消息 `status=cancelled`
- 若工具正在执行：
  - 文件操作：在安全点检查标志，尽快返回
  - 子进程：kill 进程组并等待回收（最多 5s，之后强制）
- 不发出 `runFinished`；以 `runCancelled` 收尾

## 7. 错误码

| code | HTTP 类比 | retryable | 说明 |
| --- | --- | --- | --- |
| `MISSING_API_KEY` | 401 | false | 未配置 key |
| `INVALID_API_KEY` | 401 | false | key 无效 |
| `MODEL_NOT_FOUND` | 404 | false | 模型下线/不可用 |
| `RATE_LIMITED` | 429 | true | 已自动退避，仍失败 |
| `PROVIDER_UNAVAILABLE` | 5xx | true | 网络/服务端错误 |
| `MAX_TURNS` | 422 | false | 工具轮次超限 |
| `UNKNOWN_TOOL` | 422 | false | 模型调用了未注册工具 |
| `TOOL_FAILED` | 200 | true | 工具失败已回传模型（非 run 失败） |
| `WORKSPACE_DENIED` | 403 | false | 路径越界 |
| `APPROVAL_TIMEOUT` | 408 | true | 审批超时 |
| `DB_BUSY` | 503 | true | 本地数据库繁忙 |
| `CANCELLED` | 499 | false | 用户取消 |
| `INTERNAL` | 500 | true | 兜底 |

错误对象统一：

```ts
interface ErrorPayload {
  code: ErrorCode;
  message: string;      // 面向用户，中文
  detail?: string;      // 技术细节，默认折叠
  retryable: boolean;
}
```

## 8. 启动对账

应用启动时，`RunManager` 扫描未完成 run：

- `running` / `pending_approval` → 标记 `interrupted`
- 对应 assistant 消息标记 `error`（`code=INTERRUPTED`）
- UI 在会话中显示“上次运行被中断”，提供重新生成

## 9. 版本与兼容

- `get_settings` 返回 `protocolVersion`；前端低于后端要求时提示升级
- 字段只增不减；删除字段需两个 minor 版本弃用期
- 事件顺序以 `seq` 为准；允许中间事件丢失，前端必须能只靠 `runFinished` 重建最终消息
