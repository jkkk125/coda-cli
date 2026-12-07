# @coda-ai/cli

透明、可观察的本地命令行 coding agent（命令名 `coda`）。使用 TypeScript + Ink（React for CLI）+ Node.js 原生 `node:sqlite` 构建，涵盖全屏流式 TUI、Responses API 流式输出、工具调用、MCP Server 接入、只读调研子代理、skills、上下文压缩、会话持久化，以及明文 Markdown 长期记忆 + 向量/BM25 混合检索。

## 安装与使用

要求 **Node.js `>= 24`**（依赖内置 `node:sqlite`，构建脚本用 Node 原生类型剥离直接跑 `.ts`），支持 macOS、Linux 与 Windows（Windows 下 `run_shell` 自动使用 PowerShell）。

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
- `↑` / `↓`：单行时浏览并回填历史输入（进入前会保留当前草稿，`Esc` 原样恢复）；多行时先在行间移动，到首/末行边界再切历史
- 输入 `/`：在输入框上方弹出斜杠命令补全菜单（`↑↓` 选择、`Tab` 补全并追加空格、`Esc` 清除）
- `Ctrl+O`：打开详情覆层查看完整工具输出、思考与长期记忆全文（`↑↓` 选择、`Tab` 切换「全部 / 记忆 / 工具 / 思考」、`Enter` 展开、`Esc` 关闭）
- `Ctrl+U`：清空当前输入；`Ctrl+A` / `Home`、`Ctrl+E` / `End`：跳到行首 / 行尾
- `Ctrl+C`：有未发送输入时先清空，空输入时优雅退出；忙碌（生成中）时直接退出进程
- `Ctrl+D`：仅在输入框为空时退出

> 对话历史靠终端原生滚动条翻阅（主屏使用 `<Static>` 输出，保留原生 scrollback）。`PgUp` / `PgDn` 与 `Shift+↑/↓` 在输入框内被显式忽略，避免改写历史时误触；它们只在详情覆层、模型 / 会话选择器等弹窗内生效。

### 常用斜杠命令

| 命令 | 说明 |
| :--- | :--- |
| `/model` | 模型中心：无参打开交互式切换面板；子命令 `add`（大厂预设或自定义网关接入）、`use [别名]`（省略别名弹出搜索选择器）、`rm [别名]`、`ls`、`presets`（查看内置预设与环境变量探测状态）、`test [供应商]`、`provider [ls\|add\|edit\|rm\|test]` |
| `/mcp` | 打开 MCP 管理面板：查看各 Server 连接状态与工具、`Space` 启停、`r` 重连、`d` 删除（写回 `disabled`）、`R` 重载配置、`Tab` 切换「工具 / 日志」页 |
| `/session` | 查看并切换历史会话（切换后清屏回放该会话最近 10 轮历史）：无参弹出列表选择器（`↑↓` 选择、`Enter` 直接切换），`/session ls [条数]` 打印含完整 id 的列表便于复制，`/session <uuid>` 直接切换 |
| `/context` | 查看当前模型、上下文消息构成与最近一轮 token 统计 |
| `/compact [关注点]` | 手动压缩当前会话上下文 |
| `/memory` | 查看、搜索、删除、整理长期记忆及 Embedding 配置（`list` / `show <scope> <bucket> <file>` / `search` / `rm` / `consolidate [global\|project] [--dry-run\|--bg]` / `embedding [set\|clear]` / `log`） |
| `/help` | 查看全部斜杠命令 |
| `/exit` | 退出程序 |

### 内置工具

工具定义与执行都放在 `src/tools/` 下，`registry.ts` 负责汇总并按名分发：

| 工具 | 说明 |
| :--- | :--- |
| `get_current_time` | 查询指定时区当前时间 |
| `read_file` | 读取文件（相对路径以启动目录为基准） |
| `list_files` | 递归列目录结构，自动跳过 `.git` / `node_modules` / `dist` 等，最多 200 项 |
| `grep_files` | 按关键词或正则搜索，最多 50 条命中（单文件 512KB 上限，单行截断 200 字符） |
| `run_shell` | 执行 shell 命令（macOS/Linux 用 `sh -c`，Windows 用 PowerShell）：默认 60s、最长 300s，输出上限 20000 字符 |
| `apply_patch` | 以补丁格式修改文件（模型直接输出补丁文本，由 `applyDiff.ts` 解析应用） |
| `memory_note` | 向长期记忆收件箱写一条记录并触发后台整理 |
| `memory_read` / `memory_search` | 读取 / 检索长期记忆（向量 + BM25 混合检索，未配 Embedding 时自动降级为关键词检索） |
| `subagent` | 派发只读调研子代理（独立上下文读代码，只回结论），最多 15 轮 |
| `deepseek_web_search` / `deepseek_read_url` | 仅当激活模型是 `deepseek-flash*` 时挂载（该系列没有服务端联网），直连 `api.deepseek.com` 的 tools 接口 |
| `mcp__<server>__<tool>` | 由已连接的 MCP Server 工具桥接而来 |

此外，OpenAI / DeepSeek / 火山方舟 / xAI 等支持服务端联网的供应商会自动启用 hosted `web_search`（见 `src/presets.ts` 的 `supportsHostedWebSearch`）。

