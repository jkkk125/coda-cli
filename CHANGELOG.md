# Changelog

按日期倒序，新记录写在最前面。每条记：改了什么、为什么、怎么验证、哪些还没验证。

## 2026-12-07

### Changed

- 构建脚本改为 Node 原生类型剥离执行的 `scripts/build.ts`（删除 `scripts/build.mjs`）；`package.json` 的 `build` 脚本改为 `node scripts/build.ts`。
- `engines.node` 从 `>=22.5.0` 统一为 `>=24`（与 CI `.github/workflows/publish.yml` 的 `node-version: '24'` 对齐；Node 24 默认开启 type stripping，无需 `--experimental-strip-types`）。
- `README.md` / `AGENTS.md` 同步更新 Node 版本要求与构建脚本路径说明。
- 为什么：构建脚本本身是「跑 tsc 之前」的入口，用 Node 24 直接跑 `.ts` 可避免引入 `tsx`/`esbuild`，同时把文档与引擎约束收成一条线。
- 验证：`pnpm run build` 通过；`dist/main.js` 保留 shebang 且为 `0o755`；`dist/drizzle/migrations` 已复制。语法仅用可擦除类型注解（无 `enum` / namespace），符合 Node type stripping 限制。

### Docs

- `AGENTS.md` 与 `README.md` 与代码对齐（只改文档，无代码改动）。此前两份文档停留在 1.2/1.3 阶段，缺失 MCP、只读子代理、向量检索三块能力，且 `AGENTS.md` 里还写着并不存在的 `src/tools/mcp.ts`。
  - `AGENTS.md`：修正 `src/tools/` 的 MCP 指向为 `src/mcp/` 并补 `file.ts` / `shell.ts` / `subagent.ts` / `deepseek.ts`；`src/memory/` 补齐 `bm25.ts` / `embedding.ts` / `vectorIndex.ts` / `types.ts`；新增 `src/presets.ts`、`src/mcp/`、`DetailOverlay.tsx`、`src/loop.ts` 事件类型与并发调度；新增「数据库与磁盘布局」（7 张表 + `~/.coda/memory/` 目录树）与「长期记忆的数据流」（写入 / 整理触发阈值 / L1 预算 / L3 混合检索与降级）两个小节；「安全与配置」补 Embedding Key 明文入库、`.agents/mcp.json` 与 `.env` 的凭据约定。
  - `README.md`：删掉错误的「`PgUp`/`PgDn` 翻阅对话历史」（`MultilineInput` 明确忽略这两个键）并修正 `Ctrl+D` 描述，补 `Ctrl+O` / `Ctrl+U` / `Ctrl+A` / `Ctrl+E` / 输入历史；命令表补 `/mcp`、补全 `/model` 与 `/memory` 的真实子命令；新增「内置工具」「内置厂商预设」「接入 MCP Server」「长期记忆与向量检索」四节；数据目录补 `mcp.json`、`input-history.json`、`consolidate.log` 与记忆作用域内部结构。
- 为什么同步：文档是学习项目的主要入口，`PgUp` 这类不存在的快捷键会直接误导使用；MCP 与混合检索是 1.3~1.5 新增的核心机制，缺文档等于用户和后续对话都发现不了。

### 验证

- 逐条对照 `src/commands/*`、`src/tools/*`、`src/mcp/*`、`src/memory/*`、`src/drizzle/schema.ts`、`src/paths.ts`、`src/presets.ts`、`src/ui/App.tsx` 与 `MultilineInput.tsx` 核对文中出现的命令名、工具名、表名、常量值（`MAX_PROMPT_ENTRIES_PER_SCOPE = 20`、`RRF_K = 60`、`DEFAULT_MIN_VECTOR_SCORE = 0.4`、`AUTO_CONSOLIDATE_MIN_NOTES = 3`、`DEFAULT_MCP_TIMEOUT_MS = 30_000`）与路径。
- 本次只改 Markdown，未运行 `pnpm run typecheck` / `build`；未实测文档中的 MCP 示例配置能否连上真实的 `@modelcontextprotocol/server-filesystem`。

## 2026-12-06

### Added

- 切换会话时**回放该会话历史**（真正“打开”旧会话，而不只是换 `sessionId`）：
  - 新增 `src/ui/history.ts`：纯函数 `buildHistoryEntries()` 把 `agent_messages.item`（OpenAI Responses 原生 item）还原成 TUI 的 `HistoryEntry`——`message` role=user 开启新一轮、assistant 变正文块、`function_call` / `custom_tool_call` 按 `call_id` 与 `*_output` 配对成工具卡片、`reasoning` 还原折叠思考块、`web_search_call` 还原 hosted 卡片、`developer`（只可能是 `/compact` 摘要）转一条压缩提示；输出截断沿用 `buildToolOutputPreview()`，但历史模式只保留**单行**预览，完整正文留给 `fullOutput`。
  - `src/commands/types.ts` 的 `CommandContext` 新增可选 `replaySessionHistory(sessionId, name, items)`；`/session` 切换成功后调用它，把**同一份** `loadHistory()` 结果交给 TUI（与模型上下文同源，不会把已压缩的旧消息复活）。
  - `src/ui/App.tsx` 实现回放：先把工具完整输出/思考注册进 Ctrl+O 详情覆层（复用 `extractTurnDetails()`），再 `stdout.write('\x1b[2J\x1b[3J\x1b[H')` 清屏（主屏幕模式下 `<Static>` 的历史已沉淀进 scrollback，只有 CSI 3J 能清掉），最后给 `<Static>` 递增 `key` 强制重新挂载——否则它记得“已渲染到第 N 条”，新历史一条都画不出来。
  - 回放默认只展示最近 10 轮用户提问（`DEFAULT_REPLAY_TURNS`），省略的轮数在回放头里说明；回放头同时打印会话名与完整 id。
- `/session` 增加会话列表查看与一键切换：
  - `src/session.ts` 新增 `listSessions({ limit })` 与 `SessionSummary`：按 `updated_at` 倒序取最近 N 个会话，并用一次 `group by` 批量统计 `agent_messages` 条数，避免逐会话查库的 N+1。
  - `src/commands/session.ts` 无参 `/session` 改为弹出交互式选择器（`ctx.ui.select`）：当前会话带 `[当前]` 徽章并默认高亮，`Enter` 直接切换、`Esc` 取消；切换逻辑抽成 `switchSession()`，仍保持“先 `getSessionInfo` + `loadHistory` 校验成功才替换 `sessionId`”的旧保证。
  - 选择器底部提供「≡ 打印完整会话列表」动作项，配合 `/session ls [条数]` 把带**完整 uuid** 的列表打印进 `<Static>` 对话区，可用终端左键拖选复制；每行附更新时间与消息条数。
  - `/session <id>` 直接切换的行为与输出保持不变；重复选中当前会话时只提示不再重载。
