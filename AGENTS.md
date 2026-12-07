# 仓库指南

## 项目目标与协作方式

这是一个**学习项目**，目标是理解 agent 的工作机制（流式输出、工具调用、MCP、skills、会话持久化、上下文压缩、长期记忆、CLI 构建与发布）。助手的重点是帮用户理解其中的机制和取舍，而不只是交付代码。

- 先讲概念：说明这个机制为什么存在、解决什么问题、有什么取舍，然后再谈代码。
- 指出仓库中对应的关键位置（文件和函数），并点明一两个值得关注的要点。
- 把工作拆成用户能自己动手、能观察结果的小步骤。建议该打印什么日志、查询什么数据（如 `agent_usage`、`agent_messages`、`models`、`providers`）、对比什么指标来验证结果。
- 当用户明显在自己思考时，优先用引导性问题或提示，而不是直接给完整答案；用户要答案时再给。
- 一个步骤完成后，建议把改动和学到的要点记到 `CHANGELOG.md`（最新的在前）；`README.md` 只做项目介绍与使用说明。
- 解释使用中文，除非用户切换语言；代码和标识符使用英文。

## 项目结构与模块组织

本仓库是一个用 TypeScript 编写、可发布到 npm（`@coda-ai/cli`，命令名 `coda`）的本地命令行 agent。

- `src/main.ts`：CLI 入口（含 `#!/usr/bin/env node`）。加载当前激活模型配置、组装运行时与工具表、启动 Ink 主屏幕（Primary Screen）流式 TUI 并在退出后收尾后台任务。
- `src/loop.ts`：agent 循环 `ask()`（请求模型 → 执行工具 → 再请求）。依赖全部由参数传入，自己不打印、不落库，通过 `onEvent` 回调对外发事件（`stream` / `tool_start` / `tool_end` / `round_end` / `round_commit` / `turn_end` / `max_rounds_reached` / `summary`）。连续的无副作用（`concurrencySafe`）工具会并行执行，遇到有副作用的工具先串行 flush；`maxRounds` 默认 50，用尽后追加一次非流式总结。
- `src/prompt.ts`：组装系统提示（含 `skills.ts` 读出的 skills 摘要与 `memory/store.ts` 提供的 L1 长期记忆热索引），在每次构建运行时冻结以保护 Prompt Cache。热层有硬预算：每作用域最多 20 条 entries + 5 条 inbox，排序兼顾类型重要性与最近活跃度，超预算部分只留一句「另有 N 条较冷记忆，请调用 memory_search」。
- `src/ui/`：Ink 主屏幕流式 TUI 层（`types.ts` UI 状态模型、`reducer.ts` 将 `AgentEvent` 归约为 UI 状态、`App.tsx` 基于 `<Static>` 历史流与防溢出底部动态区的主控、`DetailOverlay.tsx` 是 `Ctrl+O` 详情覆层、`components/` 下还有 `WelcomeCard`、`MultilineInput`、`PromptOverlay`、`McpPanel`、`TurnView`、`StatusBar`、`Spinner`；`history.ts` / `inputHistory.ts` / `textWrap.ts` 是纯工具）。
- `src/session.ts`：会话持久化（读历史、存一轮对话、新建会话、起标题、压缩摘要落库、usage 记账）；`src/types.ts` 放循环和持久化共用的类型。
- `src/compact.ts`：手动全量压缩 `/compact` 的摘要生成与消息转换逻辑。
- `src/config.ts`：SQLite 供应商（`providers`）与模型（`models`）配置的 CRUD、API Key 脱敏及原子切换当前激活模型。
- `src/paths.ts`：统一路径解析：`getCodaHome()`（默认 `~/.coda`，支持 `CODA_HOME` 覆盖）、`getDbPath()`、`getMemoryRoot()`、`resolveProjectRoot()`（向上找最近的 `.git`，找不到回退 cwd，并先 realpath 避免 `/tmp` 与 `/private/tmp` 算出不同 key）、`getProjectKey()`（`<净化后的 basename>-<sha256(absPath) 前 8 位>`）、`getScopeMemoryDir()`、`getGlobalMcpConfigPath()`、`getProjectMcpConfigPath()`、`getInputHistoryPath()`，以及基于 `import.meta.dirname` 寻址的 `getMigrationsDir()`。
- `src/presets.ts`：内置 8 家供应商预设（OpenAI / DeepSeek / OpenRouter / 阿里百炼 / 火山方舟 / Moonshot / xAI / MiniMax）的纯只读元数据：`baseUrl`、`envVars`（`/model add` 时按 `*_API_KEY` 自动探测并导入）、`supportsHostedWebSearch`（是否启用 hosted `web_search`）、`fetchRemoteModels()`（拉 `/models` 列表，也用于连通性测试）。
- `src/skills.ts`：从当前工作目录的 `.agents/skills/*/SKILL.md` 读取 frontmatter 摘要。
- `src/commands/`：斜杠命令分发器与各子命令实现（`model`、`mcp`、`session`、`context`、`compact`、`memory`，以及直接定义在 `index.ts` 里的内置 `help` / `exit`），`types.ts` 定义与终端解耦的 `CommandUI` 端口（含 `prompt` / `select` / `confirm` / `openMcpPanel` / `registerDetails`）与 `CommandContext`（`getRuntime` / `reloadRuntime` / 会话切换与回放）。
- `src/memory/`：明文 Markdown 长期记忆模块。`store.ts` 是唯一读写入口（inbox/entries/archive、frontmatter、热层索引 `formatMemoryIndexForPrompt`、混合检索 `searchMemories`）；`bm25.ts` 是纯内存 Okapi BM25（中英混合分词，title×3 / description×2 字段加权）；`embedding.ts` 管 Embedding 配置 CRUD 与 OpenAI 兼容 `/v1/embeddings` 调用；`vectorIndex.ts` 按 `contentHash + modelId` 增量同步向量；`stats.ts` 用 `.stats.json` 侧车记阅读热度；`consolidate.ts` 负责结构化整理与本地校验；`lock.ts` 是跨进程作用域文件锁（PID 存活检测 + 10 分钟 stale 回收）；`scheduler.ts` 负责触发判定与进程内后台调度；`log.ts` 写 `consolidate.log`；`types.ts` 放 scope / type / bucket 常量与类型。
- `src/tools/`：每个工具一个文件（定义和执行放在一起），`types.ts` 是统一的 `AgentTool` 接口，`registry.ts` 汇总工具并按名分发（`get_current_time`、`read_file`、`list_files`、`grep_files`、`run_shell`、`apply_patch`、`memory_note`、`memory_read`、`memory_search`、`subagent`，再追加 MCP 桥接工具）。`file.ts` 是三个只读检索工具，`shell.ts` 执行命令（Unix `sh -c` / Windows PowerShell），`workspace.ts` 负责相对路径与工作区解析，`apply-patch.ts` + `applyDiff.ts` 是补丁工具与解析器，`subagent.ts` 是只读调研子代理（工具表受限、最多 15 轮），`deepseek.ts` 提供 `deepseek_web_search` / `deepseek_read_url`（仅 `deepseek-flash*` 挂载，直连 `api.deepseek.com`，与 hosted `web_search` 互斥）。
- `src/mcp/`：MCP 客户端集成。`config.ts` 解析 Claude Code 兼容的 `mcpServers`（stdio/http、`disabled`、`timeoutMs`、建连前展开 `${VAR}`，查项目 `.env` → `process.env`）；`manager.ts` 是进程级 `McpManager`（并发连接、故障隔离、保留每 Server 最近 50 行 stderr）；`bridge.ts` 把已连接 Server 的工具桥接成 `mcp__<server>__<tool>`；`types.ts` 放配置与快照类型。
- `src/drizzle/`：SQLite 连接（通过 `drizzle-orm/node-sqlite` 使用 Node 内置 `node:sqlite`，启动时自动执行幂等迁移）、`schema.ts` 中的表定义，以及 `migrations/` 下的 SQL 迁移文件。
- `scripts/build.ts` & `tsconfig.build.json`：发布构建脚本（Node 24 原生类型剥离直接执行；清理 `dist/` → `tsc` 编译并自动将相对导入 `.ts` 改写为 `.js` → 复制 `drizzle/migrations` → 为 `dist/main.js` 赋可执行权限）。

