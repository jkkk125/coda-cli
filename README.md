# @coda-ai/cli

透明、可观察的本地命令行 coding agent（命令名 `coda`）。使用 TypeScript + Node.js 原生 `node:sqlite` 构建，涵盖 Responses API 流式输出、工具调用、skills、上下文压缩、会话持久化与明文长期记忆系统。

## 安装与使用

要求 **Node.js `>= 22.5.0`**（依赖内置 `node:sqlite`）。

```bash
pnpm add -g @coda-ai/cli
# 或 npm install -g @coda-ai/cli
```

在任意项目目录下直接启动：

```bash
cd /path/to/your-project
coda
```

首次启动时若未配置默认模型，按提示执行 `/model add` 添加供应商（Base URL / API Key）和模型即可开始对话。

### 常用斜杠命令

| 命令 | 说明 |
| :--- | :--- |
| `/model` | 管理供应商与模型配置（`add` / `use` / `rm` / `provider`） |
| `/session` | 查看当前会话，或 `/session <uuid>` 切换到历史会话 |
| `/context` | 查看当前模型、上下文消息构成与最近一轮 token 统计 |
| `/compact [关注点]` | 手动压缩当前会话上下文 |
| `/memory` | 查看、搜索、删除、整理长期记忆及后台日志（`list` / `show` / `search` / `rm` / `consolidate` / `log`） |
| `/help` | 查看全部斜杠命令 |
| `/exit` | 退出程序 |

### 数据与配置目录

- 所有本地状态默认存放在 `~/.coda/`（权限 `0o700`），支持通过环境变量 `CODA_HOME` 覆写以隔离测试：
  - `~/.coda/coda.db`：SQLite 数据库（供应商、模型、会话、消息、token 用量），启动时自动执行迁移。
  - `~/.coda/memory/`：明文 Markdown 长期记忆（按 `global/` 与各项目根目录对应的 `projects/<project-key>/` 隔离）。
- 如果当前工作目录存在 `.agents/skills/*/SKILL.md`，启动时会自动读取其 frontmatter 摘要注入系统提示。

## 本地开发与构建

开发模式直接用 Node 原生类型擦除运行 `.ts`（建议 Node 24+）：

```bash
pnpm install
node src/main.ts         # 本地直接启动
pnpm run typecheck       # 类型检查（tsc --noEmit）
pnpm run build           # 编译 src/ 到 dist/ 并拷贝 SQL 迁移
```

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
  User->>CLI: 启动 coda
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

这是一个学习项目，目标是理解 agent 的各个核心机制，而不是黑盒交付一个成品。

- AI 先讲清楚概念、取舍和要关注的重点，再指出代码里对应的位置。
- 每一步尽量小、可观察，用日志或 `agent_usage` / `agent_messages` 的数据来验证。
- 做完一步，在 `CHANGELOG.md` 里补一条（改了什么、为什么、怎么验证、哪些没验证）。

该约定同样写在 `AGENTS.md` 里，后续对话都适用。

## 文档索引

- `AGENTS.md`：仓库结构、开发与构建命令、代码风格和协作约定。
- `CHANGELOG.md`：每次改动的记录，最新的在前。