- 工具调用并发安全调度与只读代码探索工具：
  - `src/tools/types.ts` 为 `AgentTool` 与 `defineFunctionTool` 新增可选标记 `concurrencySafe?: boolean`（默认 `false` 保守串行），已为全部纯只读工具（`read_file`、`list_files`、`grep_files`、`get_current_time`、`memory_read`、`memory_search`、`subagent`）标注 `concurrencySafe: true`。
  - `src/loop.ts` 的 `runToolCalls()` 改为按顺序分批执行：连续的 `concurrencySafe: true` 工具自动通过 `Promise.all` 并行执行，遇到有副作用工具（`apply_patch`、`run_shell`、`memory_note`、MCP）先等前一批完成后严格串行执行，同时保持返回 `results` 顺序与模型原始 `output` 一致；`AgentOptions` 新增可选 `maxRounds?: number`（默认 `50`）。
  - `src/tools/file.ts` 新增 `list_files`（递归列目录，默认深度 3、最多 200 项，自动跳过 `.git`/`node_modules`/`dist`）与 `grep_files`（关键词或正则搜索代码行，跳过二进制与 > 512 KB 文件，最多返回 50 条 `路径:行号: 内容`），并注册进 `src/tools/registry.ts`。
- 只读调研子代理 `subagent`：
  - 新增 `src/tools/subagent.ts`：`buildReadOnlySubagentRegistry()` 按白名单构建只读工具表（物理排除 `apply_patch`、`run_shell`、`memory_note`、MCP 与 `subagent` 自身，杜绝写副作用和递归套娃）；`createSubagentTool()` 标记 `concurrencySafe: true`，在独立空上下文 `history = []` 中复用 `ask()`（`maxRounds = 15`），返回 `[subagent 完成 · 轮数 · 工具次数 · in/out tokens · 耗时]` 摘要头与精炼结论。
  - `src/tools/registry.ts` 与 `src/main.ts` 透传共享 `OpenAI` client 注册 `subagent`；`src/prompt.ts` 补充指导原则（跨多文件调研或并行分析多模块时优先派 `subagent`，读 1~2 个已知文件直接 `read_file`）。

### 学到的 / 设计取舍

- **Subagent 的本质是“上下文隔离 + 工具裁剪”，而不是复杂编排框架**：直接复用已解耦的 `ask()` 递归跑在 `history = []` 的独立上下文里，中间读过的大量源码随子上下文销毁，只把精炼结论回传主代理，既省后续轮次 token 又避免注意力稀释。
- **并行能力交给调度层，而不是塞进 `subagent` 内部**：通过 `AgentTool.concurrencySafe` 把“连续只读批次并行 + 写操作串行栅栏”统一做在 `loop.ts` 的 `runToolCalls()`，不仅避免了 `apply_patch` 与 `run_shell` 并行踩踏，还让同轮多个 `subagent` / `read_file` 自动并发执行；且现有 `reducer.ts` 已按 `callId` 独立更新工具卡片，TUI 零改动即可展示并行子代理并用 `Ctrl+O` 查看完整报告。
- **为什么补齐 `list_files` / `grep_files`**：此前仓库只有 `read_file`，探索代码依赖 `run_shell`；补齐这两个纯只读工具后，子代理无需授予 `run_shell` 即可独立完成目录定位与关键词检索，做到真正的物理只读隔离。
- **清楚当前极简版的边界**：同步只读版刻意不做并发写冲突（需 `git worktree`）、后台异步恢复（需持久化子代理 `conversationId`）与级联 `AbortSignal` 取消，先吃透最核心的上下文隔离与并发调度机制。

### 验证

- `pnpm run typecheck` 与 `pnpm run build` 通过。
- 假 stdin/stdout 挂载真实 `App` 端到端冒烟：输入 `/session <id>` 后捕获到 `\x1b[2J\x1b[3J\x1b[H` 清屏序列、回放头、目标会话用户首句、`✔ list_files (1080 字符)` 工具卡片、`💭 已思考（429 字 · Ctrl+O 查看全文）`、助手正文与状态栏会话名变化；连续切换两次各触发一次清屏且内容正确，无旧历史残留。
- 真实库 4 个会话 + 构造 item 验证 `buildHistoryEntries()`：155 条 item → 3 轮 6 条 entry（56 个工具卡片全部按 `call_id` 配对到输出、34 个思考块、6 段正文）；`maxTurns: 2` 正确省略更早轮次；空历史返回空 entries；`/compact` 摘要、孤立 `*_output`、`web_search_call` 均按预期处理。
- 用 `dist/session.js` 直接查询真实 `~/.coda/coda.db`：`listSessions({ limit: 5 })` 返回 `total: 29`、最近 5 条按 `updated_at` 正确倒序，消息条数（65 / 11 / 21 / 77 / 30）与 `agent_messages` 实际行数吻合。
- 尚未在 TUI 中逐项实测选择器的键盘交互与窄窗口下的滚动表现（沿用现有 `PromptOverlay` 的成熟实现，预期无差异）。
- 隔离脚本实测 `list_files(src/memory)`、`grep_files(scoreRecordsBM25)` 正常跳过 `.git`/`node_modules`/`dist` 并输出准确路径与行号。
- `runToolCalls()` 时序验证通过：`safeA(80ms) + safeB(60ms) + writeC(30ms) + safeD(20ms)` 实际执行线为 `start:A -> start:B -> end:B -> end:A -> start:C -> end:C -> start:D -> end:D`（总耗时 `134 ms`，输出顺序严格保持 `c1, c2, c3, c4`）。
- 隔离环境（临时 `CODA_HOME`）+ mock 流式响应验证 `subagent`：确认白名单 6 个只读工具齐全、4 个禁止项（`apply_patch`/`run_shell`/`memory_note`/`subagent`）均不存在；并发派发 2 个 2 轮 `subagent`（单轮模拟 40ms）总耗时 `89 ms`，正确输出轮数/工具/token/耗时统计头与最终调研结论。
- 尚未在真实大模型对话中长时间实测并发多 `subagent` 的提示词遵循效果与真实 token 节省比例。

## 2026-12-05

### Added

- 长期记忆 L3 冷层检索升级为 **Hybrid RAG（向量语义 + Okapi BM25 + RRF 融合）**：
  - `src/drizzle/schema.ts` 与迁移 `src/drizzle/migrations/20261204093712_add_memory_rag_tables/migration.sql` 新增两张 SQLite 表：
    - `memory_embedding_config`：单行独立 Embedding 配置表（固定 `id = 'default'`，与现有聊天 `models` 表解耦，支持聊天用 DeepSeek、向量用硅基流动 `BAAI/bge-m3` 等任意 OpenAI 兼容 `/v1/embeddings` 供应商）。
    - `memory_vectors`：向量衍生缓存表，按 `(scope_key, bucket, file)` 复合唯一索引隔离不同仓库，存 `model_id`、`content_hash`（sha256）、`dimension` 与 `blob` 格式的归一化 `Float32Array`（1024 维仅 4 KB）。
  - 新增 `src/memory/embedding.ts`：封装 Embedding 配置 CRUD、L2 归一化（`normalizeVector()`）、点积相似度（`dotProduct()`）、对齐安全的 `Float32Array` BLOB 序列化/反序列化，以及按 `item.index` 排序的批量向量化 `embedTexts()`。
  - 新增 `src/memory/vectorIndex.ts`：实现查询前懒同步 `syncScopeVectors()`，构造 `[type] title + 摘要 + 正文` 的结构化纯文本（6000 字符上限）并按 `(model_id, content_hash)` 增量 diff——未变复用 SQLite 缓存、新增/修改/换模型按 32 条分批重算并事务 UPSERT、磁盘已删除或已归档的旧记录自动清理。
  - 新增 `src/memory/bm25.ts`：零依赖纯 TypeScript 实现中英文混合分词（英文/数字按连续字母数字切分、中文按 2 字滑动窗口 bigram）与 Okapi BM25（Lucene 非负 IDF 变体、`k1 = 1.5`、`b = 0.75`，并对 `title ×3`、`description ×2` 做轻量字段加权）。
  - `src/commands/memory.ts` 新增 `/memory embedding [set|clear]` 命令：极简 3 步输入（Base URL → Model ID → API Key），保存前实发一次连通性测试并展示模型、维度与耗时。