仓库没有专门的测试目录。

### 数据库与磁盘布局

`src/drizzle/schema.ts` 共 7 张表：

- `agent_sessions` / `agent_messages` / `agent_usage`：会话元信息、消息条目（`type` + 原始 `item` JSON，`(session_id, position)` 唯一）、每轮 token 记账（`source` 区分 `agent_round` / `session_title` / `summary`）。
- `providers` / `models`：供应商（`name`、`base_url`、明文的 `api_key`）与模型别名（`name` 是别名，`model_id` 是真实 ID，部分唯一索引保证全局仅一条 active）。
- `memory_embedding_config` / `memory_vectors`：Embedding 配置单行表（与聊天模型解耦）与向量表（`scope_key` = `global` / `project:<abs path>`，Float32 BLOB，`(scope_key, bucket, file)` 唯一）。

长期记忆目录（`~/.coda/memory/`）：

```text
memory/
  consolidate.log                     # 后台整理日志（/memory log）
  global/{inbox,entries,archive}/     # 全局作用域
  projects/<basename>-<sha8>/         # 每个项目一个作用域
    .project-root                     # 记录原始项目绝对路径
    .stats.json                       # 阅读热度侧车（不动 .md 正文）
    .consolidate.lock                 # 跨进程整理锁
    {inbox,entries,archive}/
```

不进 SQLite 的还有 `~/.coda/mcp.json`（全局 MCP 配置）、`~/.coda/input-history.json`（输入历史）。

### 长期记忆的数据流