### 内置厂商预设

`/model add` 内置 8 家开箱即用的预设（`src/presets.ts`）：OpenAI、DeepSeek、OpenRouter、阿里云百炼（Qwen）、火山方舟（豆包）、Moonshot（Kimi）、xAI（Grok）、MiniMax。

- 选中预设后会自动填好 Base URL，只需填 API Key。
- 若环境里已存在对应的 `*_API_KEY`（如 `OPENAI_API_KEY`、`DASHSCOPE_API_KEY`、`ARK_API_KEY`、`MOONSHOT_API_KEY` 等），会提示一键导入；`/model presets` 可以查看各厂商的探测状态。
- 也支持接入任意自定义 OpenAI 兼容网关（Ollama、vLLM、自建中转等），Base URL 与 Key 都自行填写。
- `/model test [供应商]` 会拉一次 `GET {baseUrl}/models` 验证连通性与延迟，同时列出该账号可用的模型。

### 数据与配置目录

- 所有本地状态默认存放在 `~/.coda/`（权限 `0o700`），支持通过环境变量 `CODA_HOME` 覆写以隔离测试：
  - `~/.coda/coda.db`：SQLite 数据库（供应商、模型、会话、消息、token 用量），启动时自动执行迁移。
  - `~/.coda/mcp.json`：全局 MCP Server 配置（项目级配置放在 `<项目根>/.agents/mcp.json`，同名项以项目级为准）。
  - `~/.coda/memory/`：明文 Markdown 长期记忆，按 `global/` 与各项目根目录对应的 `projects/<项目名>-<sha256 前 8 位>/` 隔离；每个作用域下再分 `inbox/`（待整理）、`entries/`（正式记忆）、`archive/`（已归档），并附带 `.stats.json`（阅读热度）、`.consolidate.lock`（跨进程锁）等侧车文件。
  - `~/.coda/memory/consolidate.log`：后台整理日志（`/memory log` 查看）。
  - `~/.coda/input-history.json`：输入框历史记录。
- 如果当前工作目录存在 `.agents/skills/*/SKILL.md`，启动时会自动读取其 frontmatter 摘要注入系统提示。

## 接入 MCP Server

配置格式兼容 Claude Code 的 `mcpServers` 结构，按优先级读取 `~/.coda/mcp.json` 与 `<项目根>/.agents/mcp.json`（同名 Server 以项目级覆盖全局，其余按名字排序合并）：

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp/workspace"]
    },
    "remote-docs": {
      "type": "http",
      "url": "https://example.com/mcp",
      "headers": { "Authorization": "Bearer ${DOCS_TOKEN}" },
      "timeoutMs": 30000
    }
  }
}
```

- 支持 `stdio`（`command` / `args` / `env` / `cwd`）与 `http`（`url` / `headers`）两种传输；省略 `type` 时按是否含 `command` 自动推断。默认超时 30s，可用 `timeoutMs` 覆盖；`"disabled": true` 可临时停用。
- `${VAR}` 占位符在建连前展开，查找顺序为项目根目录 `.env` → `process.env`；缺失变量会报错而不会回退。**含密钥的 `.env` 与 `.agents/mcp.json` 不要提交。**
- 目前没有 CLI 子命令写配置，直接编辑 JSON 后在 `/mcp` 面板按 `R` 重载即可；面板内可以启停、重连、删除 Server 并查看最近 50 行 stderr 日志。
- 连接状态显示在底部状态栏（`MCP: x/y (n tools)`），启动时在后台并发连接，单个 Server 失败不会影响其他 Server。

## 长期记忆与向量检索

长期记忆是磁盘上的明文 Markdown，不依赖模型隐式记忆：

- **L1 热层**：每次构建运行时，把 `global` 与当前项目 `entries` 的索引注入系统提示（每作用域最多 20 条，另有最多 5 条 inbox），排序兼顾类型重要性与最近活跃度，超出预算的条目会提示模型改用 `memory_search` 检索。
- **L3 冷层**：`memory_search`（工具）与 `/memory search`（命令）执行**向量 + BM25 关键词混合检索**，用 RRF 融合两路结果。
- 向量检索需要先配置一个 OpenAI 兼容的 Embedding 端点；**不配置也能用**，此时自动退回纯关键词 BM25 检索：

```bash
/memory embedding set     # 依次填写 Base URL、Model ID、API Key（会先做一次连通性测试再保存）
/memory embedding clear   # 清除配置，L3 退回关键词检索
```

默认示例是 SiliconFlow 的 `https://api.siliconflow.cn/v1` + `BAAI/bge-m3`；本机 Ollama 等免 Key 接口可以把 API Key 留空。配置保存在 SQLite 的 `memory_embedding_config` 表，向量以 Float32 BLOB 存在 `memory_vectors` 表，按内容哈希增量更新。

- 整理（consolidation）由后台异步完成：启动时若收件箱有内容、或单次会话中 inbox 累计 ≥ 3 条且最早一条已等待 10 分钟，会自动触发；也可以用 `/memory consolidate`（`--dry-run` 预览、`--bg` 后台执行）手动触发。
- 整理器用模型做结构化输出（create / update / delete），并在本地校验（防止编造文件名、越界删除），写盘成功后才会归档 inbox。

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