### Changed

- `src/memory/store.ts` 将 L3 `searchMemories()` 由简单空格拆词关键字匹配改造为双路混合检索：
  - Dense 路用归一化点积算余弦相似度，过阈值 `DEFAULT_MIN_VECTOR_SCORE = 0.4` 才进入向量榜，防止无关查询硬凑 Top-K；
  - Sparse 路改由 `scoreRecordsBM25()` 对全量候选一次性算分（含全库 IDF 与文档长度归一化）；
  - 双路按各自 1-based 名次用 RRF（`k = 60`）融合排序；未配置 Embedding 或网络异常时自动优雅降级为纯 BM25，并透出 `fallbackReason`；
  - 返回结构扩展为 `MemorySearchResult`（`src/memory/types.ts`），附带 `mode`、`sync`（`cached / embedded / deleted`）、`queryLatencyMs` 与每条结果的 `vectorScore` / `keywordScore`。
- `src/commands/memory.ts` 的 `/memory search` 透明展示检索模式、增量缓存命中计数、query 耗时及每条拆解分（`[vec=0.xxx bm25=x.xx rrf=0.xxxx]`）；`src/tools/memory.ts` 的 `memory_search` 工具同步适配返回结构与语义搜索描述。

### 学到的 / 设计取舍

- **为什么只改造 L3，不动 L1 / L2，且 1 个 `.md` 文件 = 1 条向量**：L1 热层索引常驻系统提示需要冻结以保护 Prompt Cache，L2 `memory_read` 按路径精准读全文；本仓库是工具驱动的 **Agentic RAG**（模型自主改写 query 调 L3 查目录，再调 L2 读正文）。`entries/` 经整理器提炼后每篇均为单主题短文，配合 `BAAI/bge-m3` 的 8192 上下文无需复杂切块即可避免语义截断；`inbox/` 虽短命但通常只有 0~3 条，顺手纳入同步可让刚记完的笔记立刻具备语义可搜性。
- **为什么选择远程 OpenAI 兼容 API（如硅基流动免费 `BAAI/bge-m3`）而非内置本地 ONNX**：保持 `@coda-ai/cli` 零原生二进制依赖与轻量发包体积（与内置 `node:sqlite` 同理念），且复用现有 `openai` SDK；想离线本地跑时也可直接填本机 Ollama（`http://localhost:11434/v1`）零改动复用。
- **为什么用「Dense 向量 + Sparse BM25 + RRF」而不是纯向量或直接分数相加**：向量擅长同义语义与跨语言，但对 `0o700`、`CODA_HOME` 等精确标识符容易发糊；BM25 的 IDF 能自动压制“怎么/项目”等高频虚词（中文 bigram 副作用）并惩罚水文长文档，且在个人小语料下需采用 Lucene 的 `ln(1 + ...)` 非负 IDF 变体避免出现负分；RRF 只融合排名而非原始分数，规避了余弦相似度 `[0, 1]` 与 BM25 无界浮点数的量纲不一致问题。
- **几个容易踩的工程细节**：① `Buffer` 反序列化为 `Float32Array` 需先拷贝到新 `Uint8Array` 以防共享内存池 `byteOffset` 非 4 字节对齐抛 `RangeError`；② OpenAI Embeddings 响应不保证顺序，需按 `item.index` 排序；③ 懒同步必须传入该 `scope` 的**全量**磁盘记录（不能按 `params.type` 过滤后再 diff），否则按分类搜索时会误删其他分类的向量缓存；④ `memory_vectors` 必须带 `scope_key` 区分不同仓库，防止同名 `.md` 互相覆盖。

### 验证

- `pnpm run typecheck` 与 `pnpm run build` 通过，确认新迁移已复制至 `dist/drizzle/migrations/20261204093712_add_memory_rag_tables/`。
- 隔离环境（临时 `CODA_HOME`）脚本验证通过：自动迁移建表、配置 CRUD、`Float32Array` BLOB 存取与 L2 模长 `1.0000`；mock `/v1/embeddings` 验证首次全量建索引（`embedded=3, cached=0`）、二次全命中缓存（`cached=3, embedded=0`）、修改 1 条 + 删除 1 条增量更新（`cached=1, embedded=1, deleted=1`）、无关负样本被 `0.4` 阈值拦截、以及 API 故障时优雅降级为 `keyword` 模式。
- BM25 单元测试脚本验证通过：6 篇测试记忆中稀有词 `drizzle` 得分 `3.751` vs 仅命中高频词 `项目` 得分 `0.528`（约 7 倍区分度）；同样正文提及一次 `pnpm`，短文档得分 `0.937` > 超长杂记得分 `0.297`。
- 真实环境已使用硅基流动 `BAAI/bge-m3` 完成 `/memory embedding` 配置与连通性验证，并通过 Agent 调用 `memory_search` 实测返回 `hybrid: BAAI/bge-m3` 命中结果。
- 尚未基于大批量真实冷层记忆（> 20 条）系统评估召回率并校准 `DEFAULT_MIN_VECTOR_SCORE = 0.4` 阈值。

## 2026-12-03

### Changed

- TUI 架构由全屏 Alternate Screen 切回主屏幕（Primary Screen）+ Ink `<Static>`：
  - `src/main.ts` 将 `render()` 选项改为 `alternateScreen: false`，不再接管备用屏幕和终端鼠标上报，把滚动、左键拖选复制与 `Cmd+F` 搜索完整交还给终端原生缓冲区。
  - `src/ui/App.tsx` 移除手动滚屏状态（`scrollOffsetFromBottom`、`contentOffsetY` 主视口、`PgUp`/`PgDn`/`Shift+↑↓` 滚屏监听），改为用 `<Static>` 永久输出 `WelcomeCard`、初始提示、用户输入、命令通知与定稿的助手回合（显式传 `width={columns}` 抵消 `<Static>` 内部 `position: absolute` 导致的宽度收缩）。
  - `src/ui/App.tsx` 新增 `LiveTurnViewport`：流式回复未超出终端剩余高度时按自然高度渲染；单次流式回复极长超出窗口高度时自动贴底裁剪并提示上方已收起行数，防止动态帧超过终端行数触发 Ink 全清屏并向 scrollback 重复印出旧行，定稿后再一次性完整写入 `<Static>`。
  - `src/ui/components/StatusBar.tsx`、`WelcomeCard.tsx`、`MultilineInput.tsx`、`src/ui/types.ts` 与 `AGENTS.md` 同步清理过时的全屏滚屏 prop、文案与文档说明。

