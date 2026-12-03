import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Box,
  Text,
  useApp,
  useBoxMetrics,
  useInput,
  useWindowSize,
  type DOMElement,
  type TextProps,
} from 'ink'
import { dispatchCommand, getAllCommands } from '../commands/index.ts'
import type {
  AgentRuntime,
  CommandContext,
  CommandUI,
  ConfirmOptions,
  PromptOptions,
  SelectOptions,
} from '../commands/types.ts'
import { ask } from '../loop.ts'
import type { McpManager, McpManagerSummary } from '../mcp/manager.ts'
import {
  createSession,
  generateSessionNameByQuestion,
  getLatestRoundUsage,
  loadHistory,
  saveTurn,
} from '../session.ts'
import { createActiveTurn, reduceAgentEvent } from './reducer.ts'
import { appendInputHistory, loadInputHistory } from './inputHistory.ts'
import type {
  ActiveTurn,
  HistoryEntry,
  NoticeLevel,
  PendingInteraction,
  UsageSnapshot,
} from './types.ts'
import { McpPanel } from './components/McpPanel.tsx'
import { MultilineInput } from './components/MultilineInput.tsx'
import { PromptOverlay } from './components/PromptOverlay.tsx'
import { StatusBar } from './components/StatusBar.tsx'
import { TurnView } from './components/TurnView.tsx'
import { WelcomeCard } from './components/WelcomeCard.tsx'

export type InitialNotice = {
  level: NoticeLevel
  text: string
}

export type AppProps = {
  version: string
  cwd: string
  initialRuntime: AgentRuntime | null
  initialNotices: InitialNotice[]
  loadRuntime: () => Promise<AgentRuntime | null>
  mcpManager: McpManager
}

function formatModelLabel(runtime: AgentRuntime | null): string | null {
  if (!runtime) return null
  return `${runtime.config.alias} (${runtime.config.modelId} @ ${runtime.config.providerName})`
}

function noticeColor(level: NoticeLevel): TextProps['color'] {
  switch (level) {
    case 'info':
      return 'blueBright'
    case 'success':
      return 'greenBright'
    case 'warn':
      return 'yellowBright'
    case 'error':
      return 'redBright'
    case 'plain':
      return undefined
  }
}

function formatTurnBusyLabel(turn: ActiveTurn): string {
  switch (turn.phase) {
    case 'waiting':
      return '等待模型响应...'
    case 'reasoning':
      return '思考中...'
    case 'responding':
      return '生成回复中...'
    case 'calling_tool':
      return `准备调用 ${turn.activeToolName ?? '工具'}...`
    case 'running_tool':
      return `执行工具 ${turn.activeToolName ?? ''}...`
    case 'done':
      return '收尾中...'
  }
}

function HistoryItemView({ item }: { item: HistoryEntry }) {
  switch (item.kind) {
    case 'user':
      return (
        <Box marginTop={1} marginBottom={0}>
          <Text>
            <Text color="greenBright" bold>你 › </Text>
            {item.text}
          </Text>
        </Box>
      )

    case 'assistant_turn':
      return <TurnView blocks={item.blocks} isLive={false} usage={item.usage} />

    case 'notice':
      return (
        <Box marginY={0}>
          <Text color={noticeColor(item.level)}>{item.text}</Text>
        </Box>
      )
  }
}

/**
 * 全屏（Alternate Screen）三段式 TUI 主组件：
 * - 外层占满当前终端尺寸（columns × rows）；
 * - 中间为弹性可滚动对话视口（flexGrow=1 + overflow="hidden" + contentOffsetY），
 *   顶部放欢迎卡片，内容少时自然顶对齐，内容超出视口时默认贴底跟随流式输出；
 * - 底部固定输入框（`/` 补全菜单在其上方弹出）、交互表单弹窗与状态栏。
 */
