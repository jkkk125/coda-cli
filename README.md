# @coda-ai/cli

透明、可观察的本地命令行 coding agent（命令名 `coda`）。使用 TypeScript + Ink（React for CLI）+ Node.js 原生 `node:sqlite` 构建，涵盖全屏流式 TUI、Responses API 流式输出、工具调用、skills、上下文压缩、会话持久化与明文长期记忆系统。

## 安装与使用

要求 **Node.js `>= 22.5.0`**（依赖内置 `node:sqlite`），支持 macOS、Linux 与 Windows（Windows 下 `run_shell` 自动使用 PowerShell）。

```bash
# 使用 pnpm 全局安装（推荐）
pnpm add -g @coda-ai/cli

# 或使用 npm 全局安装
npm install -g @coda-ai/cli

# 升级到最新版本
pnpm add -g @coda-ai/cli@latest

# 不安装直接临时运行
npx @coda-ai/cli
```

在任意项目目录下直接启动：

```bash
cd /path/to/your-project
coda
```

首次启动时若未配置默认模型，按提示执行 `/model add`（交互式表单，支持上下键选择与 API Key 掩码输入）添加供应商和模型即可开始对话。

### 终端交互快捷键

- `Enter`：发送消息，或直接执行补全菜单中选中的斜杠命令
- `Shift+Enter` / `Option+Enter` / `Ctrl+J` / 行尾 `\` + `Enter`：多行换行（粘贴多行文本自动保留换行，不会误提交）
- `PgUp` / `PgDn` 或 `Shift+↑` / `Shift+↓`：上下翻阅对话历史（提交新消息自动回到最底部）
- 输入 `/`：在输入框上方弹出斜杠命令补全菜单（`↑↓` 选择、`Tab` 补全并追加空格、`Esc` 清除）
- `Ctrl+C`：有未发送输入时先清空输入，空输入时优雅退出（`Ctrl+D` 同理）

### 常用斜杠命令

| 命令 | 说明 |
| :--- | :--- |
| `/model` | 管理供应商与模型配置（`add` / `use [别名]` / `rm` / `provider`，无参 `/model use` 弹出模型选择器） |
| `/session` | 查看并切换历史会话（切换后清屏回放该会话最近 10 轮历史）：无参弹出列表选择器（`↑↓` 选择、`Enter` 直接切换），`/session ls [条数]` 打印含完整 id 的列表便于复制，`/session <uuid>` 直接切换 |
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

因包含 Ink `.tsx` 组件，本地开发通过 `tsc` 编译到 `dist/` 后启动（零 `esbuild` 依赖，与发包产物完全同构）：

```bash
pnpm install
pnpm run dev             # 编译并启动本地 TUI（pnpm run build && node dist/main.js）
pnpm run typecheck       # 类型检查（tsc --noEmit）
pnpm run build           # 编译 src/ 到 dist/ 并拷贝 SQL 迁移
```

## 发布流程

本仓库通过 `.github/workflows/publish.yml` 配合 **npm Trusted Publishing（OIDC）** 自动发布到 npm 并生成 GitHub Release：

- 日常 `git push` 推送代码到 `main` **不会**触发发布。
- 仅推送以 `v` 开头的版本 tag（如 `v0.1.5`）时，才会触发 GitHub Actions 自动执行 `typecheck` → `build` → `npm publish --provenance` → 创建 GitHub Release。

发布新版本步骤（先确保所有改动已 `git commit`，工作区干净）：

```bash
# 1. 递增版本号并自动创建提交与 v* tag（三选一）
pnpm version patch   # 修订号 +1（0.1.4 -> 0.1.5，修 bug / 小改动）
# pnpm version minor # 次版本号 +1（0.1.4 -> 0.2.0，新增功能）
# pnpm version major # 主版本号 +1（0.1.4 -> 1.0.0，破坏性变更）

# 2. 推送提交和对应的版本 tag，触发自动发布
git push --follow-tags
```

> 提示：GitHub Actions 规定单次 push 超过 3 个 tag 时会静默跳过触发；如果本地积压了多个未推 tag，可改用 `git push origin vX.Y.Z` 单独推送目标版本 tag。

## 项目目标与协作方式

这是一个学习项目，目标是理解 agent 的各个核心机制，而不是黑盒交付一个成品。

- AI 先讲清楚概念、取舍和要关注的重点，再指出代码里对应的位置。
- 每一步尽量小、可观察，用日志或 `agent_usage` / `agent_messages` 的数据来验证。
- 做完一步，在 `CHANGELOG.md` 里补一条（改了什么、为什么、怎么验证、哪些没验证）。

该约定同样写在 `AGENTS.md` 里，后续对话都适用。

## 文档索引

- `AGENTS.md`：仓库结构、开发与构建命令、代码风格和协作约定。
- `CHANGELOG.md`：每次改动的记录，最新的在前。
