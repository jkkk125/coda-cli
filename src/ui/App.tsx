import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Box,
  Static,
  Text,
  useApp,
  useBoxMetrics,
  useInput,
  useStdout,
  useWindowSize,
  type DOMElement,
  type TextProps,
} from 'ink'
import type { OpenAI } from 'openai'
import { dispatchCommand, getAllCommands } from '../commands/index.ts'
import type {
  AgentRuntime,
  CommandContext,
  CommandUI,
  ConfirmOptions,
  DetailItemInput,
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
import { buildHistoryEntries } from './history.ts'
import { createActiveTurn, reduceAgentEvent } from './reducer.ts'
import { appendInputHistory, loadInputHistory } from './inputHistory.ts'
import type {
  ActiveTurn,
  DetailItem,
  HistoryEntry,
  NoticeLevel,
  PendingInteraction,
  TurnBlock,
  UsageSnapshot,
} from './types.ts'
import { DetailOverlay } from './components/DetailOverlay.tsx'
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

type StaticEntry =
  | {
      kind: 'welcome'
      id: 'welcome'
      version: string
      modelLabel: string | null
      cwd: string
    }
  | HistoryEntry

/** 全局 Ctrl+O 详情覆层最多保留的条目数，防止长会话内存无限增长 */
const MAX_DETAIL_ITEMS = 100

function summarizeInline(raw: string, maxChars = 64): string {
  const compact = raw.replace(/\s+/g, ' ').trim()
  if (!compact) return ''
  return compact.length > maxChars ? `${compact.slice(0, maxChars)}…` : compact
}

/** 从已定稿的助手回合里抽取可展开查看的工具完整输出与思考过程 */
function extractTurnDetails(blocks: TurnBlock[], questionPreview: string): DetailItemInput[] {
  const items: DetailItemInput[] = []
  let reasoningIdx = 0

  for (const block of blocks) {
    if (block.kind === 'tool_call' && block.fullOutput !== undefined) {
      const argsSummary = summarizeInline(block.args, 60)
      const chars = block.outputChars ?? block.fullOutput.length
      const statusLabel = block.status === 'error' ? '失败' : '完成'
      const bodyParts: string[] = []
      if (block.args.trim()) {
        bodyParts.push(`参数：\n${block.args.trim()}`, '')
      }
      bodyParts.push(`输出（${chars.toLocaleString()} 字符）：\n${block.fullOutput}`)

      items.push({
        kind: 'tool',
        title: `${block.name} (${statusLabel} · ${chars.toLocaleString()} 字符)`,
        subtitle: argsSummary || undefined,
        meta: questionPreview ? `来自提问：${questionPreview}` : undefined,
        content: bodyParts.join('\n'),
      })
    } else if (block.kind === 'reasoning') {
      const trimmed = block.text.trim()
      if (!trimmed) continue
      reasoningIdx += 1
      items.push({
        kind: 'reasoning',
        title: `思考过程${reasoningIdx > 1 ? ` #${reasoningIdx}` : ''} (${trimmed.length.toLocaleString()} 字)`,
        subtitle: questionPreview || undefined,
        meta: `${trimmed.split('\n').length} 行 · ${trimmed.length.toLocaleString()} 字符`,
        content: trimmed,
      })
    }
  }

  return items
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

/**
 * 写入 Ink `<Static>` 的单条永久记录（只渲染一次并直接沉淀到终端原生 scrollback）。
 * 因 `<Static>` 内部采用 `position: absolute`，显式传入 `width={columns}` 确保卡片与长文本按终端宽度排版。
 */
function StaticItemView({ item, columns }: { item: StaticEntry; columns: number }) {
  switch (item.kind) {
    case 'welcome':
      return (
        <Box flexDirection="column" width={columns} paddingX={1} marginTop={1}>
          <WelcomeCard
            version={item.version}
            modelLabel={item.modelLabel}
            cwd={item.cwd}
            columns={Math.max(40, columns - 2)}
          />
        </Box>
      )

    case 'user':
      return (
        <Box flexDirection="column" width={columns} paddingX={1} marginTop={1}>
          <Text>
            <Text color="greenBright" bold>你 › </Text>
            {item.text}
          </Text>
        </Box>
      )

    case 'assistant_turn':
      return (
        <Box flexDirection="column" width={columns} paddingX={1}>
          <TurnView blocks={item.blocks} isLive={false} usage={item.usage} />
        </Box>
      )

    case 'notice':
      return (
        <Box flexDirection="column" width={columns} paddingX={1}>
          <Text color={noticeColor(item.level)}>{item.text}</Text>
        </Box>
      )
  }
}

/**
 * 主屏幕模式下的动态流式输出保护视口：
 * - 未超出 `maxHeight` 时按自然高度渲染，零裁剪、零多余空行；
 * - 单次流式回复极长超过 `maxHeight` 时自动贴底跟随尾部，避免动态帧超过终端行数触发全清屏并在 scrollback 中留下重复行；
 * - 回合定稿后完整内容一次性写入 `<Static>`，交由终端原生滚动与选字复制。
 */
function LiveTurnViewport({ blocks, maxHeight }: { blocks: TurnBlock[]; maxHeight: number }) {
  const contentRef = useRef<DOMElement | null>(null)
  const contentMetrics = useBoxMetrics(contentRef)
  const hiddenLines = Math.max(0, contentMetrics.height - maxHeight)

  return (
    <Box flexDirection="column" paddingX={1}>
      {hiddenLines > 0 ? (
        <Text dimColor>
          … 流式输出超出当前窗口（已收起上方 {hiddenLines} 行，生成完成后完整写入历史）
        </Text>
      ) : null}
      <Box
        flexDirection="column"
        maxHeight={maxHeight}
        overflow="hidden"
        contentOffsetY={hiddenLines}
      >
        <Box ref={contentRef} flexDirection="column" flexShrink={0}>
          <TurnView blocks={blocks} isLive />
        </Box>
      </Box>
    </Box>
  )
}

/**
 * 主屏幕（Primary Screen）流式 TUI 主组件：
 * - 顶部欢迎卡片、用户输入、命令通知与已定稿助手回合通过 `<Static>` 永久沉淀到终端原生缓冲区，
 *   保留终端原生丝滑滚动、左键拖选复制与原生搜索；
 * - 底部动态区仅承载当前正在生成的流式回合（带高度防溢出保护）、输入框 / 交互弹窗与单行状态栏。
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
  const { stdout } = useStdout()
  const nextIdRef = useRef(1)
  const makeId = useCallback((prefix: string) => `${prefix}-${nextIdRef.current++}`, [])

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
  const [detailOverlayOpen, setDetailOverlayOpen] = useState(false)
  const [detailItems, setDetailItems] = useState<DetailItem[]>([])
  const detailItemsRef = useRef<DetailItem[]>([])
  detailItemsRef.current = detailItems
  const [mcpSummary, setMcpSummary] = useState<McpManagerSummary>(() => mcpManager.getSummary())
  // 输入历史由 App 持有（而非 MultilineInput 内部），避免弹窗切出卸载输入框时丢失
  const [inputHistory, setInputHistory] = useState<string[]>(() => loadInputHistory())

  // 切换会话回放历史时递增，强制 <Static> 重新挂载并从第 0 条重新渲染
  const [staticKey, setStaticKey] = useState(0)

  const [staticEntries, setStaticEntries] = useState<StaticEntry[]>(() => [
    {
      kind: 'welcome',
      id: 'welcome',
      version,
      modelLabel: formatModelLabel(initialRuntime),
      cwd,
    },
    ...initialNotices.map((notice, idx) => ({
      kind: 'notice' as const,
      id: `init-${idx}`,
      level: notice.level,
      text: notice.text,
    })),
  ])

  const appendHistory = useCallback((entry: HistoryEntry) => {
    setStaticEntries((prev) => [...prev, entry])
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

  const registerDetails = useCallback(
    (inputs: DetailItemInput[]) => {
      if (inputs.length === 0) return
      const now = Date.now()
      const created: DetailItem[] = inputs.map((item) => ({
        ...item,
        id: makeId('detail'),
        createdAt: now,
      }))
      // 新批次置顶，同时保留同批次内的自然排序（如搜索结果 1、2、3）
      setDetailItems((prev) => [...created, ...prev].slice(0, MAX_DETAIL_ITEMS))
    },
    [makeId],
  )

  const handlePrintDetailToHistory = useCallback(
    (item: DetailItem, resolvedContent: string) => {
      const header = item.subtitle ? `${item.title} (${item.subtitle})` : item.title
      appendNotice('info', `── 展开详情：${header} ──`)
      appendNotice('plain', resolvedContent || '（空内容）')
    },
    [appendNotice],
  )

  /**
   * 切换会话后重建对话区（方案 B：真正“打开”旧会话）：
   * 1. 把持久化 item 归约成 HistoryEntry，并把工具完整输出/思考过程注册进 Ctrl+O 详情覆层；
   * 2. 主动清屏——<Static> 的历史一旦写入就沉淀在终端 scrollback 里，Ink 不会回收，
   *    主屏幕模式下必须用 CSI 3J 才能连 scrollback 一起清掉；
   * 3. 换 <Static> 的 key 让它重新挂载，否则它记得“已渲染到第 N 条”，新历史一条都不会画出来。
   */
  const replaySessionHistory = useCallback(
    (
      sessionId: string,
      sessionName: string | null,
      items: OpenAI.Responses.ResponseInputItem[],
    ) => {
      const { entries, totalTurns, omittedTurns } = buildHistoryEntries(items)

      const detailInputs: DetailItemInput[] = []
      let lastQuestion = ''
      for (const entry of entries) {
        if (entry.kind === 'user') {
          lastQuestion = summarizeInline(entry.text, 48)
        } else if (entry.kind === 'assistant_turn') {
          detailInputs.push(...extractTurnDetails(entry.blocks, lastQuestion))
        }
      }
      registerDetails(detailInputs)

      const replayedTurns = totalTurns - omittedTurns
      const replayLine = totalTurns === 0
        ? '该会话还没有历史消息'
        : omittedTurns > 0
          ? `回放最近 ${replayedTurns} 轮对话（更早的 ${omittedTurns} 轮已省略，共 ${totalTurns} 轮）`
          : `回放全部 ${replayedTurns} 轮对话`

      stdout.write('\x1b[2J\x1b[3J\x1b[H')
      setStaticKey((prev) => prev + 1)
      setStaticEntries([
        {
          kind: 'welcome',
          id: 'welcome',
          version,
          modelLabel: formatModelLabel(runtimeRef.current),
          cwd,
        },
        {
          kind: 'notice',
          id: 'replay-header',
          level: 'info',
          text: [
            `已切换到会话：${sessionName ?? '（未命名会话）'} · ${sessionId}`,
            replayLine,
          ].join('\n'),
        },
        ...entries,
      ])
    },
    [cwd, registerDetails, stdout, version],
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
    registerDetails,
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
  }), [appendNotice, registerDetails])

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
    replaySessionHistory,
    getRuntime: () => runtimeRef.current,
    reloadRuntime,
  }), [commandUI, reloadRuntime, replaySessionHistory])

  const commands = useMemo(() => getAllCommands(), [])
  const isBusy = activeTurn !== null || taskLabel !== null || pendingInteraction !== null || mcpPanelOpen || detailOverlayOpen

  // 全局快捷键：Ctrl+O 打开详情覆层；忙碌态（输入框禁用时）接管 Ctrl+C 确保随时优雅退出
  useInput((input, key) => {
    if (key.eventType === 'release') return
    if (key.ctrl && input.toLowerCase() === 'o') {
      if (detailItemsRef.current.length === 0) {
        appendNotice('info', '当前暂无可展开的详情记录（执行 /memory search、/memory list 或带工具/思考的对话后按 Ctrl+O 查看）')
      } else {
        setDetailOverlayOpen(true)
      }
      return
    }
    if (isBusy && key.ctrl && input === 'c') {
      exit()
    }
  }, { isActive: !pendingInteraction && !mcpPanelOpen && !detailOverlayOpen })

  const handleSubmit = useCallback(
    async (rawInput: string) => {
      const question = rawInput.trim()
      if (!question) return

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

        // 回合定稿：写入 <Static> 历史流（思考过程自动折叠），并将完整工具输出与思考块注册进 Ctrl+O 详情覆层
        const questionPreview = summarizeInline(question, 48)
        registerDetails(extractTurnDetails(currentTurn.blocks, questionPreview))
        appendHistory({
          kind: 'assistant_turn',
          id: currentTurn.id,
          blocks: currentTurn.blocks,
          usage: currentTurn.latestUsage,
        })
        setActiveTurn(null)
      } catch (err) {
        if (currentTurn && currentTurn.blocks.length > 0) {
          const questionPreview = summarizeInline(question, 48)
          registerDetails(extractTurnDetails(currentTurn.blocks, questionPreview))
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
    [appendHistory, appendNotice, commandCtx, exit, makeId, registerDetails],
  )

  const busyLabel = pendingInteraction || mcpPanelOpen || detailOverlayOpen
    ? null
    : activeTurn
      ? formatTurnBusyLabel(activeTurn)
      : taskLabel

  // 为底部禁用输入框（3 行）+ 状态栏（1 行）+ 折叠提示（1 行）+ 安全边距（2 行）预留空间
  const maxLiveTurnHeight = Math.max(4, rows - 7)

  return (
    <Box flexDirection="column" width={columns}>
      <Static key={staticKey} items={staticEntries}>
        {(item) => <StaticItemView key={item.id} item={item} columns={columns} />}
      </Static>

      {activeTurn && !mcpPanelOpen && !detailOverlayOpen ? (
        <LiveTurnViewport blocks={activeTurn.blocks} maxHeight={maxLiveTurnHeight} />
      ) : null}

      <Box flexDirection="column">
        {mcpPanelOpen ? (
          <Box paddingX={1}>
            <McpPanel
              mcpManager={mcpManager}
              onRuntimeChanged={reloadRuntime}
              onClose={closeMcpPanel}
            />
          </Box>
        ) : detailOverlayOpen ? (
          <Box paddingX={1}>
            <DetailOverlay
              items={detailItems}
              onClose={() => setDetailOverlayOpen(false)}
              onPrintToHistory={handlePrintDetailToHistory}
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
          mcpSummary={mcpSummary}
          detailCount={detailItems.length}
        />
      </Box>
    </Box>
  )
}