### 学到的 / 设计取舍

- **为什么从 Alternate Screen 退回 Primary Screen + `<Static>`**：在 Alternate Screen 下，终端没有原生 scrollback——不开鼠标上报时终端会通过 Alternate Scroll 把滚轮翻译成 `↑`/`↓` 误触发输入框历史；开了 SGR 鼠标上报（`?1000h`）虽能区分滚轮与方向键，但终端协议会把左键拖拽一起拦截导致无法直接选字复制，且字符行级重绘无法匹敌终端原生的 60/120Hz 惯性滚动。由于本项目的历史回合本就是定稿即不可变，切回 Primary Screen + `<Static>` 能一次性根治滚动丝滑度、触控板不误触输入历史与原生选字复制三个痛点（代价仅是退出后历史留在终端 scrollback 中）。
- **Primary Screen 下两个容易踩的 Ink 8 细节**：① `<Static>` 内部样式含 `position: 'absolute'`，子元素若不显式传 `width={columns}` 会收缩到内容宽度，导致边框卡片变窄；② 当动态区（`activeTurn`）流式输出超出终端行数时，Ink 会退回 `homeAndEraseDown` 清屏重画，每次新 token 都会把顶部的溢出流式行再次推入 scrollback 产生重复副本，因此必须对动态流式区做 `maxHeight` 贴底保护，定稿后再完整刷入 `<Static>`。

### 验证

- `pnpm run typecheck`、`pnpm run build` 与 `npm pack --dry-run`（tarball 64 个文件 / 97.5 kB）通过。
- 端到端自动化测试通过（使用临时 `CODA_HOME`）：验证未输出 `\x1b[?1049h`（Alternate Screen）与 `\x1b[?1000h`（鼠标上报）、`WelcomeCard`/用户输入/`/help` 仅写入 `<Static>` 一次、`↑`/`↓` 正常切换历史输入与恢复草稿；模拟 25 行超长流式回复在 14 行窗口下零次触发 `homeAndEraseDown` 全清屏、流式期显示折叠提示、定稿后首末行完整落入 `<Static>`。
- 真实 PTY 启动 `dist/main.js` 执行 `/help` 与 `/exit`（退出码 `0`）验证通过。
- 尚未在真实长对话 + 多轮工具调用下手工体验 macOS 终端里的触控板惯性滚动与拖选复制手感。

## 2026-12-01

### Added

- Ink 全屏（Alternate Screen）流式 TUI（彻底取代 `readline/promises` REPL）：
  - 新增运行依赖 `ink@8`、`react@19.3` 及开发依赖 `@types/react`；`tsconfig.json` 开启 `"jsx": "react-jsx"`，`tsconfig.build.json` 开启 `"sourceMap": true`（并在 `package.json` 的 `files` 中用 `"!dist/**/*.js.map"` 排除出发布包），`package.json` 新增 `"dev": "pnpm run build && node dist/main.js"`（不引入 `tsx`/`esbuild`，保持零 postinstall 构建脚本）。
  - 配套更新 `.vscode/launch.json` 与新增 `.vscode/tasks.json`：按 F5 自动先执行 `build` 再调试 `dist/main.js`，配合 `.js.map` 直接在 `src/*.ts(x)` 源码打断点。
  - 新增 `src/ui/types.ts` 与纯函数归约器 `src/ui/reducer.ts`：把 `loop.ts` 发射的 `AgentEvent` 按轮次（`r{round}-o{outputIndex}`）归约为思考块、工具调用卡片（含折叠输出预览与错误态）、正文块及最新一轮 `usage` 快照。
  - 新增 Ink 组件集 `src/ui/components/` 与主控 `src/ui/App.tsx`：
    - 全屏三段式画布（`alternateScreen: true` + `useWindowSize()`）：顶/中段是基于 Ink 8 `overflow="hidden" + contentOffsetY + useBoxMetrics` 的可滚动对话视口（顶部放置响应宽度的两栏 `WelcomeCard.tsx`，默认贴底跟随流式输出，支持 `PgUp`/`PgDn` 与 `Shift+↑↓` 翻阅历史）；思考过程流式期实时显示尾部 6 行，回合定稿后自动折叠为单行字数摘要（`💭 已思考（N 字）`）。
    - `MultilineInput.tsx`：底部横线分隔固定输入区，支持 `Enter` 提交、`Shift+Enter`（Kitty 协议自动协商）/ `Option+Enter` / `Ctrl+J` / 行尾 `\` 换行、Ink 8 原生 `usePaste` 括号粘贴防误提交、UTF-8/CJK 安全光标移动，以及输入 `/` 时在输入框**上方**弹出斜杠命令补全菜单（`↑↓` 选择、`Tab` 补全参数、`Enter` 执行）。
    - `PromptOverlay.tsx`：通过 Promise 挂起承接交互式命令表单，支持文本输入、API Key `*` 掩码、上下键列表选择（`/model add` 选供应商、无参数 `/model use` 一键切模型）与 `Y/n` 确认、`Esc` 取消。
    - `StatusBar.tsx`：最底行固定单行状态栏，展示当前激活模型、会话名称、滚屏偏移提示、最近一轮实测 `input/output tokens` 与 `cache 命中率` 及运行阶段加载动画（`Spinner.tsx`）。
  - GitHub Actions 自动发包流程（[.github/workflows/publish.yml](.github/workflows/publish.yml)）：
    - 监听 `v*` tag 推送，依次执行：校验 tag 与 `package.json` 版本一致 → `pnpm install --frozen-lockfile` → `typecheck` → `build` → 通过 npm Trusted Publishing（OIDC，`id-token: write`）执行 `npm publish --provenance --access public` → `gh release create --generate-notes` 自动创建 GitHub Release。
    - `package.json` 补齐指向 `https://github.com/jkkk125/coda-cli` 的 `repository`、`homepage`、`bugs` 字段，满足 npm Provenance 仓库归属校验。

### Changed

- 命令层彻底解耦终端 I/O：
  - `src/commands/types.ts` 定义 `CommandUI` 端口（`info`/`success`/`warn`/`error`/`plain`/`prompt`/`select`/`confirm`），将 `CommandContext.rl` 替换为 `CommandContext.ui`，并扩展 `setSessionId(id, name)` 以联动状态栏刷新会话名与最近一轮 `usage`。
  - `src/commands/index.ts`、`model.ts`、`session.ts`、`compact.ts`、`context.ts`、`memory.ts` 全部移除对 `readline` 与裸 `process.stdout.write` 的直接依赖；导出 `getAllCommands()` 供输入框 `/` 自动补全复用。
