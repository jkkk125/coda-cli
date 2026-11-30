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

## 项目目标与协作方式

这是一个学习项目，目标是理解 agent 的各个核心机制，而不是黑盒交付一个成品。

- AI 先讲清楚概念、取舍和要关注的重点，再指出代码里对应的位置。
- 每一步尽量小、可观察，用日志或 `agent_usage` / `agent_messages` 的数据来验证。
- 做完一步，在 `CHANGELOG.md` 里补一条（改了什么、为什么、怎么验证、哪些没验证）。

该约定同样写在 `AGENTS.md` 里，后续对话都适用。

## 文档索引

- `AGENTS.md`：仓库结构、开发与构建命令、代码风格和协作约定。
- `CHANGELOG.md`：每次改动的记录，最新的在前。
