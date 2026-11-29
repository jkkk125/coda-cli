# agent-basic

用 TypeScript 学习 agent 机制的实验项目：Responses API 流式输出、工具调用、MCP、skills、会话持久化、明文长期记忆系统。

```bash
pnpm install
node src/main.ts                             # 启动，第一次提问时创建新会话
# 运行中：
#   /model    管理供应商与默认模型        /context 查看上下文占用
#   /compact  手动压缩上下文              /session <uuid> 切换会话
#   /memory   查看/搜索/整理长期记忆      /help    查看全部命令 / /exit 退出
```

配置见 `AGENTS.md` 的安全与配置一节。

## 记忆模块工作流程

长期记忆以明文 Markdown 存放在 `~/.coda/memory/` 下（按 `global` 与向上查找 `.git` 确定的 `projects/<key>` 隔离），采用**三级冷热分层（L1 热索引冻结 / L2 按需读取 / L3 冷层检索）**与**写分离（`inbox` 在线追加、`entries` 异步整理、`archive` 归档可回溯）**设计：

```mermaid
sequenceDiagram
  actor User as 用户
  participant CLI as main.ts / prompt.ts / tools
  participant Sched as memory/scheduler.ts
  participant Cons as memory/consolidate.ts
  participant Lock as memory/lock.ts
  participant Store as memory/store.ts & stats.ts
  participant LLM as OpenAI API

  Note over User,Store: 1. 启动：冻结 L1 热索引（保护 Prompt Cache）+ 异步补理残留 inbox
  User->>CLI: 启动 node src/main.ts
  CLI->>Store: formatMemoryIndexForPrompt()（B 类型保底 + C 热度排序 + 硬预算截断）
  Store-->>CLI: 返回精简标题索引（超预算条目沉入冷层并提示 memory_search）
  CLI->>Sched: maybeScheduleBackgroundConsolidation(trigger="startup")
  Sched-->>CLI: 若 inbox 非空则启动同进程异步 Promise 并立刻返回

  Note over User,Store: 2. 对话：L2 按需读取（记热度）/ L3 冷层检索 / 在线写 inbox
  User->>CLI: 提问或要求记住偏好/规则
  CLI->>LLM: 发送冻结的 instructions + history
  LLM-->>CLI: memory_search(query)（检索含冷层在内的全量 Markdown）
  CLI->>Store: searchMemories() 返回加权摘要与预览片段
  LLM-->>CLI: memory_read(scope, bucket, file)
  CLI->>Store: readMemory() 返回全文并写入 .stats.json 热度统计
  LLM-->>CLI: memory_note(scope, type, title, content)
  CLI->>Store: appendInboxNote() 原子追加至 inbox/（不改 instructions）
  CLI->>Sched: maybeScheduleBackgroundConsolidation(trigger="note_saved")
  Sched-->>CLI: inbox >= 3 或最早一条满 10 分钟时启动异步整理

  Note over Sched,LLM: 3. 后台异步整理（不阻塞前台，跨终端文件锁防并发）
  Sched->>Cons: consolidateScope(scope)
  Cons->>Lock: withScopeLock() 抢占 .consolidate.lock（wx 原子锁 + 死锁回收）
  Cons->>Store: 读取 entries/ 与 inbox/ 快照
  Cons->>LLM: zodTextFormat 生成结构化计划（CREATE / UPDATE / DELETE）
  Cons->>Cons: 全量前置校验（拦截幻觉文件名、防重名覆盖）
  Cons->>Store: 原子写入 entries/ → 仅归档本轮快照 inbox 至 archive/
  Cons->>Lock: finally 释放锁
  Sched->>Store: 追加 ~/.coda/memory/consolidate.log（/memory log 查看）

  Note over User,Sched: 4. 退出收尾
  User->>CLI: 输入 /exit
  alt 盘中异步整理恰好仍在执行
    CLI->>Sched: await waitForBackgroundConsolidation()
  else 无在途任务（绝大多数情况）
    CLI-->>User: 瞬间退出
  end
```

## 项目目标与协作方式

这是学习项目，目标是理解 agent 的各个机制，而不是快速得到一个成品。

- AI 先讲清楚概念、取舍和要关注的重点，再指出代码里对应的位置。
- 每一步尽量小、可观察，用日志或 `agent_usage` / `agent_messages` 的数据来验证。
- 做完一步，在 `CHANGELOG.md` 里补一条（改了什么、为什么、怎么验证、哪些没验证）。

该约定同样写在 `AGENTS.md` 里，后续对话都适用。

## 文档索引

- `AGENTS.md`：仓库结构、开发命令、代码风格和协作约定。
- `CHANGELOG.md`：每次改动的记录，最新的在前。
- `docs/learning-log.md`：2026-11-18 及之前的探索和拆分记录（历史，不再追加）。