- `src/main.ts` 改由 Ink `render(<App />)` 启动（启用 `alternateScreen: true`、`exitOnCtrlC: false`、`incrementalRendering: true` 与 `kittyKeyboard: { mode: 'auto' }`），通过 `waitUntilExit()` 在卸载 TUI 恢复原终端后再优雅等待后台记忆整理收尾与关闭 MCP。
- `src/tools/shell.ts` 跨平台改造（支持 Windows）：
  - Windows 下改为调用 `powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command`，并在执行前统一设置控制台与管道编码为无 BOM 的 UTF-8，避免中文输出乱码及 `.ps1` 执行策略拦截。
  - 区分平台终止超时子进程树：Windows 设 `detached: false` + `windowsHide: true`（避免弹黑框）并调用 `taskkill /pid <pid> /T /F` 递归清理；Unix 保留 `detached: true` + `process.kill(-pid, 'SIGKILL')`。
  - `resolveShellCwd()` 改用 `path.relative()` 判断相对路径越界，避免 Windows 盘符根路径（如 `C:\`）拼接 `sep` 误判。
  - 按 `process.platform` 动态生成 `run_shell` 的工具描述与示例（Windows 下明确告知模型 PowerShell 5.1 不支持 `&&`）。

### Removed

- 删除旧的线性流式打印模块 `src/render.ts`。

### 学到的 / 设计取舍

- **为什么必须先把 `CommandContext` 抽象出 `CommandUI` 端口**：Ink 的行级差分重绘依赖精确追踪自己渲染的行数，任何绕过 UI 层的裸 `process.stdout.write` 都会破坏行数计数导致重影花屏；通过 `ui.prompt`/`select`/`confirm` 返回 Promise 挂起覆层组件，既让所有命令与终端实现解耦，又保留了 `/model add` 等多步向导原本清晰的 `async/await` 线性控制流。
- **事件归约 + 轮次隔离键让核心循环零改动**：`src/loop.ts` 原本就只抛 `AgentEvent`，接入 TUI 时只需新增纯函数 `reduceAgentEvent()`，且用 `r{roundIndex}-o{output_index}` 作为 block key，避免多轮工具调用中 OpenAI Responses API 每轮重置 `output_index` 造成的状态覆盖。
- **终端输入组件必须用 ref 同步维护缓冲状态**：连续按键或高延迟链路下多个键可能在同一 tick 内到达，只读 React state 闭包会让 `Enter` 拿到上一帧的旧值；同时连续弹出同类型 `PromptOverlay` 必须配唯一 `key`（`interaction.id`）强制重新挂载，避免前一个字段的输入残留。
- **零第三方 `ink-*` 封装包与零 `tsx`/`esbuild`**：直接基于 Ink 8 内置的 `useInput`、`usePaste`（原生括号粘贴）与 `kittyKeyboard` 编写精简组件，避开社区包对 React 19 的 peer 冲突和中文宽字符/多行输入黑盒问题；开发态采用 `pnpm run build && node dist/main.js`，既避开 `esbuild` 构建脚本白名单，又保证本地开发与发包产物完全同构。
- **OIDC Trusted Publishing 优于长期 `NPM_TOKEN`**：免去在 GitHub Secrets 存储和轮换长期令牌的风险，且公开仓库天然附带供应链 Provenance 溯源验证；CI 中安装与构建用 `pnpm`，最后一步用 `npm publish`（需 npm >= 11.5.1，Node 24 自带）直接走原生 OIDC 交换最稳妥，且不在 `setup-node` 里写入 `registry-url` 占位 token 以免干扰 OIDC。
- **跨平台 shell 不能只换可执行文件名**：Windows PowerShell 还有三处隐性差异——默认 OEM 代码页乱码（需前置 UTF-8）、无 POSIX 负 PID 进程组（需 `taskkill /T /F`）以及 PowerShell 5.1 不支持 `&&`（需在工具描述里告诉模型）。

### 验证

- `pnpm run typecheck`、`pnpm run build` 与 `npm pack --dry-run` 通过（tarball 56 个文件 / 70.5 kB，含编译后的 `dist/ui/**/*.js` 与全部 Drizzle 迁移）。
- 全链路自动化脚本验证通过：多轮 `AgentEvent` 归约与错误态、`TurnView` 实时思考 vs `<Static>` 折叠、`StatusBar` token/cache 命中率与 spinner、`MultilineInput` `/` 补全与括号粘贴、`/model add` 交互表单与 API Key `*` 掩码、无参数 `/model use` 列表选择与 `Esc` 取消、模拟双轮流式工具调用问答回合、以及真实 PTY 启动 `dist/main.js` 执行 `/help` 与 `/exit`（退出码 0）。
- `grep` 确认 `src/commands/` 下无残留 `readline` 与 `process.stdout.write` 调用。
- 尚未在真实公网 API 下手工体验长对话多轮工具流式输出，以及在 Windows Terminal / PowerShell 下验证 Kitty 协议与 `Ctrl+J` 换行手感。
- macOS 实测 `dist/tools/shell.js` 正常执行、相对 `cwd` 生效、`cwd: '..'` 拦截、超时终止 4 个场景通过。
- 尚未在真实 Windows 机器上实测 PowerShell 中文输出与 `taskkill /T /F`，以及在 npmjs.com 绑定 Trusted Publisher 后推送首个 `v*` tag 验证 CI 自动发布。

## 2026-11-30

### Added

- 构建与 npm 发包机制（`@coda-ai/cli`，全局命令 `coda`）：
  - `src/main.ts` 顶部增加 `#!/usr/bin/env node`。
  - 新增 `tsconfig.build.json`（继承 `tsconfig.json`，仅编译 `src/` 到 `dist/`，开启 `rewriteRelativeImportExtensions: true` 自动将相对导入 `.ts` 改写为 `.js`）。
  - 新增跨平台构建脚本 `scripts/build.mjs`：清理旧 `dist/` → 调用本地 `tsc -p tsconfig.build.json` → 复制 `src/drizzle/migrations` 到 `dist/drizzle/migrations` → 给 `dist/main.js` 赋 `0o755` 可执行权限。
  - `package.json` 补齐 `"bin": { "coda": "./dist/main.js" }`、`"files": ["dist"]` 以及 `typecheck`、`build`、`prepublishOnly` 脚本；`.gitignore` 新增 `*.tgz`。

### Changed

- `package.json` 将 `@types/lodash-es` 从 `dependencies` 移至 `devDependencies`。
- 暂时注释 `src/main.ts` 中启动阶段内置的 `connectSharedMcp()` 连接（以空 `tools: []` 占位），避免离线或受限网络环境下阻断 CLI 冷启动。
- 更新 `README.md`（面向 npm 首页补充 `@coda-ai/cli` 安装、`coda` 启动、斜杠命令、`~/.coda/` 与 `CODA_HOME`、本地开发与构建说明）和 `AGENTS.md`（同步最新模块结构、构建发包命令及 SQLite / `~/.coda/` 安全配置说明）。

### Removed

- 删除历史 `docs/` 目录（`docs/learning-log.md`）。

### 学到的 / 设计取舍

