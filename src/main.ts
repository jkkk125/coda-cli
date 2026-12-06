#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { styleText } from 'node:util'
import { createElement } from 'react'
import { render } from 'ink'
import { OpenAI } from 'openai'
import { buildToolRegistry } from './tools/registry.ts'
import type { AgentTool } from './tools/types.ts'
import { buildMcpAgentTools } from './mcp/bridge.ts'
import { McpManager } from './mcp/manager.ts'
import { buildInstructions } from './prompt.ts'
import { getActiveModelConfig, type ActiveModelConfig } from './config.ts'
import {
  hasRunningBackgroundConsolidation,
  maybeScheduleBackgroundConsolidation,
  waitForBackgroundConsolidation,
} from './memory/scheduler.ts'
import type { AgentRuntime } from './commands/types.ts'
import { App, type InitialNotice } from './ui/App.tsx'

function readCliVersion(): string {
  try {
    const pkgPath = resolve(import.meta.dirname, '..', 'package.json')
    const raw = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string }
    return raw.version ?? '0.0.0'
  } catch {
    return '0.0.0'
  }
}

async function createRuntime(
  config: ActiveModelConfig,
  mcpTools: AgentTool[],
): Promise<AgentRuntime> {
  const client = new OpenAI({
    apiKey: config.apiKey,
    baseURL: config.baseUrl,
  })
  const registry = buildToolRegistry({
    client,
    modelName: config.modelId,
    providerName: config.providerName,
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    mcpTools,
  })
  const instructions = await buildInstructions(config.modelId)
  return { config, client, registry, instructions }
}

async function main() {
  const version = readCliVersion()
  const mcpManager = new McpManager({
    clientInfo: { name: 'coda', version },
  })

  const loadRuntime = async (): Promise<AgentRuntime | null> => {
    const active = getActiveModelConfig()
    return active ? createRuntime(active, buildMcpAgentTools(mcpManager)) : null
  }

  const initialRuntime = await loadRuntime()
  const initialNotices: InitialNotice[] = []

  const mcpIssues = mcpManager.getConfigIssues()
  if (mcpIssues.length > 0) {
    const summary = mcpIssues
      .slice(0, 3)
      .map((issue) => `${issue.serverName ? `[${issue.serverName}] ` : ''}${issue.message}`)
      .join('；')
    initialNotices.push({
      level: 'warn',
      text: `检测到 ${mcpIssues.length} 条 MCP 配置问题：${summary}（输入 /mcp 查看详情）`,
    })
  }

  if (initialRuntime) {
    // 启动兜底：同进程异步顺手整理上次残留的 inbox 碎片，不阻塞启动，也不改动当前已冻结的 instructions
    const startupBg = await maybeScheduleBackgroundConsolidation({
      trigger: 'startup',
      client: initialRuntime.client,
      model: initialRuntime.config.modelId,
    }).catch(() => null)
    if (startupBg?.started) {
      initialNotices.push({
        level: 'info',
        text: `已在后台异步整理上次残留记忆（${startupBg.scopes.join('、')}），稍后可用 /memory log 查看结果。`,
      })
    }
  } else {
    initialNotices.push({
      level: 'warn',
      text: '尚未配置默认模型。输入 /model 即可从内置大厂快速接入，或输入 /help 查看全部命令。',
    })
  }

  const instance = render(
    createElement(App, {
      version,
      cwd: process.cwd(),
      initialRuntime,
      initialNotices,
      loadRuntime,
      mcpManager,
    }),
    {
      // 使用主屏幕（Primary Screen）+ <Static>：保留终端原生丝滑滚动、鼠标左键拖选复制与原生搜索
      alternateScreen: false,
      // 交由输入框与弹窗自行接管 Ctrl+C（清空输入 / 取消弹窗 / 优雅退出）
      exitOnCtrlC: false,
      // Ink 8 增量行级重绘：流式输出时仅更新变化行，减少终端闪烁
      incrementalRendering: true,
      // 自动协商 Kitty 键盘协议，在支持的终端中直接识别 Shift+Enter 换行
      kittyKeyboard: { mode: 'auto' },
    },
  )

  try {
    await instance.waitUntilExit()
  } finally {
    // Ink 卸载后终端已恢复常规模式，可安全输出收尾提示
    // 平时退出不新发整理任务（留到下次启动顺手补理）；仅当盘中触发的异步整理恰好在半路时优雅等它收尾
    if (hasRunningBackgroundConsolidation()) {
      process.stdout.write(styleText('blueBright', '正在等待进行中的后台记忆整理完成...\n'))
      await waitForBackgroundConsolidation()
    }
    await mcpManager.closeAll()
  }
}

main().catch((e) => {
  console.error(e)
  process.stdout.write(styleText('redBright', `异常退出程序: ${(e as Error).message}\n`))
  process.exitCode = 1
})
