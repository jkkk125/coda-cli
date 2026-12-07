import type { OpenAI } from 'openai'
import type { ActiveModelConfig } from '../config.ts'
import type { ToolRegistry } from '../tools/registry.ts'

/** 当前生效的模型运行时：切模型时整体替换，避免 client / registry / instructions 不一致 */
export type AgentRuntime = {
  config: ActiveModelConfig
  client: OpenAI
  registry: ToolRegistry
  instructions: string
}

export type CommandResult = 'continue' | 'exit'

export type SelectOption<T extends string = string> = {
  label: string
  value: T
  hint?: string
  /** 醒目状态徽章，如 "当前" / "已配置" / "推荐" / "在线" */
  badge?: string
  /** 分组标题（连续相同 group 会在组首展示分隔标题） */
  group?: string
  /** 供关键字过滤匹配的额外搜索词（如中文别名、拼音简称） */
  keywords?: string
}

export type PromptOptions = {
  label: string
  /** 顶部副标题或步骤进度，如 "步骤 2/3 · DeepSeek" */
  subtitle?: string
  defaultValue?: string
  placeholder?: string
  /** 敏感信息（如 API Key）输入时以掩码显示 */
  mask?: boolean
  /** 必填项：留空回车时停留在表单内并给出错误提示（按 Esc 取消） */
  required?: boolean
  /** 提交前内联校验；返回错误字符串时保留输入并就地提示 */
  validate?: (value: string) => string | null
}

export type SelectOptions<T extends string = string> = {
  label: string
  /** 顶部副标题或步骤进度 */
  subtitle?: string
  options: SelectOption<T>[]
  /** 初始默认高亮项的 value */
  initialValue?: T
  /** 是否开启键入关键字过滤；不传时在选项数 > 7 时自动开启 */
  searchable?: boolean
  /** 搜索框占位提示 */
  searchPlaceholder?: string
  /** 单屏最多展示的选项数，超出后随光标自动滚动（默认 10） */
  maxVisible?: number
  /** 搜索无结果时的提示 */
  emptyText?: string
}

export type ConfirmOptions = {
  label: string
  subtitle?: string
  defaultValue?: boolean
}

/** 全局详情覆层（Ctrl+O）中可展开查看的条目分类 */
export type DetailItemKind = 'memory' | 'tool' | 'reasoning'

/** 命令层或运行时注册进全局详情视图（Ctrl+O）的原始条目 */
export type DetailItemInput = {
  kind: DetailItemKind
  title: string
  /** 列表行右侧展示的简短定位信息（如文件路径、工具参数摘要） */
  subtitle?: string
  /** 详情顶部或列表底栏展示的补充元信息（如检索得分、字符数） */
  meta?: string
  /** 已在内存中的完整正文（如工具完整输出、思考过程） */
  content?: string
  /** 惰性加载完整正文（如磁盘上的长期记忆 Markdown 文件） */
  loadContent?: () => Promise<string>
}

/**
 * 命令层与终端 UI 之间的抽象端口。
 * 在 TUI 模式下，所有输出和交互都必须经由该端口路由，禁止命令直接写 process.stdout 或读取 readline。
 */
export type CommandUI = {
  info: (text: string) => void
  success: (text: string) => void
  warn: (text: string) => void
  error: (text: string) => void
  /** 原样展示多行文本（如记忆原文、日志行），不强行套提示色调 */
  plain: (text: string) => void
  /** 动态更新底部状态栏的加载文案（用于拉取远端模型等异步耗时步骤） */
  setStatus?: (label: string | null) => void
  /** 注册可按 Ctrl+O 展开查看全文的详情条目（新批次置顶，批内保持原有顺序） */
  registerDetails?: (items: DetailItemInput[]) => void
  /** 文本输入；用户按 Esc / Ctrl+C 取消时返回 null */
  prompt: (options: PromptOptions) => Promise<string | null>
  /** 上下键列表选择（支持分组、滚动与关键字搜索）；用户按 Esc 取消时返回 null */
  select: <T extends string = string>(options: SelectOptions<T>) => Promise<T | null>
  /** Y/n 确认；用户按 Esc 取消时返回 null */
  confirm: (options: ConfirmOptions) => Promise<boolean | null>
  /** 打开交互式 MCP 管理面板，用户关闭面板后 resolve */
  openMcpPanel?: () => Promise<void>
}

/**
 * 斜杠命令共享的最小进程态上下文。
 * 持久化数据（历史消息、模型配置、usage）由各命令按需直接查 SQLite，不在这里维护副本。
 */
export type CommandContext = {
  ui: CommandUI
  getSessionId: () => string | undefined
  setSessionId: (sessionId: string | undefined, sessionName?: string) => void
  /**
   * 用目标会话的持久化历史重建对话区（清屏重绘），供 /session 切换后回放。
   * 由 TUI 实现；非 TUI 环境省略时，命令只提示切换成功。
   */
  replaySessionHistory?: (
    sessionId: string,
    sessionName: string | null,
    items: OpenAI.Responses.ResponseInputItem[],
  ) => void
  getRuntime: () => AgentRuntime | null
  reloadRuntime: () => Promise<void>
}

export type CommandInput = {
  /** 用户输入的原始整行文本（已 trim） */
  raw: string
  /** 命令名之后按空白拆分的参数列表 */
  args: string[]
}

export type SlashCommand = {
  name: string
  description: string
  execute: (input: CommandInput, ctx: CommandContext) => Promise<CommandResult | void> | CommandResult | void
}