- **本地 `node src/main.ts` 能跑不代表能直接把 `.ts` 发到 npm**：Node.js 禁止在 `node_modules` 内执行原生 TS 类型擦除（`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`），发包产物必须编译为标准 `.js`；编译后运行时也不再依赖原生 TS，与 `engines.node >= 22.5.0` 对齐。
- **纯 `tsc` 编译优于过早引入 bundler**：零新增构建依赖，利用 TS `rewriteRelativeImportExtensions` 保留源码 `.ts` 后缀；`dist/` 与 `src/` 同构，天然兼容 `src/paths.ts` 基于 `import.meta.dirname` 的迁移目录寻址，报错堆栈透明易读。
- **非代码资产需显式拷贝并用 tarball 验证**：`tsc` 不会拷贝 Drizzle 的 `.sql` / `snapshot.json`，必须由构建脚本复制，并在无关工作目录解包 `.tgz` 模拟全局命令启动，才能真正验证 `bin` 权限、导入改写和自动迁移路径。

### 验证

- `./node_modules/.bin/tsc --noEmit` 与 `node scripts/build.mjs` 通过；检查 `dist/main.js` 权限为 `-rwxr-xr-x`，保留 shebang 且相对导入均改写为 `.js`。
- `npm pack --dry-run` 确认 tarball 共 49 个文件（58.3 kB），仅含 `README.md`、`package.json` 与 `dist/`（含全部 5 份 Drizzle 迁移）。
- 在 `/tmp` 解包 `.tgz` 模拟 `node_modules/@coda-ai/cli` 与 `bin/coda` 软链，在空目录配合 `CODA_HOME` 冷启动，确认自动建库并应用 5 条迁移、正常进入 REPL 并执行 `/help`、`/exit`。
- 尚未执行正式公网 `pnpm publish` 及线上 `pnpm add -g @coda-ai/cli` 实测（待手动发布时验证）。

## 2026-11-27

### Changed

- 联网工具选择：`buildToolRegistry` 默认给所有模型挂 hosted `{ type: 'web_search' }`；仅 `deepseek-flash*` 改为客户端 `deepseek_web_search` / `deepseek_read_url`，二者互斥。不再用 `*-pro` 后缀判断。

### Added

- 用户目录底座与启动自动迁移：
  - 新增 `src/paths.ts`：统一提供 `getCodaHome()`（`~/.coda`）、`getDbPath()`（`~/.coda/coda.db`）和 `getMigrationsDir()`（基于 `import.meta.dirname` 寻址，确保发包后在任意工作目录运行都能找到 SQL 迁移）。
  - `src/drizzle/index.ts` 创建目录时收紧权限为 `0o700`，并在初始化 `db` 后同步调用 `migrate(db, { migrationsFolder })` 自动建表与升级；`drizzle.config.ts` 复用 `getDbPath()` 消除路径双份硬编码。
- SQLite 模型配置双表与配置服务：
  - `src/drizzle/schema.ts` 新增 `providers`（`name`、`base_url`、`api_key`）与 `models`（`provider_id` 外键 `ON DELETE CASCADE`、`name` 别名、`model_id`、`is_active`），并为 `models.is_active` 建立部分唯一索引 `idx_models_single_active (WHERE is_active = 1)`；`agent_usage` 新增可空列 `model`。
  - 生成迁移 `src/drizzle/migrations/20261127101807_add_providers_and_models/migration.sql`。
  - 新增 `src/config.ts`：封装 Provider/Model CRUD、`maskApiKey()` 脱敏展示及 `setActiveModel()` 原子切换。
- `/model` 与 `src/commands/` 斜杠命令架构：
  - 新增 `src/commands/`（镜像 `src/tools/` 的模式）：包含 `types.ts`（`SlashCommand` / `CommandContext`）、`index.ts`（统一分发 `dispatchCommand()`，内置 `/help` 与 `/exit`，并拦截未知 `/xxx` 命令避免误发模型）、`model.ts`（`/model` 完整子命令族）、`context.ts`（`/context`）、`compact.ts`（`/compact`）、`session.ts`（`/session`）。
  - 砍掉 `src/main.ts` 中的内存 `history` 副本，改由各命令和主循环直接调用 `loadHistory(sessionId)` 以 SQLite 为唯一事实来源；`CommandContext` 收敛为最小进程私有态（`rl`、`sessionId`、`runtime` / `reloadRuntime`）。

### Changed

- 彻底摆脱 `.env` 与 `dotenv`：
  - `src/main.ts` 移除 `import 'dotenv/config'` 及顶层硬编码的 `OpenAI` 实例与 `model`，改为 `AgentRuntime` 动态构建；支持无配置冷启动引导；`/context` 同步展示当前生效模型。
  - `src/tools/deepseek.ts` 改为工厂函数 `createDeepseekWebSearchTool(getApiKey)` / `createDeepseekReadUrlTool(getApiKey)`，消除对 `process.env.API_KEY` 的直接读取。
  - `src/tools/registry.ts` 将进程级 MCP 连接（`connectSharedMcp()`）与按模型组装工具表（`buildToolRegistry()`）解耦，切模型时不重连、不泄漏 MCP 连接。
  - `src/types.ts`、`src/loop.ts`、`src/compact.ts`、`src/session.ts` 透传模型名并写入 `agent_usage.model`（覆盖 `agent_round`、`session_title`、`summary`）。
  - `package.json` 预置发布元信息（`name: "@coda-ai/cli"`、`version: "0.1.0"`、`engines`、`publishConfig`），并移除 `dotenv`、`tsx` 依赖（含同步更新 `pnpm-lock.yaml`，一并移除仅由 `tsx` 引入的 `esbuild` 及其构建白名单 `pnpm-workspace.yaml`）；`README.md` 与 `AGENTS.md` 中的启动命令改为直接使用 `node src/main.ts` / `node src/index.ts`；本地 `.env` 已导入 `~/.coda/coda.db` 后与 `./data/` 一并删除。

### 学到的 / 设计取舍

- **2 张表 + 部分唯一索引优于第 3 张 `app_settings` 表（YAGNI）**：仅为了记录当前激活模型多建一张 KV 表偏重；在 `models.is_active` 上建 SQLite Partial Unique Index（`WHERE is_active = 1`），配合同步事务“先校验目标存在 → 清旧 → 置新”，由数据库引擎层保证全局最多只有一个激活模型，且未来加 `coda-desktop` 图形配置页时两表层级（Provider → Models）天然贴合。
- **切模型热更新必须拆开 MCP 连接生命周期**：MCP 连接属于进程级外部会话，而工具列表随模型变化（如 `-flash` 挂本地联网工具、`-pro` 挂服务端 `web_search`），拆开后切换模型毫秒级生效且不会泄漏连接。
- **迁移目录锚定 `import.meta.dirname`**：为后续发到 npm（`@coda-ai/cli`，命令 `coda`）铺路，用户从任意目录启动都不会因为 `process.cwd()` 变化找不到 migrations。

### 已知局限 / 待办

- 尚未配置打包构建脚本（如把 TS 编译到 `dist/`、复制 `migrations/`、加 `#!/usr/bin/env node` 与 `package.json` 的 `bin` / `files` 字段），真正执行 `pnpm publish` 前需补齐。
- `package.json` 的 `engines.node` 目前为 `>=22.5.0`（对应 `node:sqlite`），若要保证无需 flag 直接用 `node` 运行 `.ts`，需 `>=22.18.0` / `>=23.6.0`（当前开发环境为 Node 24）。

### 验证

