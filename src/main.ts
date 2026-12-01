#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { styleText } from 'node:util'
import { createElement } from 'react'
import { render } from 'ink'
import { OpenAI } from 'openai'
import { buildToolRegistry } from './tools/registry.ts'
// import { connectSharedMcp } from './tools/registry.ts'
import type { AgentTool } from './tools/types.ts'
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
  // 暂时注释掉内置 MCP 连接，避免启动强依赖外网（后续改为用户可配置）
  // const mcp = await connectSharedMcp()
  const mcp: { tools: AgentTool[]; close: () => Promise<void> } = {
    tools: [],
    close: async () => {},
  }

  const loadRuntime = async (): Promise<AgentRuntime | null> => {
    const active = getActiveModelConfig()
    return active ? createRuntime(active, mcp.tools) : null
  }

  const initialRuntime = await loadRuntime()
  const initialNotices: InitialNotice[] = []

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
      version: readCliVersion(),
      cwd: process.cwd(),
      initialRuntime,
      initialNotices,
      loadRuntime,
    }),
    {
      // 进入终端备用全屏画布（退出后自动恢复原终端）；非交互/管道模式下 Ink 会自动回退
      alternateScreen: true,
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
    await mcp.close()
  }
}

main().catch((e) => {
  console.error(e)
  process.stdout.write(styleText('redBright', `异常退出程序: ${(e as Error).message}\n`))
  process.exitCode = 1
})
