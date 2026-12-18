# 04 — Agent 运行时规格（Rig 0.47）

状态：Draft v0.1 · 最后更新：2026-12-18
依赖：`rig = 0.47.2`（features: `reqwest`, `rustls`, `agent`, `derive`, `sqlite`, `memory`）

## 1. 目标

- 每次用户发送 = 一个 run；run 内可有多个 turn（模型调用），直到得到答案或达到预算
- 流式内容、工具调用、审批、用量对 UI 可见
- 取消、失败、崩溃都有确定的结果和可恢复的数据
- 所有 Rig 类型限制在 `app-agent` 内，不外泄到 IPC/DB

## 2. 模型与客户端

```rust
let gemini = Gemini::from_env()
    .map_err(|e| anyhow!("{e}"))
    .context("GEMINI_API_KEY must be set")?;

let model = gemini.completion(model_name); // Model<GenerateContent>
```

| 配置 | 默认 | 说明 |
| --- | --- | --- |
| `model` | `gemini-3.5-flash-lite` | 设置可改；启动时校验仍可用 |
| `GEMINI_MODEL` | 无 | 开发覆盖；优先级低于会话设置 |
| temperature | 0.7 | 会话可调 |
| `default_max_turns` | 12 | 工具链较长时提高；上限 32 |
| 请求超时 | 120s | 流式空闲超时 60s（Rig `idle_timeout`） |

模型清单：`gemini.list_models()` 结果缓存 24h；`MODEL_NOT_FOUND` 时引导用户刷新。
模型下线是已知事件（`gemini-2.5-flash` 已对新 key 返回 404），错误文案必须给出“打开模型列表”动作。

## 3. Agent 构建

```rust
let agent = AgentBuilder::new(model)
    .preamble(assembled_preamble)      // 见 §4
    .temperature(session.temperature)
    .default_max_turns(settings.max_turns)
    .tool(tools::ListDir)
    .tool(tools::ReadFile)
    .tool(tools::WriteFile)
    // M5 起注册；之前从工具集合移除
    .tool(tools::SearchKnowledge)
    .add_hook(ApprovalHook::new(run_id, broker.clone()))
    .add_hook(AuditHook::new(run_id, store.clone()))
    .build();
```

约束：

- 工具集合按 run 构建（启用/禁用来自设置），但实例可缓存
- `Agent` 是 `Clone + Send + Sync`，可跨任务共享；构建成本低时按 run 重建
- 不把 `Agent` 存入全局单例，避免设置变更后不生效

### 3.1 运行入口

优先使用流式：

```rust
let stream = agent.prompt(prompt).stream();
```

需要解耦驱动与消费时使用 `run_channel()`：

```rust
let (run_future, events) = agent.prompt(prompt).run_channel();
tokio::spawn(run_future);              // 驱动 run
while let Some(item) = events.next().await { /* MultiTurnStreamItem */ }
```

> `RunEvents` 是有界队列（`RUN_EVENTS_CAPACITY`），消费者慢时 run 会等待而非丢事件；`try_next()` 可用于同步/帧驱动消费。

## 4. 提示词组装

每次 run 的 preamble 按顺序拼接（只有非空部分）：

1. **基础人设**（应用内置，稳定前缀，利于缓存）
2. **项目指令**：工作区 `AGENTS.md` / `RIG.md`（若存在，截断到 8k token）
3. **激活的 skills**：匹配到的 skill 正文（见 §4.1）
4. **固定上下文**：用户标记为“始终包含”的文档摘要
5. **检索上下文**：按需检索模式下不注入；由 `search_knowledge` 工具返回

对话历史：

- 最近 `N` 条原始消息（按 token 预算动态裁剪）
- 更早内容用滚动摘要（`memories.kind='summary'`）
- 不使用“全部历史向量检索”作为默认上下文

### 4.1 Skills 激活

- 每轮开始前，用用户输入检索 skill 描述（top 3，阈值可配）
- 命中且启用 → 把正文注入 preamble 第 3 节，并记录 `skill_used` 审计
- 可执行 skill（如带脚本）不直接注入，改为注册为工具（M6）
- 用户可手动 `/skill <name>` 强制激活