- `./node_modules/.bin/tsc --noEmit` 通过。
- 在非项目目录 `/tmp` 下以 `CODA_HOME=/tmp/coda-step1` 连续启动两次，验证 `0o700` 权限、自动迁移幂等性及 `drizzle-kit check`。
- 用临时 `CODA_HOME` 端到端断言验证 `src/config.ts`、`buildToolRegistry()` 热切换以及 `src/model-command.ts` 全部交互分支（新增、复用供应商、切换、改 Key 热刷新、删模型、级联删供应商、部分唯一索引拦截）。
- 已将原 `.env` 配置导入 `~/.coda/coda.db` 并脱敏读回确认。
- 尚未用真实网络运行完整 REPL 验证联网调用模型、会话中 `/model use` 切换模型后 `agent_usage.model` 的实测写入。

## 2026-11-26

### Added

- `/context`：打印当前会话内存 `history` 的消息条数、按 `item.type` 分组的 JSON 字符数及占比，并查询该会话最近一条 `agent_usage`（`source = 'agent_round'`）展示实测 `input_tokens`、`cached_tokens` 命中率、`output_tokens` 与 `input_item_count`。
- 手动全量压缩 `/compact [额外关注点]`：
  - 新增 `src/compact.ts`：`generateCompactSummary()` 采用 **A1 策略**（原样复用 `instructions`、`tools` 与当前 `history`，只在末尾追加结构化总结指令的 `user` 消息）；`toCompactionSummaryItem()` 把摘要包成 `role: 'developer'` 的 `ResponseInputItem`。
  - `session.ts` 新增 `saveCompactionSummary()`：无需改动表结构，在同步事务内往 `agent_messages` 追加一条 `type = 'compaction_summary'`、`role = 'developer'` 的记录，并把摘要请求写入 `agent_usage`（`source = 'summary'`）；落库后内存 `history` 重置为 `[summaryItem]`。

### Changed

- `saveTurn()` 去掉 `startPosition` 参数，改为在 SQLite 同步事务内通过 `MAX(position) + 1`（抽为 `getNextPosition()`，与 `saveCompactionSummary()` 共用）顺延序号，不再依赖调用方内存里的 `history.length`。
- `loadHistory()` 改为先查该会话最新一条 `type = 'compaction_summary'` 的 `position`（无则为 `0`），只加载 `position >= startPosition` 的消息，避免 `/session` 切换时把已压缩的旧历史重新加载回来。
- 更新 `schema.ts` 和 `types.ts` 中 `input_item_count` 的注释，明确其语义为“本轮实际发送的 input item 条数”。

### 学到的 / 实测发现

- **`tool_choice: 'none'` 会破坏 Prompt Cache 前缀**：实测对比发现，摘要请求传 `tool_choice: 'none'` 时，服务端会把约 3000 token 的 `tools` 定义从模型输入中剥离，`input_tokens` 从 3720 骤降到 791，但前缀在第 128 token 处即分叉，`cached_tokens` 掉到 128（16.2%）。去掉 `tool_choice: 'none'`、改由提示词约束不调用工具后，同场景下 `cached_tokens` 回到 3712 / 3952（93.9%），按 64-token 缓存块几乎 100% 命中可缓存前缀。
- **携带工具调用与 `reasoning` 的摘要请求兼容性**：在含大量 `function_call` / `function_call_output` / `reasoning` 的真实会话（`99ef1c48-f90a-4300-9d3b-d00b17f9e547`，35 条消息）中，A1 摘要请求一次通过且 `cached_tokens = 6912 / 7284`（94.9%）；`role: 'developer'` 作为压缩后 `input[0]` 也被接口正常接受。
- **压缩后的缓存重建与成本曲线**（同一会话 `agent_usage` 实测）：
  - 压缩前最后一轮：`input_item_count=34`，`input_tokens=6804`，`cached_tokens=6656`（97.8%）；
  - 压缩后第 1 轮：`input_item_count=2`，`input_tokens=4653`，`cached_tokens=3328`（71.5%）——`instructions + tools` 固定前缀缓存并未失效，仅新摘要部分未命中；
  - 压缩后第 2~5 轮：命中率迅速从 91.1% 回到 97.1%。
  - 摘要输出本身消耗了 `output_tokens=1605`（含思考 token），短会话过早 `/compact` 不一定划算，高收益出现在读入大量大文件工具输出的长会话中。
- **Event Log 边界标记的取舍**：全量压 + `compaction_summary` 行追加到 `agent_messages` 实现了零迁移、二次 `/compact` 自动基于“上次摘要 + 新消息”滚动压缩；代价是若未来改成“保留最近 N 轮原始消息”，不能再简单按 `position >= latestSummaryPos` 查询。

### 已知局限 / 待办

- 当上下文已经逼近模型窗口上限时，A1 原样发送整段 `history` 仍可能超窗，后续需要按需叠加前置瘦身（先替换旧的长工具输出再摘要）作为兜底。
- 尚未处理 `response.incomplete` 中断导致 `history` 末尾残留悬空 `function_call` 的脏历史。
- 后续统计会话原始消息数时需过滤 `type != 'compaction_summary'`。

### 验证

- `pnpm exec tsc --noEmit` 通过。
- 真实模型验证（`deepseek-flash`）：
  - 对照验证去掉 `tool_choice: 'none'` 前后的 `cached_tokens` 命中率（16.2% → 93.9%）。
  - 在包含 `my-commit` 多轮工具调用的会话 `99ef1c48-f90a-4300-9d3b-d00b17f9e547` 执行 `/compact` 并继续追问多轮，核对 `agent_messages`（`position 0..34` 保留、`35` 为 `compaction_summary`、`36..52` 连续递增）与 `agent_usage`（`source = 'summary'` 及随后 `agent_round` 的 `input_tokens` / `cached_tokens` 变化）。
  - 实测 `loadHistory()`：已压缩会话只从最新 `compaction_summary` 加载（首条为 `role: 'developer'`），未压缩会话仍从 `position = 0` 全量加载。
- 尚未用真实模型验证：同一会话连续执行两次 `/compact` 后的滚动摘要质量与 `/session` 恢复。

## 2026-11-23

### Removed

- 去掉自动压缩：删除 `estimateContextTokens`、`advanceBoundary`，以及只给它们用的 `COMPACT_HIGH_TOKENS`、`KEEP_RECENT_OUTPUTS`、`CHARS_PER_TOKEN`；`loop.ts` 的 `ask()` 不再在每轮请求前估算和推进边界；`context_compacted` 事件连同 `render.ts` 里的展示一起删除。
- 清理上下文状态：`ContextState`（`boundary`、`lastInputTokens`）整体删除。`boundary` 没有代码推进、恒为 0；`lastInputTokens` 只写不读。随之删除 `ask()` 的 `state` 参数和返回值、`main.ts` 里的 `contextState` 变量，以及整个 `src/context.ts`（`buildInput`、`isToolOutput`、`MIN_COMPACT_CHARS`）。`ask()` 里 `input` 直接用 `[...history, ...items]`。
- 去掉 `--session` 启动参数，同时删除 `.vscode/launch.json` 里传这个参数的“加载历史记录”配置；`README.md`、`AGENTS.md` 的用法说明同步改成运行中的 `/session`。