export function App({
  version,
  cwd,
  initialRuntime,
  initialNotices,
  loadRuntime,
  mcpManager,
}: AppProps) {
  const { exit } = useApp()
  const { columns, rows } = useWindowSize()
  const nextIdRef = useRef(1)
  const makeId = useCallback((prefix: string) => `${prefix}-${nextIdRef.current++}`, [])

  const viewportRef = useRef<DOMElement | null>(null)
  const contentRef = useRef<DOMElement | null>(null)
  const viewportMetrics = useBoxMetrics(viewportRef)
  const contentMetrics = useBoxMetrics(contentRef)

  // 用 ref 持有可变进程态，避免异步命令或流式回调里读到旧闭包
  const runtimeRef = useRef<AgentRuntime | null>(initialRuntime)
  const sessionIdRef = useRef<string | undefined>(undefined)
  const mcpPanelResolverRef = useRef<(() => void) | null>(null)

  const [modelLabel, setModelLabel] = useState<string | null>(() => formatModelLabel(initialRuntime))
  const [sessionName, setSessionName] = useState<string | null>(null)
  const [latestUsage, setLatestUsage] = useState<UsageSnapshot | null>(null)
  const [activeTurn, setActiveTurn] = useState<ActiveTurn | null>(null)
  const [taskLabel, setTaskLabel] = useState<string | null>(null)
  const [pendingInteraction, setPendingInteraction] = useState<PendingInteraction | null>(null)
  const [mcpPanelOpen, setMcpPanelOpen] = useState(false)
  const [mcpSummary, setMcpSummary] = useState<McpManagerSummary>(() => mcpManager.getSummary())
  // 距离底部的偏移行数：0 表示自动贴底跟随最新输出，>0 表示用户向上翻阅历史
  const [scrollOffsetFromBottom, setScrollOffsetFromBottom] = useState(0)
  // 输入历史由 App 持有（而非 MultilineInput 内部），避免弹窗切出卸载输入框时丢失
  const [inputHistory, setInputHistory] = useState<string[]>(() => loadInputHistory())

  const [history, setHistory] = useState<HistoryEntry[]>(() =>
    initialNotices.map((notice, idx) => ({
      kind: 'notice' as const,
      id: `init-${idx}`,
      level: notice.level,
      text: notice.text,
    })),
  )

  const viewportHeight = viewportMetrics.clientHeight
  const contentHeight = contentMetrics.height
  const maxScrollTop = Math.max(0, contentHeight - viewportHeight)
  const clampedScrollOffset = Math.min(scrollOffsetFromBottom, maxScrollTop)
  const scrollTop = Math.max(0, maxScrollTop - clampedScrollOffset)

  const appendHistory = useCallback((entry: HistoryEntry) => {
    setHistory((prev) => [...prev, entry])
  }, [])

  const appendNotice = useCallback(
    (level: NoticeLevel, text: string) => {
      appendHistory({
        kind: 'notice',
        id: makeId('notice'),
        level,
        text,
      })
    },
    [appendHistory, makeId],
  )

  const reloadRuntime = useCallback(async () => {
    const next = await loadRuntime()
    runtimeRef.current = next
    setModelLabel(formatModelLabel(next))
  }, [loadRuntime])

  // 订阅 McpManager 变化以实时刷新状态栏，并在 TUI 挂载后后台并发连接已启用的 MCP（不阻塞冷启动）
  useEffect(() => {
    const unsubscribe = mcpManager.subscribe(() => {
      setMcpSummary(mcpManager.getSummary())
    })

    let cancelled = false
    if (mcpManager.getSummary().enabled > 0) {
      void mcpManager
        .connectAllEnabled()
        .then(async () => {
          if (cancelled) return
          await reloadRuntime()
          const s = mcpManager.getSummary()
          if (s.error > 0) {
            appendNotice(
              'warn',
              `MCP 启动连接完成：成功 ${s.connected}/${s.enabled}，失败 ${s.error}（输入 /mcp 查看日志）`,
            )
          }
        })
        .catch(() => {})
    }

    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [appendNotice, mcpManager, reloadRuntime])

  const closeMcpPanel = useCallback(() => {
    setMcpPanelOpen(false)
    const resolve = mcpPanelResolverRef.current
    mcpPanelResolverRef.current = null
    resolve?.()
  }, [])

  const commandUI = useMemo<CommandUI>(() => ({
    info: (text) => appendNotice('info', text),
    success: (text) => appendNotice('success', text),
    warn: (text) => appendNotice('warn', text),
    error: (text) => appendNotice('error', text),
    plain: (text) => appendNotice('plain', text),
    setStatus: (label) => setTaskLabel(label),
    prompt: (options: PromptOptions) =>
      new Promise<string | null>((resolve) => {
        const id = nextIdRef.current++
        setPendingInteraction({
          id,
          kind: 'prompt',
          options,
          resolve: (value) => {
            setPendingInteraction(null)
            resolve(value)
          },
        })
      }),
    select: <T extends string = string>(options: SelectOptions<T>) =>
      new Promise<T | null>((resolve) => {
        const id = nextIdRef.current++
        setPendingInteraction({
          id,
          kind: 'select',
          options: options as SelectOptions<string>,
          resolve: (value) => {
            setPendingInteraction(null)
            resolve(value as T | null)
          },
        })
      }),
    confirm: (options: ConfirmOptions) =>
      new Promise<boolean | null>((resolve) => {
        const id = nextIdRef.current++
        setPendingInteraction({
          id,
          kind: 'confirm',
          options,
          resolve: (value) => {
            setPendingInteraction(null)
            resolve(value)
          },
        })
      }),
    openMcpPanel: () =>
      new Promise<void>((resolve) => {
        mcpPanelResolverRef.current = resolve
        setMcpPanelOpen(true)
      }),
  }), [appendNotice])

  const commandCtx = useMemo<CommandContext>(() => ({
    ui: commandUI,
    getSessionId: () => sessionIdRef.current,
    setSessionId: (nextId, nextName) => {
      sessionIdRef.current = nextId
      setSessionName(nextName ?? (nextId ? nextId.slice(0, 8) : null))
      if (!nextId) {
        setLatestUsage(null)
        return
      }
      // 切换历史会话后同步刷新状态栏中的最近一轮 token 统计
      void getLatestRoundUsage(nextId)
        .then((latest) => {
          if (sessionIdRef.current !== nextId) return
          if (!latest) {
            setLatestUsage(null)
            return
          }
          setLatestUsage({
            inputTokens: latest.input_tokens,
            cachedTokens: latest.input_tokens_details?.cached_tokens ?? 0,
            outputTokens: latest.output_tokens,
            totalTokens: latest.total_tokens,
            inputItemCount: latest.input_item_count,
            model: latest.model,
          })
        })
        .catch(() => {})
    },
    getRuntime: () => runtimeRef.current,
    reloadRuntime,
  }), [commandUI, reloadRuntime])

  const commands = useMemo(() => getAllCommands(), [])
  const isBusy = activeTurn !== null || taskLabel !== null || pendingInteraction !== null || mcpPanelOpen

  // 全局视口滚动（PgUp/PgDn / Shift+↑↓）以及忙碌态下的 Ctrl+C 退出
  useInput((input, key) => {
    if (key.eventType === 'release') return

    if (isBusy && key.ctrl && input === 'c') {
      exit()
      return
    }

    const pageStep = Math.max(3, Math.floor(viewportHeight * 0.7))
    if (key.pageUp) {
      setScrollOffsetFromBottom((prev) => Math.min(maxScrollTop, Math.min(prev, maxScrollTop) + pageStep))
      return
    }
    if (key.pageDown) {
      setScrollOffsetFromBottom((prev) => Math.max(0, Math.min(prev, maxScrollTop) - pageStep))
      return
    }
    if (key.shift && key.upArrow) {
      setScrollOffsetFromBottom((prev) => Math.min(maxScrollTop, Math.min(prev, maxScrollTop) + 3))
      return
    }
    if (key.shift && key.downArrow) {
      setScrollOffsetFromBottom((prev) => Math.max(0, Math.min(prev, maxScrollTop) - 3))
    }
  }, { isActive: !pendingInteraction && !mcpPanelOpen })

  const handleSubmit = useCallback(
    async (rawInput: string) => {
      const question = rawInput.trim()
      if (!question) return

      // 提交新消息时自动回到对话底部，并记录到输入历史
      setScrollOffsetFromBottom(0)
      setInputHistory((prev) => appendInputHistory(prev, question))
      appendHistory({
        kind: 'user',
        id: makeId('user'),
        text: question,
      })

      if (question.startsWith('/')) {
        const [cmdName] = question.split(/\s+/)
        setTaskLabel(`执行 ${cmdName}...`)
        try {
          const cmdResult = await dispatchCommand(question, commandCtx)
          if (cmdResult === 'exit') {
            exit()
            return
          }
        } catch (err) {
          appendNotice('error', `命令执行异常：${(err as Error).message}`)
        } finally {
          setTaskLabel(null)
        }
        return
      }

      const runtime = runtimeRef.current
      if (!runtime) {
        appendNotice('warn', '尚未配置默认模型，请先运行 /model 快速接入供应商与模型后再提问')
        return
      }

      let currentTurn: ActiveTurn | null = null
      try {
        // 每次提问直接从 SQLite 读取当前生效视图（含 /compact 边界），消除内存副本同步问题
        let currentSessionId = sessionIdRef.current
        const historyItems = currentSessionId ? await loadHistory(currentSessionId) : []

        if (!currentSessionId) {
          setTaskLabel('生成会话名称...')
          const generated = await generateSessionNameByQuestion(
            runtime.client,
            runtime.config.modelId,
            question,
          )
          currentSessionId = await createSession(generated)
          sessionIdRef.current = currentSessionId
          setSessionName(generated.name)
          appendNotice('info', `已创建会话：${generated.name}`)
          setTaskLabel(null)
        }

        currentTurn = createActiveTurn(makeId('turn'))
        setActiveTurn(currentTurn)

        const targetSessionId = currentSessionId
        await ask(question, historyItems, {
          client: runtime.client,
          model: runtime.config.modelId,
          instructions: runtime.instructions,
          registry: runtime.registry,
          onEvent: (event) => {
            currentTurn = reduceAgentEvent(currentTurn!, event)
            setActiveTurn(currentTurn)

            if (event.type === 'round_commit') {
              saveTurn(targetSessionId, event.items, [event.round])
              if (currentTurn.latestUsage) {
                setLatestUsage(currentTurn.latestUsage)
              }
            }
          },
        })

        // 回合定稿：转入历史列表（思考过程自动折叠），清空流式态
        appendHistory({
          kind: 'assistant_turn',
          id: currentTurn.id,
          blocks: currentTurn.blocks,
          usage: currentTurn.latestUsage,
        })
        setActiveTurn(null)
      } catch (err) {
        if (currentTurn && currentTurn.blocks.length > 0) {
          appendHistory({
            kind: 'assistant_turn',
            id: currentTurn.id,
            blocks: currentTurn.blocks,
            usage: currentTurn.latestUsage,
          })
        }
        setActiveTurn(null)
        appendNotice('error', `请求失败：${(err as Error).message}`)
      } finally {
        setTaskLabel(null)
      }
    },
    [appendHistory, appendNotice, commandCtx, exit, makeId],
  )

  const busyLabel = pendingInteraction || mcpPanelOpen
    ? null
    : activeTurn
      ? formatTurnBusyLabel(activeTurn)
      : taskLabel

  return (
    <Box flexDirection="column" width={columns} height={rows}>
      <Box
        ref={viewportRef}
        flexGrow={1}
        flexShrink={1}
        flexBasis={0}
        flexDirection="column"
        paddingX={1}
        overflow="hidden"
        contentOffsetY={scrollTop}
      >
        <Box ref={contentRef} flexDirection="column" flexShrink={0} paddingTop={1} paddingBottom={1}>
          <WelcomeCard
            version={version}
            modelLabel={modelLabel}
            cwd={cwd}
            columns={Math.max(40, columns - 2)}
          />
          {history.map((item) => (
            <HistoryItemView key={item.id} item={item} />
          ))}
          {activeTurn ? <TurnView blocks={activeTurn.blocks} isLive /> : null}
        </Box>
      </Box>

      <Box flexDirection="column" flexShrink={0}>
        {mcpPanelOpen ? (
          <Box paddingX={1}>
            <McpPanel
              mcpManager={mcpManager}
              onRuntimeChanged={reloadRuntime}
              onClose={closeMcpPanel}
            />
          </Box>
        ) : pendingInteraction ? (
          <Box paddingX={1}>
            <PromptOverlay interaction={pendingInteraction} />
          </Box>
        ) : (
          <MultilineInput
            commands={commands}
            inputHistory={inputHistory}
            disabled={isBusy}
            onSubmit={handleSubmit}
            onExit={exit}
          />
        )}

        <StatusBar
          modelLabel={modelLabel}
          sessionName={sessionName}
          latestUsage={latestUsage}
          busyLabel={busyLabel}
          scrollOffsetFromBottom={clampedScrollOffset}
          mcpSummary={mcpSummary}
        />
      </Box>
    </Box>
  )
}
