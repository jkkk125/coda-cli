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
}

export type PromptOptions = {
  label: string
  defaultValue?: string
  placeholder?: string
  /** 敏感信息（如 API Key）输入时以掩码显示 */
  mask?: boolean
  /** 必填项：留空回车视同取消并返回 null */
  required?: boolean
}

export type SelectOptions<T extends string = string> = {
  label: string
  options: SelectOption<T>[]
}

export type ConfirmOptions = {
  label: string
  defaultValue?: boolean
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
  /** 文本输入；用户按 Esc（或 required 为 true 且留空回车）时返回 null */
  prompt: (options: PromptOptions) => Promise<string | null>
  /** 上下键列表选择；用户按 Esc 取消时返回 null */
  select: <T extends string = string>(options: SelectOptions<T>) => Promise<T | null>
  /** Y/n 确认；用户按 Esc 取消时返回 null */
  confirm: (options: ConfirmOptions) => Promise<boolean | null>
}

/**
 * 斜杠命令共享的最小进程态上下文。
 * 持久化数据（历史消息、模型配置、usage）由各命令按需直接查 SQLite，不在这里维护副本。
 */
export type CommandContext = {
  ui: CommandUI
  getSessionId: () => string | undefined
  setSessionId: (sessionId: string | undefined, sessionName?: string) => void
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