### Added

- `/session <id>`：在运行中切换会话。先 `getSessionInfo` + `loadHistory` 加载，成功后才替换 `sessionId` 和 `history`；失败（如会话不存在）只打印错误，当前会话原样保留。只输入 `/session` 会显示当前会话 id 和用法。命令按空白拆成“命令 + 参数”再比较。

### Why

- 单阈值触发会抖动：压到阈值附近后，几乎每次提问都又超阈值。而且只要还有旧输出可压，“保留最近 8 个”的窗口每回合都会往后滑一格，边界跟着前进，从被替换的那个位置往后的前缀全变，缓存命中率会变差。要缓解得做高低水位（压到明显低于阈值才停），动作也要从“按个数”改成“按目标 token”。
- 自动压缩在用户不知道的时候改变发给模型的内容，不好观察和对比。改成用户主动 `/compact`，时机由人决定，没有抖动。
- 方向调整：`/compact` 计划做成“让模型总结旧上下文”，而不是只替换工具输出。替换工具输出只作为摘要前的前置步骤（先把旧的长工具输出换成占位符，再交给摘要模型，让摘要请求更小）。

### 现状与取舍

- 现在没有任何上下文压缩，上下文会一路增长，直到 `/compact` 做出来。
- 不为将来保留死代码：`buildInput`、`boundary` 都删了，做摘要时按当时的需要重写（占位符替换只是摘要前的前置步骤，切点会是一次性参数，不是跨提问的状态）。
- 之后要显示上下文大小，不需要内存状态：提问结束的提示可以用 `round_commit` 事件里的 `round.usage.input_tokens`；`/context` 按需查该会话最近一条 `agent_usage`（`source = 'agent_round'`）的 `input_tokens`。没有压缩时，它就是当前上下文的实际大小。

### 已知局限 / 待办

- `main.ts` 里的 `/compact` 目前只是占位：只打印 `compact` 后 `continue`，不做任何事。
- 切换会话时没有处理“上一轮因 `response.incomplete` 等原因中断、`history` 末尾可能是没有输出的 `function_call`”这种脏历史。
- 摘要要持久化：摘要文本由模型生成，不能由切点重新算出来，切换会话（`/session`）时需要一个存放位置（`agent_sessions` 加列或新表），且不应写进 `agent_messages`，那里存的是原始记录。
- 摘要的切点不能把 `function_call` 与其输出、`reasoning` 与其后续 item 切开；建议只落在某条用户消息之前。
- 摘要请求带着 `function_call` 条目，是否要同时传 `tools`、`reasoning` item 是否要剔除，取决于所用接口，需要实测。

### 验证

- `pnpm exec tsc --noEmit` 通过；`src` 里搜不到 `advanceBoundary`、`estimateContextTokens`、`ContextState`、`lastInputTokens`、`boundary`、`buildInput`、`context_compacted` 的残留。
- 尚未用真实模型验证。建议：
  - 跑一个会读大文件的会话，确认不再出现“上下文压缩”那行，并查 `agent_usage`，同一会话的 `input_tokens` 应该只涨不落。
  - `/session <另一个会话 id>` 后追问只有那个会话才知道的内容，模型应答得出来；查 `agent_messages`，新消息写进目标会话、`position` 连续，原会话不增行。
  - `/session 乱写的id` 应报错且程序不退出，之后提问仍写进切换前的会话。

## 2026-11-20

> 2026-11-23 起自动压缩已整体移除，下面的 `estimateContextTokens`、`advanceBoundary` 和 `lastInputItemCount` 都不再存在，保留这段是作为设计过程的记录。

### Fixed

- 上下文压缩的触发判断滞后一轮：`advanceBoundary` 只看上一轮请求的 `input_tokens`，不包含上一轮之后新增的模型输出和工具输出（例如刚读了一个大文件），要等再发一次请求才会被感知。
  - 现在用 `estimateContextTokens` 判断：上一轮实测值 + 上一轮请求之后新增 item 的字符数估算（约 3 字符 1 token）。
  - 恢复会话（`--session`）时没有实测值，整段历史按估算算，第一次请求前就能触发压缩，不用先发一次请求。

### Changed

- `ContextState` 增加 `lastInputItemCount`：上一轮请求发出时 `history + items` 的 item 总数，下标不小于它的 item 就是“还没被实测覆盖”的部分。它和 `lastInputTokens` 在 `loop.ts` 的 `recordResponse` 里成对更新，且只在 `res.usage` 存在时更新，避免新 token 数配旧 item 数。
- `advanceBoundary` 的第三个参数从 `lastInputTokens` 改为估算后的 token 数。
- `context_compacted` 事件增加 `estimated_tokens`，终端会同时显示上一轮实测值和当前估算值，便于对照。

### 设计说明

- 实测值衡量的是压缩后实际发出去的内容，原始列表（`[...history, ...items]`）比它大是预期的，不需要对齐，也不应该拿原始列表去替代实测值。只有“滞后”需要补。
- 没有做“按历史会话统计平均 token/字符比”的校准：估算只覆盖实测值之后的一小段，`/3` 的误差相对 100k 阈值可以忽略；真要校准，用最近一次请求的比例比跨会话平均更贴近当前内容。

### 已知局限

- 压缩仍然是“触发看 token、动作按个数（保留最近 8 个工具输出）”，两者脱钩。最近 8 个输出本身很大时，压缩后仍可能超阈值。
- `ContextState` 只在内存里，`--session` 恢复时整体归零（包括 `boundary`）。库里存的是完整原始记录，压缩只是发送时的视图，所以 `boundary=0` 时发出去的就是原始历史，按原始大小估算方向是对的。但这时整段历史都靠字符数估算，没有“误差只占一小段”的缓冲：
  - 中文占比高的内容（约 1~1.5 字符/token）会被 `/3` 低估；
  - instructions 和工具定义的固定开销不在历史里，也没算进去；
  - 结果是首轮可能晚一轮才触发压缩，首次响应的 `input_tokens` 回来后自行纠正。
- 不能直接从 `agent_usage` 最后一行恢复 `lastInputTokens` / `lastInputItemCount`：那个 `input_tokens` 是旧进程压缩后的大小，而重启后 `boundary` 是 0，两者对不上。要恢复，必须把 `boundary` 一起持久化。

### 验证

- `pnpm exec tsc --noEmit` 通过。
- 尚未用真实模型验证。建议：把 `COMPACT_HIGH_TOKENS` 临时改成 8000，读一个大文件后看 `context_compacted` 是否比修复前早一轮出现，并把“当前估算”和下一轮 `agent_usage.input_tokens` 对比；再用 `--session` 恢复一个长会话，看第一次请求前是否已经压缩。

## 2026-11-18

### Changed

- 按职责拆分模块：`main.ts`（入口）、`loop.ts`（`ask()` 循环）、`context.ts`（`buildInput()`）、`prompt.ts`、`render.ts`、`session.ts`、`tools/`（每个工具一个文件，`registry.ts` 汇总）。详细背景见 `docs/learning-log.md`。
- 行为变化：工具按模型输出顺序执行；未知工具名直接报错而不是转发给 MCP；工具重名时启动报错。