### 4.2 Token 预算

| 部分 | 预算（占上下文窗口） |
| --- | --- |
| 基础人设 + 项目指令 | ≤ 10% |
| skills + 固定上下文 | ≤ 20% |
| 历史（最近 + 摘要） | ≤ 50% |
| 输出预留 | ≥ 15% |

超预算时：先裁剪固定上下文，再压缩历史摘要，最后降低 skills 数量。记录裁剪决策到 run 日志。

## 5. 工具

### 5.1 v1 工具清单

| 工具 | 参数 | 审批 | 说明 |
| --- | --- | --- | --- |
| `list_dir` | `path`, `depth≤3` | 自动 | 限定工作区；忽略 `.git`、`node_modules` |
| `read_file` | `path`, `start_line?`, `end_line?` | 自动 | 单次 ≤ 256KB；二进制返回错误 |
| `grep` | `pattern`, `glob?`, `path?` | 自动 | 优先 `rg`，回退纯 Rust 实现；结果 ≤ 200 行 |
| `write_file` | `path`, `content`, `mode: overwrite\|append` | 需审批 | 写前快照；单次 ≤ 1MB |
| `search_knowledge` | `query`, `k≤12` | 自动 | 混合检索；返回带引用片段 |
| `run_shell`（M7） | `command`, `cwd?`, `timeout_ms≤120000` | 需审批 | 白名单 + 进程组 kill |

### 5.2 实现约束

- 工具函数用 `#[rig_tool]` 生成 `Tool` 实现；实际逻辑委托给 `ToolRuntime`
- `ToolRuntime` 负责：工作区校验、大小限制、超时、取消、审计
- 路径处理：
  1. 拒绝绝对路径逃逸；相对路径基于 session.workspace
  2. `canonicalize` 后必须 `starts_with(workspace)`（对尚不存在的目标校验父目录）
  3. 符号链接解析后再次校验；拒绝指向工作区外
- 错误必须实现 `map_error` 或返回 `ToolExecutionError`，让模型看到可操作的反馈（如“文件不存在”而不是“internal error”）
- 工具输出序列化后超过 32KB 时截断并注明 `[truncated]`

### 5.3 工具错误策略

| 情况 | 行为 |
| --- | --- |
| 参数非法 | 返回 `invalid_args`，模型可纠正 |
| 路径越界 | `Denied`，不执行；模型收到拒绝原因 |
| 执行失败 | 返回 `Err`，run 继续 |
| 超时 | 杀进程/中断 IO，返回超时错误 |
| 用户拒绝 | `DispatchAction::Deny`，模型收到拒绝结果 |

## 6. 审批

### 6.1 策略矩阵

| 工具类别 | 默认策略 | 可配置 |
| --- | --- | --- |
| 只读（list/read/grep/search） | 自动允许 | 全部询问 |
| 写入（write_file） | 每次询问 | 会话允许 / 目录允许 |
| 执行（run_shell，M7） | 每次询问 | 命令白名单内可自动 |

### 6.2 Hook 实现

```rust
impl AgentHook for ApprovalHook {
    async fn on_dispatch(&self, ctx: &HookContext, event: DispatchEvent<'_>) -> DispatchAction {
        let Some(call) = event.tool_call() else { return DispatchAction::Proceed };
        if self.policy.allows_auto(&call) { return DispatchAction::Proceed; }

        let decision = self.broker.request(self.run_id, call).await; // oneshot + timeout
        match decision {
            Decision::AllowOnce | Decision::AllowSession => DispatchAction::Proceed,
            Decision::Deny(reason) => DispatchAction::Deny(ErrorReport::new(
                ErrorKind::Denied, reason,
            )),
        }
    }
}
```

- 审批请求携带：工具名、参数 JSON（敏感字段 redact）、工作目录、预估影响（如“将覆盖 3 个文件”）
- “会话允许”键：`(tool, normalized_scope)`，其中 scope 对文件工具是目录，对 shell 是命令首词
- 审批等待不阻塞其他会话的 run

### 6.3 超时与取消

