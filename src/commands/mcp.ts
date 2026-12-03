import type { SlashCommand } from './types.ts'

export const mcpCommand: SlashCommand = {
  name: '/mcp',
  description: '打开 MCP 交互管理面板（状态查看、启停、重连、工具/日志与增删）',
  execute: async (_input, ctx) => {
    if (!ctx.ui.openMcpPanel) {
      ctx.ui.warn('当前运行环境不支持交互式 MCP 管理面板。')
      return
    }
    await ctx.ui.openMcpPanel()
  },
}
