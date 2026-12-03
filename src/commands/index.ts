import { compactCommand } from './compact.ts'
import { contextCommand } from './context.ts'
import { mcpCommand } from './mcp.ts'
import { memoryCommand } from './memory.ts'
import { modelCommand } from './model.ts'
import { sessionCommand } from './session.ts'
import type { CommandContext, CommandResult, SlashCommand } from './types.ts'

const exitCommand: SlashCommand = {
  name: '/exit',
  description: '退出程序',
  execute: (_input, ctx) => {
    ctx.ui.info('正在退出程序...')
    return 'exit'
  },
}

const commands: SlashCommand[] = [
  modelCommand,
  mcpCommand,
  sessionCommand,
  contextCommand,
  compactCommand,
  memoryCommand,
  exitCommand,
]

const helpCommand: SlashCommand = {
  name: '/help',
  description: '查看所有可用斜杠命令',
  execute: (_input, ctx) => {
    const lines = [
      '可用命令：',
      ...allCommands.map((cmd) => `  ${cmd.name.padEnd(10)} ${cmd.description}`),
    ]
    ctx.ui.info(lines.join('\n'))
  },
}

const allCommands: SlashCommand[] = [...commands, helpCommand]
const byName = new Map<string, SlashCommand>(allCommands.map((cmd) => [cmd.name, cmd]))

/** 暴露全部斜杠命令元信息，供 TUI 输入框的 `/` 自动补全列表使用 */
export function getAllCommands(): readonly SlashCommand[] {
  return allCommands
}

/**
 * 尝试把用户输入作为斜杠命令分发。
 * - 不以 `/` 开头返回 `'not_command'`，交由主循环按普通提问处理；
 * - 未知的 `/` 命令直接提示并返回 `'continue'`，避免误发给模型浪费 token。
 */
export async function dispatchCommand(
  rawInput: string,
  ctx: CommandContext,
): Promise<CommandResult | 'not_command'> {
  if (!rawInput.startsWith('/')) {
    return 'not_command'
  }

  const [name, ...args] = rawInput.split(/\s+/)
  const command = byName.get(name)
  if (!command) {
    ctx.ui.warn(`未知命令：${name}，输入 /help 查看可用命令`)
    return 'continue'
  }

  const result = await command.execute({ raw: rawInput, args }, ctx)
  return result ?? 'continue'
}