- **写入**：`memory_note` / `/memory` 只往 `inbox/` 追加明文条目，然后 fire-and-forget 触发后台整理，不阻塞当前回合。
- **整理**：`scheduler.ts` 的触发条件是「启动时 inbox 非空」或「本次会话 inbox 累计 ≥ 3 条且最早一条已等待 10 分钟」或手动 `--bg`；整理器用模型做 zod 结构化输出（create / update / delete），在本地做全量校验（防编造文件名、防越界删除、重名自动加后缀），写盘成功后**才**归档 inbox。
- **读取（L1）**：`formatMemoryIndexForPrompt()` 生成注入系统提示的热索引，受上面 20 / 5 的预算限制。
- **读取（L3）**：`searchMemories()` 是混合检索 = 向量余弦（阈值 `DEFAULT_MIN_VECTOR_SCORE = 0.4`）+ BM25 双路召回 + RRF 融合（`RRF_K = 60`）；未配置 Embedding 或调用失败时优雅降级为纯关键词，并在结果里返回 `mode: 'keyword'` 与 `fallbackReason`。
- 向量检索需要额外配置一个 OpenAI 兼容的 Embedding 端点（`/memory embedding set`，默认示例 SiliconFlow + `BAAI/bge-m3`，本机 Ollama 可免 Key），配置存在 `memory_embedding_config` 表而非环境变量。

## 构建、测试与开发命令

使用 pnpm 作为包管理器，运行环境要求 Node.js `>= 24`。

- `pnpm install`：安装依赖。
- `pnpm run dev`：编译 `src/` 到 `dist/` 并启动本地交互式 TUI（因含 `.tsx` 组件，不能直接 `node src/main.ts`）。
- `pnpm run typecheck`：仅做类型检查（`tsc --noEmit`），不输出文件。
- `pnpm run build`：执行 `scripts/build.ts`（Node 原生类型剥离），编译 `src/` 到 `dist/` 并拷贝 Drizzle SQL 迁移。
- `pnpm pack` / `pnpm publish --dry-run`：本地检查发布 tarball 内容与构建钩子（`prepublishOnly` 会自动先跑 `typecheck` 和 `build`）。
- `pnpm exec drizzle-kit generate`：根据 `src/drizzle/schema.ts` 变更生成迁移，供人工审阅。
- `pnpm exec drizzle-kit migrate`：把迁移应用到当前 `getDbPath()` 指向的数据库；执行前先确认目标库（可用 `CODA_HOME` 隔离）。

`pnpm test` 只是占位，会以错误退出。

## 代码风格与命名约定

使用 strict TypeScript 和 ESM，两空格缩进，相对路径导入显式带 `.ts` 扩展名（构建时由 `tsconfig.build.json` 的 `rewriteRelativeImportExtensions` 自动改写为 `.js`），适用处使用 type-only 导入。引号和分号风格跟随所在文件；项目没有配置格式化工具或 linter。函数和变量用 camelCase，类型用 PascalCase，数据库标识符用 snake_case。代码保持透明简单，让流式输出、工具调用和记忆读写的数据流可观察。

## 测试指南

项目没有配置测试框架，也没有覆盖率要求。改动后运行 `pnpm run typecheck`，涉及发布/路径/迁移的改动同时运行 `pnpm run build` 与 `npm pack --dry-run` 验证。调试数据库或记忆功能时，使用临时 `CODA_HOME`（如 `CODA_HOME=/tmp/coda-test`）避免污染日常 `~/.coda/` 数据。当自动化测试能提供有意义的回归保护时再添加；记录验证步骤，以及无法运行的检查项。

## 提交与 PR 指南

提交标题应简洁并说明改动内容（如 `feat: ...` / `fix: ...` / `chore: ...`）。PR 应说明行为变化、列出验证结果、关联相关 issue，并标明 schema、构建或发包配置的变更。

## 安全与配置

- 模型供应商与 API Key 通过交互命令 `/model add` 保存在本地 SQLite（`~/.coda/coda.db`，`api_key` 明文入库，脱敏只发生在展示层的 `maskApiKey()`），目录权限为 `0o700`，不再使用 `.env` 文件。
- Embedding 的 `api_key` 单独存在 `memory_embedding_config` 表，与聊天模型解耦；同样以明文入库，因此 `coda.db` 属于敏感文件。
- MCP 的凭据不要直接写进 JSON：`mcp.json` 里用 `${VAR}` 占位，宿主机启动前从 `<项目根>/.env` 或 `process.env` 展开（`.env` 已在 `.gitignore` 中）。
- 所有本地持久化数据默认位于 `~/.coda/`（含 `coda.db`、`memory/`、`mcp.json`、`input-history.json`），测试时通过环境变量 `CODA_HOME` 指向临时目录隔离。
- 项目级的 `<项目根>/.agents/mcp.json` 会随仓库提交，注意不要在里面留下真实密钥或内网地址。
- 不要提交任何凭据、数据库文件（`*.db`）、打包产物（`dist/`、`*.tgz`）或个人对话导出内容。
- agent 可以执行 shell 命令并修改文件，试用这些工具时请使用一次性的工作目录。
- Drizzle 迁移的生成和应用要分开进行；新增迁移后确认 `pnpm run build` 已把迁移复制到 `dist/drizzle/migrations/`。