- 默认 10 分钟；超时按拒绝处理（`approval=timeout`）
- `cancel_run` 唤醒所有等待中的审批，返回 `Denied(cancelled)`
- 应用退出时：拒绝所有 pending，run 标记 interrupted

## 7. 流式桥

`app-agent::stream_bridge` 是唯一消费 `MultiTurnStreamItem` 的模块：

1. 为每个 part 维护累加器（text/reasoning/tool args）
2. 映射为 `UiEvent`（见 `specs/02-ipc-protocol.md` §4.1）
3. 批量合并高频 delta（每 16ms 或 64 字符 flush 一次），避免 IPC 风暴
4. `FinalResponse` 时：
   - 用 `response.messages` 的最后一条 assistant 消息作为权威内容
   - 写入消息 blocks、usage、run 状态
   - 关闭事件流

### 7.1 重试与重放

- 模型 429/5xx：Rig 不自动重试，由 `RunService` 在 run 层重试（最多 2 次，带 jitter）
- 重试时发出 `runRetrying`（可扩展事件），UI 显示“重试中”
- 不重放已提交工具结果；重试发生在 turn 边界

## 8. 取消

```rust
struct RunHandle {
    cancel: CancellationToken,
    task: JoinHandle<()>,
    approvals: ApprovalBroker,
}
```

- `cancel()`：置位 → broker 拒绝 pending → 等待 task 最多 5s → 记录 `cancelled`
- Rig 侧通过 drop stream 取消；工具通过 `ctx` 传入的取消标志协作
- 已写入的 partial 文本不删除

## 9. 持久化边界

`app-agent` 不直接写库，通过 `RunSink` trait：

```rust
#[async_trait]
trait RunSink: Send + Sync {
    async fn run_started(&self, run: &RunRecord, user_msg: &Message) -> Result<()>;
    async fn assistant_created(&self, msg: &Message) -> Result<()>;
    async fn tool_pending(&self, exec: &ToolExecution) -> Result<()>;
    async fn tool_finished(&self, exec: &ToolExecution) -> Result<()>;
    async fn run_finished(&self, run: &RunRecord, usage: &Usage) -> Result<()>;
    async fn run_failed(&self, run: &RunRecord, err: &ErrorPayload) -> Result<()>;
}
```

- 实现方 `app-store`；测试用内存实现
- 所有写入幂等（按 run_id/call_id upsert），支持重试

## 10. 结构化输出（辅助任务）

用于：

- 会话标题：`prompt_typed::<SessionTitle>`，失败回退到首条消息截断
- 记忆抽取：从一轮对话提取 `decision|fact|preference` 条目
- 意图分类（可选）：决定是否检索、路由模型

约束：`retries(1)`；使用便宜模型；失败不阻塞主流程。

## 11. Durable Runs（M7）

当需要跨重启恢复审批/长任务时：

- 使用 `AgentRun` 可序列化状态机：`next_step()` → 执行模型/工具 → `model_response()` / `answer()`
- 状态写入 `runs.state_json`（含格式版本）
- 启动时恢复 `waiting_approval` 的 run，UI 直接展示审批
- 升级格式需写迁移，拒绝未知版本

v1 不做，但 `RunSink` 与状态枚举需为其预留字段。

## 12. 测试策略

| 层级 | 方式 |
| --- | --- |
| 映射 | 构造 `MultiTurnStreamItem` → 断言 `UiEvent` 序列 |
| 工具 | 直接调用 `ToolAdapter`（离线），覆盖边界/越界/截断 |
| 审批 | 假 broker 返回 allow/deny/timeout，断言 `DispatchAction` |
| 集成 | `rig-cassette` 录制真实 Gemini 流量，CI 回放流式+工具+错误 |
| 回归 | 每个已知故障（模型下线、429、max turns）各一条用例 |

## 13. 安全清单

- [ ] key 不出 Rust 进程；错误与日志 redact
- [ ] 工具参数先校验再执行；路径 canonicalize
- [ ] 写文件前生成快照，支持回滚（M7）
- [ ] shell 默认关闭；开启后审批 + 白名单 + 超时 + 进程组清理
- [ ] 工具输出转义后再进入 UI（Markdown 禁 HTML）
